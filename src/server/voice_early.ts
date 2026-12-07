// A voice message heard while it is recorded. The chat's microphone sends its sound here a
// second at a time as the person speaks; an agent's listener is handed the recording as it
// grows, and its transcriber hears each stretch between pauses once, so that at Send only the
// last words are new. The message itself is sent as always, whole, and names the draft its
// sound came in as. The board hears nothing, and keeps the sound in memory for a few minutes.

import { assert } from '../shared/assert'
import { chat_wait_ms } from '../shared/constants'
import {
  voice_bytes_max,
  voice_container,
  voice_early_pattern,
  voice_seconds_max,
  type VoiceType,
} from '../shared/chat_voice'
import { piece_base64_max, piece_bytes_max } from '../shared/take'
import type { Board } from './board'
import { body_read, json_error } from './http_body'
import { json_no_store } from './http_sessions'

export const early_drafts_max = 4
export const early_kept_ms = 10 * 60_000
// A piece a second, and a few to spare for a recorder that sends them sooner.
export const early_pieces_max = voice_seconds_max + 8

type Draft = { id: string; type: VoiceType; parts: Uint8Array[]; bytes: number; at_ms: number }
export type EarlyOutcome = 'kept' | 'invalid' | 'order' | 'full'
export type EarlySound = {
  id: string
  type: VoiceType
  pieces: number
  bytes: Uint8Array<ArrayBuffer>
}

export class VoiceEarly {
  // Oldest first: a draft that grows moves to the end.
  private readonly drafts = new Map<string, Draft>()
  private readonly watchers = new Set<() => void>()

  constructor(private readonly now_ms: () => number) {}

  // Piece `n` of a draft, counted from nought. The first names the container; each after
  // follows the last kept.
  put(id: string, n: number, bytes: Uint8Array): EarlyOutcome {
    assert(bytes instanceof Uint8Array, 'a piece is bytes')

    if (!voice_early_pattern.test(id) || !Number.isSafeInteger(n) || n < 0) return 'invalid'

    if (bytes.length === 0 || bytes.length > piece_bytes_max) return 'invalid'

    this.expire()
    const prior = this.drafts.get(id)
    const type = n === 0 && prior === undefined ? voice_container(bytes) : (prior?.type ?? null)

    if (type === null) return n === 0 ? 'invalid' : 'order'

    const draft = prior ?? { id, type, parts: [], bytes: 0, at_ms: 0 }

    if (n !== draft.parts.length) return 'order'

    if (draft.parts.length >= early_pieces_max || draft.bytes + bytes.length > voice_bytes_max) {
      return 'full'
    }

    draft.parts.push(bytes)
    draft.bytes += bytes.length
    draft.at_ms = this.now_ms()
    this.drafts.delete(id)
    this.drafts.set(id, draft)

    if (this.drafts.size > early_drafts_max) this.drafts.delete(this.drafts.keys().next().value!)

    assert(this.drafts.size <= early_drafts_max, 'few drafts are kept')
    for (const watcher of [...this.watchers]) watcher()

    return 'kept'
  }

  // The newest draft, whole so far, unless the asker has heard it as far as it goes.
  hear(heard_id: string | null, heard_pieces: number): EarlySound | null {
    assert(Number.isSafeInteger(heard_pieces) && heard_pieces >= 0, 'pieces are counted')
    this.expire()
    const newest = [...this.drafts.values()].at(-1)

    if (newest === undefined) return null

    const heard = newest.id === heard_id ? heard_pieces : 0

    if (newest.parts.length <= heard) return null

    const bytes = new Uint8Array(new ArrayBuffer(newest.bytes))
    let at = 0
    for (const part of newest.parts) {
      bytes.set(part, at)
      at += part.length
    }
    assert(at === newest.bytes, 'the sound is its pieces end to end')
    return { id: newest.id, type: newest.type, pieces: newest.parts.length, bytes }
  }

  // Lets a draft go once its message is sent: what comes of it after is not kept.
  forget(id: string): void {
    assert(voice_early_pattern.test(id), 'a draft is named')
    this.drafts.delete(id)
    assert(!this.drafts.has(id), 'the draft is gone')
  }

  // Calls `changed` when a draft grows, until the returned function is called.
  watch(changed: () => void): () => void {
    assert(this.watchers.size < 64, 'few listeners wait on a board')
    assert(!this.watchers.has(changed), 'a listener waits once')
    this.watchers.add(changed)
    return () => this.watchers.delete(changed)
  }

  private expire(): void {
    const now = this.now_ms()
    assert(Number.isFinite(now), 'the clock reads a time')
    for (const [id, draft] of this.drafts) {
      if (now - draft.at_ms > early_kept_ms) this.drafts.delete(id)
    }
    assert(this.drafts.size <= early_drafts_max, 'few drafts are kept')
  }
}

// A page gives the board a piece of what is being recorded.
export async function early_page_route(board: Board, request: Request): Promise<Response> {
  assert(board.early instanceof VoiceEarly, 'a board keeps early sound')
  const body = await body_read(request, piece_base64_max + 1024)

  if (!body.ok) return body.response

  const { draft, n, audio, ...rest } = (body.value ?? {}) as Record<string, unknown>
  const text = typeof audio === 'string' && audio.length <= piece_base64_max ? audio : ''
  const bytes = new Uint8Array(Buffer.from(text, 'base64'))
  const exact = text !== '' && Buffer.from(bytes).toString('base64') === text

  if (typeof draft !== 'string' || typeof n !== 'number' || !exact || Object.keys(rest).length) {
    return json_error(400, 'invalid_early', 'Check the recording piece.')
  }

  const outcome = board.early.put(draft, n, bytes)
  assert(['kept', 'invalid', 'order', 'full'].includes(outcome), 'a piece is kept or refused')
  return outcome === 'kept'
    ? json_no_store({ kept: true })
    : json_error(outcome === 'invalid' ? 400 : 409, `early_${outcome}`, 'Piece not kept.')
}

// The listener asks for the recording as it has grown since it last heard it, and is held
// until it grows. No content means nothing new.
export async function early_host_route(board: Board, url: URL, request: Request) {
  assert(board.early instanceof VoiceEarly, 'a board keeps early sound')
  const heard_id = url.searchParams.get('draft')
  const heard_pieces = Number(url.searchParams.get('pieces') ?? '0')
  const pieces = Number.isSafeInteger(heard_pieces) && heard_pieces >= 0 ? heard_pieces : 0
  let sound = board.early.hear(heard_id, pieces)

  if (sound === null && url.searchParams.get('wait') === '1') {
    await grown(board, request)
    sound = board.early.hear(heard_id, pieces)
  }

  if (sound === null) return new Response(null, { status: 204 })

  assert(sound.bytes.length > 0 && sound.pieces >= 1, 'there is sound to hear')
  return new Response(sound.bytes, {
    headers: {
      'content-type': sound.type,
      'cache-control': 'no-store',
      'content-length': String(sound.bytes.length),
      'x-voice-draft': sound.id,
      'x-voice-pieces': String(sound.pieces),
      'x-content-type-options': 'nosniff',
    },
  })
}

function grown(board: Board, request: Request): Promise<void> {
  assert(chat_wait_ms > 0, 'a held question ends')

  if (request.signal.aborted) return Promise.resolve()

  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      stop()
      request.signal.removeEventListener('abort', done)
      resolve()
    }
    const stop = board.early.watch(done)
    const timer = setTimeout(done, chat_wait_ms)
    request.signal.addEventListener('abort', done, { once: true })
    assert(!request.signal.aborted, 'the question is held while it is open')
  })
}
