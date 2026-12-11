// The listener's ear for talk while sketching (`shared/take.ts`). While a person talks and
// draws, the board holds each phrase's sound as it comes. With the agent's own transcriber,
// the listener asks the board for something to hear, runs the transcriber on it, and tells
// the board the words: the phrase so far, about once a second, and then the whole of it. The
// person reads the words on their canvas as they speak. Nothing here calls a model but the
// program the agent named.
//
// A request that is a take then reaches the agent with its phrases written into the line, so
// the agent wakes to what was said and the shapes drawn with it.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert } from '../shared/assert'
import { board_query } from '../shared/board_session'
import { voice_types } from '../shared/chat_voice'
import { stream_frame_bytes_max } from '../shared/request_stream'
import { phrase_bytes_max, take_id_pattern, takes_named } from '../shared/take'
import { whiteboard_path, type Binding } from '../shared/whiteboard'
import { api_request } from './board_client'
import type { Hearer } from './listen_ear'
import { binding_headers } from './whiteboard_scope'

// The board holds a question for a few seconds; a board that cannot be asked is asked again
// after this long, and one that does not know of takes, seldom.
const retry_ms = 1000
const ask_timeout_ms = 20_000
const unknown_retry_ms = 30_000
const extensions: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
}

type Heard = {
  take: string
  phrase: number
  pieces: number
  whole: boolean
  type: string
  bytes: Buffer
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

// Something to hear, nothing yet, or a board that could not be asked (after how long to ask).
async function hear_ask(url: string, binding: Binding, signal: AbortSignal) {
  let reply: Response

  try {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(ask_timeout_ms)])
    const headers = binding_headers(binding)
    reply = await fetch(url, { headers, redirect: 'error', signal: bounded })
  } catch {
    return retry_ms
  }

  if (reply.status === 204) return null

  const type = reply.headers.get('content-type') ?? ''
  const take = reply.headers.get('x-take') ?? ''
  const phrase = Number(reply.headers.get('x-take-phrase'))
  const pieces = Number(reply.headers.get('x-take-pieces'))
  const whole = reply.headers.get('x-take-whole') === '1'
  const known = voice_types.some((voice) => voice === type) && take_id_pattern.test(take)

  if (!reply.ok || !known || !Number.isInteger(phrase) || !Number.isInteger(pieces)) {
    await reply.body?.cancel()
    return reply.status === 404 ? unknown_retry_ms : retry_ms
  }

  const bytes = Buffer.from(await reply.arrayBuffer())

  if (bytes.length === 0 || bytes.length > phrase_bytes_max) return retry_ms

  return { take, phrase, pieces, whole, type, bytes } satisfies Heard
}

// Runs the transcriber on one phrase's sound, in a private file named for the phrase. The name
// says whether it is the whole of it, so a transcriber may be quick while the person speaks
// and take its time over the words that are kept.
async function heard_words(sound: Heard, session: string, hearer: Hearer): Promise<string> {
  assert(sound.bytes.length > 0, 'there is sound to hear')
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), `board-take-${session}-`))
  const name = `phrase-${sound.phrase}${sound.whole ? '' : '-so-far'}`
  const file = path.join(directory, `${name}.${extensions[sound.type] ?? 'audio'}`)

  try {
    fs.writeFileSync(file, sound.bytes, { mode: 0o600, flag: 'wx' })
    return (await hearer(file)) ?? ''
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
}

// Hears takes for as long as the listener is connected. It ends when `signal` does.
export async function takes_hear(
  binding: Binding,
  port: number,
  hearer: Hearer,
  signal: AbortSignal,
): Promise<void> {
  assert(Number.isInteger(port) && port > 0, 'the board listens on a port')
  const query = board_query(binding.session)
  const url = `http://127.0.0.1:${port}${whiteboard_path}take/hear?${query}&wait=1`

  while (!signal.aborted) {
    const sound = await hear_ask(url, binding, signal)

    if (sound === null) continue

    if (typeof sound === 'number') {
      await rested(sound, signal)
      continue
    }

    // Whatever the transcriber made of it is told, even nothing: the board then offers the
    // phrase again only when there is more of it. Words for the sound so far never settle a
    // phrase, though another listener was given it whole meanwhile.
    const words = await heard_words(sound, binding.session, hearer).catch(() => '')
    const { take, phrase, pieces, whole } = sound
    const body = JSON.stringify({ take, phrase, pieces, words, whole })
    const route = `${whiteboard_path}take/heard?${query}`
    const told = await api_request(port, route, body, binding_headers(binding), signal)

    if (told.kind !== 'answer' || told.status >= 500) await rested(retry_ms, signal)
  }
}

// A take as a line carries it: its phrases, and when some had to be left out, how many and
// the command that reads them all.
type Carried = { id: string; phrases: unknown[]; phrases_omitted?: number; read_with?: string }

// The line with its takes written in, inside one frame. Where they do not all fit, phrases
// are left out from the end of the longest take until they do, and each take cut short says
// how many are missing and how to read them. The request itself always goes out.
export function takes_fitted(request: object, takes: readonly Carried[], bytes_max: number) {
  assert(takes.length >= 1, 'there is a take to write in')
  const carried = takes.map((take) => ({ ...take, phrases: [...take.phrases] }))
  const line = () => {
    const several = carried.length > 1 ? { takes: carried } : {}
    return `${JSON.stringify({ ...request, take: carried[0], ...several })}\n`
  }

  // A line that names several carries the first twice: once as `take`, for readers of that.
  while (Buffer.byteLength(line()) > bytes_max) {
    const longest = carried.reduce((most, take) =>
      take.phrases.length > most.phrases.length ? take : most,
    )

    if (longest.phrases.length === 0) return `${JSON.stringify(request)}\n`

    const kept = Math.floor(longest.phrases.length / 2)
    longest.phrases_omitted = (longest.phrases_omitted ?? 0) + longest.phrases.length - kept
    longest.read_with = `whiteboard-take --binding <file> --take ${longest.id} --out <file>`
    longest.phrases.length = kept
  }

  return line()
}

// A request line with its takes written in, when its words name any the board still keeps.
// Any other line is returned as it came.
export async function take_inlined(
  line: string,
  binding: Binding,
  port: number,
  signal: AbortSignal,
): Promise<string> {
  assert(line.endsWith('\n'), 'a request is one whole line')
  const request = JSON.parse(line) as { text?: string }
  const takes: Carried[] = []

  for (const id of takes_named(request.text)) {
    const route = `${whiteboard_path}take/read?${board_query(binding.session)}&take=${id}`
    const read = await api_request(port, route, null, binding_headers(binding), signal)

    if (read.kind !== 'answer' || read.status !== 200 || read.body.id !== id) continue

    // The shapes are saved with whiteboard-take: a line stays small enough to read at a glance.
    const { shapes: _shapes, ...take } = read.body
    takes.push(take as Carried)
  }

  return takes.length === 0 ? line : takes_fitted(request, takes, stream_frame_bytes_max)
}
