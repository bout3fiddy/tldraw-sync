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
import { hearer_idle_ms_default } from '../shared/agent_idle'
import { assert } from '../shared/assert'
import { board_query } from '../shared/board_session'
import {
  request_text_valid,
  whiteboard_path,
  whiteboard_protocol,
  type Binding,
} from '../shared/whiteboard'
import { api_request } from './board_client'
import { voice_fetch } from './whiteboard_voice'
import { voice_early_pattern } from '../shared/chat_voice'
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

function staying_spawn(
  program: string,
  signal: AbortSignal,
  on_line: (born: ChildProcess, words: string | null) => void,
  on_close: (born: ChildProcess) => void,
): ChildProcess {
  const born = spawn(program, [], { stdio: ['pipe', 'pipe', 'ignore'], signal })
  let printed = ''
  born.stdout!.setEncoding('utf8')
  born.stdout!.on('data', (text: string) => {
    printed += text
    const end = printed.indexOf('\n')

    if (end < 0 && printed.length <= transcript_bytes_max) return

    const line = end < 0 ? '' : printed.slice(0, end)
    printed = end < 0 ? '' : printed.slice(end + 1)
    on_line(born, words_of(line))
  })
  born.stdin!.on('error', () => {})
  born.on('error', () => {})
  born.on('close', () => on_close(born))
  return born
}

// A transcriber that stays: started on first recording and shed after a quiet stretch, so idle
// agents keep no relay processes alive while an active conversation still reuses one process.
export function hearer_staying(
  program: string,
  signal: AbortSignal,
  idle_ms = hearer_idle_ms_default,
): Hearer {
  assert(path.isAbsolute(program), 'the transcriber is named whole')
  assert(idle_ms > 0, 'transcriber idle timeout is positive')
  let child: ChildProcess | null = null
  let idle_timer: ReturnType<typeof setTimeout> | null = null
  let waiting: ((words: string | null) => void) | null = null
  let turn: Promise<unknown> = Promise.resolve()
  const clear_idle = () => {
    if (idle_timer !== null) clearTimeout(idle_timer)
    idle_timer = null
  }
  const shed = () => {
    clear_idle()
    if (waiting !== null || child === null) return
    const stale = child
    child = null
    stale.kill('SIGTERM')
  }
  const settle = (words: string | null) => {
    waiting?.(words)
    waiting = null
    clear_idle()
    if (child === null || signal.aborted) return
    idle_timer = setTimeout(shed, idle_ms)
    idle_timer.unref()
  }
  const open = () =>
    staying_spawn(
      program,
      signal,
      (born, words) => {
        if (child === born) settle(words)
      },
      (born) => {
        if (child !== born) return
        child = null
        clear_idle()
        settle(null)
      },
    )
  const hear = (file: string) =>
    new Promise<string | null>((resolve) => {
      clear_idle()
      const running = (child ??= open())
      const late = setTimeout(() => running.kill('SIGKILL'), transcriber_timeout_ms)
      waiting = (words) => {
        clearTimeout(late)
        resolve(words)
      }
      running.stdin!.write(`${file}\n`)
    })

  signal.addEventListener('abort', clear_idle, { once: true })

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

export function ear_open(
  binding: Binding,
  port: number,
  hearer: Hearer,
  signal: AbortSignal,
): Ear {
  assert(Number.isInteger(port) && port > 0, 'the board listens on a port')
  const query = `?protocol=${whiteboard_protocol}&${board_query(binding.session)}`
  const told = async (event: string, state: string, heard?: string) => {
    const body = JSON.stringify({ event, state, heard })
    const route = `${whiteboard_path}ack${query}`
    const answer = await api_request(port, route, body, binding_headers(binding), signal)
    return answer.kind === 'answer' && answer.status === 200
  }

  return async (line) => {
    const request = JSON.parse(line) as { id: string; state: string; voice?: Said }

    // A request already in hand was heard when it was taken: its agent has the words.
    if (!request.voice || request.state === 'working') return line

    const received = request.state === 'received' || (await told(request.id, 'received'))
    const sound = received ? await voice_fetch(binding, port, request.id, signal) : null

    if (sound === null) return line

    const directory = fs.mkdtempSync(path.join(os.tmpdir(), `board-ear-${binding.session}-`))
    const name = `${said_name(request.voice)}.${extensions[sound.type] ?? 'audio'}`
    const file = path.join(directory, name)

    try {
      fs.writeFileSync(file, sound.bytes, { mode: 0o600, flag: 'wx' })
      const transcript = await hearer(file)

      if (transcript === null) return `${JSON.stringify({ ...request, state: 'received' })}\n`

      // The words are kept with the request: the person reads them under their recording.
      await told(request.id, 'received', transcript)
      return `${JSON.stringify({ ...request, state: 'received', transcript })}\n`
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }
  }
}

type Said = { type: string; early?: unknown }

// A recording heard as it was made is named for its draft, so the ear finds what it heard of
// it then and hears only the rest.
function said_name(voice: Said | undefined): string {
  const early = voice?.early
  return typeof early === 'string' && voice_early_pattern.test(early) ? `voice-${early}` : 'said'
}

// The board holds a question for a few seconds; one that cannot be asked is asked again
// after this long, and one that does not know of early sound, seldom.
const early_retry_ms = 1000
const early_unknown_ms = 30_000

// Hands the ear each voice message as it is recorded, grown since it last heard it, for as
// long as the listener is connected. What the ear makes of it is not used here: it keeps it,
// and the message, once sent, is heard in a moment. It ends when `signal` does.
export async function voice_early_hear(
  binding: Binding,
  port: number,
  hearer: Hearer,
  signal: AbortSignal,
): Promise<void> {
  assert(Number.isInteger(port) && port > 0, 'the board listens on a port')
  const route = `${whiteboard_path}voice/hear?${board_query(binding.session)}`
  const base = `http://127.0.0.1:${port}${route}`
  let heard = { draft: '', pieces: 0 }

  while (!signal.aborted) {
    const url = `${base}&wait=1&draft=${heard.draft}&pieces=${heard.pieces}`
    const sound = await early_ask(url, binding, signal)

    if (typeof sound === 'number') {
      await rested(sound, signal)
      continue
    }

    if (sound === null) continue

    const directory = fs.mkdtempSync(path.join(os.tmpdir(), `board-early-${binding.session}-`))
    const name = `voice-${sound.draft}-so-far.${extensions[sound.type] ?? 'audio'}`
    const file = path.join(directory, name)

    try {
      fs.writeFileSync(file, sound.bytes, { mode: 0o600, flag: 'wx' })
      await hearer(file)
    } finally {
      fs.rmSync(directory, { recursive: true, force: true })
    }

    heard = { draft: sound.draft, pieces: sound.pieces }
  }
}

async function early_ask(url: string, binding: Binding, signal: AbortSignal) {
  let reply: Response

  try {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(20_000)])
    const headers = binding_headers(binding)
    reply = await fetch(url, { headers, redirect: 'error', signal: bounded })
  } catch {
    return signal.aborted ? null : early_retry_ms
  }

  if (reply.status === 204) return null

  const draft = reply.headers.get('x-voice-draft') ?? ''
  const pieces = Number(reply.headers.get('x-voice-pieces'))
  const type = reply.headers.get('content-type') ?? ''

  if (!reply.ok || !voice_early_pattern.test(draft) || !Number.isSafeInteger(pieces)) {
    await reply.body?.cancel()
    return reply.status === 404 ? early_unknown_ms : early_retry_ms
  }

  const bytes = Buffer.from(await reply.arrayBuffer())
  assert(bytes.length > 0, 'the board sends sound or no content')
  return { draft, pieces, type, bytes }
}

const rested = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
  })
