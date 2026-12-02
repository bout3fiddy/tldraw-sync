// The listener's ear. A request that carries a recording is, on its own, three steps for the
// agent it wakes: mark it received, save the sound, turn it into words. Each is a turn of a
// model that has not yet heard the question. Given the agent's own transcriber, the listener
// takes those steps itself, before it writes the line, and the agent wakes once, to words.
//
// The board transcribes nothing and calls no model: the transcriber is a program the agent
// names on its own command line, run on the agent's machine with the recording's path as its
// one argument, and what it prints is the transcript. Nothing from the board chooses it.

import { execFile } from 'node:child_process'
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
      const words = error ? '' : stdout.replace(/\s+/gu, ' ').trim()
      resolve(words !== '' && request_text_valid(words) ? words : null)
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
  transcriber: string,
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
      const transcript = await transcribed(transcriber, file, signal)

      if (transcript === null) return `${JSON.stringify({ ...request, state: 'received' })}\n`

      await told(request.id, 'received', heard_status(transcript))
      return `${JSON.stringify({ ...request, state: 'received', transcript })}\n`
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  }
}
