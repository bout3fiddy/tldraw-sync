// The listener's ear. A request that carries a recording is, on its own, three steps for the
// agent it wakes: mark it received, save the sound, turn it into words. Each is a turn of a
// model that has not yet heard the question. Given the agent's own transcriber, the listener
// takes those steps itself, before it writes the line, and the agent wakes once, to words.
//
// The board transcribes nothing and calls no model: the transcriber is a program the agent
// names on its own command line, run on the agent's machine and told the recording's path,
// and what it prints is the transcript. Nothing from the board chooses it.

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert } from '../shared/assert'
import { board_query } from '../shared/board_session'
import {
  message_length_max,
  request_text_valid,
  whiteboard_path,
  whiteboard_protocol,
  type Binding,
} from '../shared/whiteboard'
import { api_request } from './board_client'
import { voice_fetch } from './whiteboard_voice'
import { binding_headers } from './whiteboard_scope'

// A long recording on a cold transcriber. Past it the line goes out without words.
export const transcriber_timeout_ms = 60_000
const transcript_bytes_max = 64 * 1024
const extensions: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
}

export type Ear = (line: string) => Promise<string>

// Whether the named program can be run: a file this user may execute.
export function transcriber_usable(file: string): boolean {
  assert(typeof file === 'string', 'a transcriber is named by its path')

  try {
    fs.accessSync(file, fs.constants.X_OK)
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

// Turns the recording in a file into words, or null when nothing usable was heard.
export type Hearer = (file: string) => Promise<string | null>

const words_of = (printed: string) => {
  const words = printed.replace(/\s+/gu, ' ').trim()
  return words !== '' && request_text_valid(words) ? words : null
}

// A transcriber run afresh for each recording, with the recording's path as its argument.
export function hearer_each(program: string, signal: AbortSignal): Hearer {
  assert(path.isAbsolute(program), 'the transcriber is named whole')
  return (file) => transcribed(program, file, signal)
}

// A transcriber that stays: started once, before anything is said, so its speech model is
// loaded when the first recording comes. Each recording's path goes to it as a line, and each
// line it prints is that recording's words. One that dies or stalls costs that recording its
// words, and is started again for the next.
export function hearer_staying(program: string, signal: AbortSignal): Hearer {
  assert(path.isAbsolute(program), 'the transcriber is named whole')
  let child: ChildProcess | null = null
  let printed = ''
  let waiting: ((words: string | null) => void) | null = null
  let turn: Promise<unknown> = Promise.resolve()
  const settle = (words: string | null) => {
    waiting?.(words)
    waiting = null
  }
  const start = () => {
    const born = spawn(program, [], { stdio: ['pipe', 'pipe', 'ignore'], signal })
    printed = ''
    born.stdout!.setEncoding('utf8')
    born.stdout!.on('data', (text: string) => {
      printed += text
      const end = printed.indexOf('\n')

      if (end < 0 && printed.length <= transcript_bytes_max) return

      const line = end < 0 ? '' : printed.slice(0, end)
      printed = end < 0 ? '' : printed.slice(end + 1)
      settle(words_of(line))
    })
    born.stdin!.on('error', () => {})
    born.on('error', () => {})
    born.on('close', () => {
      if (child === born) child = null

      settle(null)
    })
    return born
  }
  const hear = (file: string) =>
    new Promise<string | null>((resolve) => {
      const running = (child ??= start())
      const late = setTimeout(() => running.kill('SIGKILL'), transcriber_timeout_ms)
      waiting = (words) => {
        clearTimeout(late)
        resolve(words)
      }
      printed = ''
      running.stdin!.write(`${file}\n`)
    })

  if (!signal.aborted) child = start()

  return (file) => {
    assert(path.isAbsolute(file) && !file.includes('\n'), 'the recording is named on one line')
    const heard = turn.then(() => (signal.aborted ? null : hear(file)))
    turn = heard
    return heard
  }
}

function transcribed(program: string, file: string, signal: AbortSignal): Promise<string | null> {
  assert(path.isAbsolute(file), 'the recording is named whole')
  return new Promise((resolve) => {
    const options = {
      encoding: 'utf8' as const,
      timeout: transcriber_timeout_ms,
      maxBuffer: transcript_bytes_max,
      killSignal: 'SIGKILL' as const,
      signal,
    }
    execFile(program, [file], options, (error, stdout) => {
      resolve(error ? null : words_of(stdout))
    })
  })
}

// What the person sees on their message while the agent reads: the words as they were heard.
export function heard_status(words: string): string {
  assert(words.length > 0, 'something was heard')
  const room = message_length_max - 'Heard: “”'.length
  const points = [...words]
  const shown = points.length > room ? `${points.slice(0, room - 1).join('')}…` : words
  const status = `Heard: “${shown}”`
  assert(status.length <= message_length_max || points.length !== words.length, 'a status fits')
  return status.length <= message_length_max ? status : status.slice(0, message_length_max)
}

export function ear_open(
  binding: Binding,
  port: number,
  hearer: Hearer,
  signal: AbortSignal,
): Ear {
  assert(Number.isInteger(port) && port > 0, 'the board listens on a port')
  const query = `?protocol=${whiteboard_protocol}&${board_query(binding.session)}`
  const told = async (event: string, state: string, message?: string) => {
    const body = JSON.stringify({ event, state, message })
    const route = `${whiteboard_path}ack${query}`
    const answer = await api_request(port, route, body, binding_headers(binding), signal)
    return answer.kind === 'answer' && answer.status === 200
  }

  return async (line) => {
    const request = JSON.parse(line) as { id: string; state: string; voice?: { type: string } }

    // A request already in hand was heard when it was taken: its agent has the words.
    if (!request.voice || request.state === 'working') return line

    const received = request.state === 'received' || (await told(request.id, 'received'))
    const sound = received ? await voice_fetch(binding, port, request.id, signal) : null

    if (sound === null) return line

    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-ear-'))
    const file = path.join(directory, `said.${extensions[sound.type] ?? 'audio'}`)

    try {
      fs.writeFileSync(file, sound.bytes, { mode: 0o600, flag: 'wx' })
      const transcript = await hearer(file)

      if (transcript === null) return `${JSON.stringify({ ...request, state: 'received' })}\n`

      await told(request.id, 'received', heard_status(transcript))
      return `${JSON.stringify({ ...request, state: 'received', transcript })}\n`
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  }
}
