// The door's judgement, with no clock, network or storage of its own: what a visitor may do,
// and what each frame from the Mac means. Cloudflare's part (worker.ts) turns requests and
// sockets into calls here, and does what comes back. A visitor gets in with a device key the
// Mac gave out, or with a pairing code it is showing now, and nothing else; a stranger learns
// nothing, not even whether a Mac is here. A Mac that breaks the rules of its frames is cut off.

import { assert } from '../shared/assert'
import {
  answer_headers,
  frame,
  frame_decode,
  frame_encode,
  piece_bytes_max,
  streams_max,
  window_pieces,
  live_message_bytes_max,
  close_code_ok,
  reason_cut,
  request_head_fits,
  type Frame,
  type Header,
} from '../shared/relay_frames'

export type Visit = {
  readonly method: string
  readonly path: string
  readonly headers: Header[]
  readonly websocket: boolean
  readonly body: boolean
  readonly ip: string
  readonly origin: string | null
  // sha256 of the device cookie, and of the ?device= code, worked out by the caller.
  readonly key_digest: string | null
  readonly code_digest: string | null
}

export type Keys = {
  readonly devices: readonly string[]
  readonly codes: readonly [string, number][]
}

export type Refusal = { readonly status: 400 | 404 | 503; readonly words: string }

export type DoorAction =
  | { kind: 'mac'; bytes: Uint8Array }
  | { kind: 'head'; id: number; status: number; headers: Header[] }
  | { kind: 'piece'; id: number; bytes: Uint8Array }
  | { kind: 'end'; id: number }
  | { kind: 'fail'; id: number }
  | { kind: 'pull'; id: number }
  | { kind: 'accept'; id: number; protocol: string | null }
  | { kind: 'live'; id: number; data: string | Uint8Array }
  | { kind: 'shut'; id: number; code: number; reason: string }
  | { kind: 'drop_mac'; reason: string }
  | { kind: 'keys_keep'; keys: Keys }

type Http = {
  kind: 'http'
  answering: boolean
  uploading: boolean
  send_credit: number // pieces the door may still send the Mac
  recv_room: number // pieces the Mac may still send the door
}

type Live = {
  kind: 'live'
  open: boolean
  parts: Uint8Array[]
  part_bytes: number
  binary: boolean
}

export const nothing_here: Refusal = { status: 404, words: 'Nothing here.' }
export const mac_away: Refusal = {
  status: 503,
  words: 'Your computer is not connected to the door right now. Is it on, and online?',
}
const busy: Refusal = { status: 503, words: 'Busy. Try again in a moment.' }
const unfit: Refusal = { status: 400, words: 'That request is too long or malformed.' }
const code_life_ms_max = 11 * 60_000

// What a door holds of live messages its Mac has begun and not finished, over all of them: two
// boards at their largest. Cloudflare may run other people's doors in the same memory.
const live_held_bytes_max = 2 * live_message_bytes_max

export class DoorCore {
  private mac = false
  private devices = new Set<string>()
  private codes = new Map<string, number>()
  private readonly streams = new Map<number, Http | Live>()
  private next_id = 1

  constructor(private readonly own_origin: string) {
    assert(/^https:\/\/[a-z0-9]+\.[a-z0-9.-]+$/.test(own_origin), 'the door has its own origin')
  }

  // After the door slept: the keys it kept, and the live connections still open.
  restore(keys: Keys | null, live: readonly number[], mac: boolean): void {
    assert(this.streams.size === 0, 'a door is restored before it serves')
    if (keys !== null) this.keys_set(keys)
    for (const id of live) {
      assert(Number.isInteger(id) && id > 0, 'a live connection has its id')
      this.streams.set(id, { kind: 'live', open: true, parts: [], part_bytes: 0, binary: false })
      this.next_id = Math.max(this.next_id, id + 1)
    }
    this.mac = mac
  }

  get mac_here(): boolean {
    return this.mac
  }

  get streams_open(): number {
    return this.streams.size
  }

  // A Mac came: any streams of one before it end, unanswered.
  mac_open(): DoorAction[] {
    const actions = this.all_failed()
    this.mac = true
    assert(this.streams.size === 0, 'a new Mac starts with no streams')
    return actions
  }

  mac_closed(): DoorAction[] {
    const actions = this.all_failed()
    this.mac = false
    return actions
  }

  // A visitor at the door. Either refused, or let in as a stream to the Mac.
  visit(v: Visit, now_ms: number): { refused: Refusal } | { id: number; actions: DoorAction[] } {
    assert(Number.isFinite(now_ms), 'a visit happens at a time')
    const key = v.key_digest !== null && this.devices.has(v.key_digest)
    const until = v.code_digest === null ? 0 : (this.codes.get(v.code_digest) ?? 0)
    // A Mac's code lives ten minutes. One said to live longer is no code of a Mac's own.
    const code = until > now_ms && until - now_ms <= code_life_ms_max
    const pairing = code && ((v.method === 'GET' && !v.websocket) || pairing_post(v.method, v.path))
    const writes = v.websocket || (v.method !== 'GET' && v.method !== 'HEAD')

    if (v.path.startsWith('/.relay')) return { refused: nothing_here }

    // A refusal is the same however often it is met: a door that counted would show it is real.
    if (!key && !pairing) return { refused: nothing_here }

    // A page elsewhere may not write here, nor open a live connection, with this device's key.
    if (writes && v.origin !== this.own_origin) return { refused: nothing_here }

    if (!request_head_fits(v.method, v.path, v.headers)) return { refused: unfit }

    if (!this.mac) return { refused: mac_away }

    if (this.streams.size >= streams_max) return { refused: busy }

    const id = this.next_id
    this.next_id = id === 0xffff_ffff ? 1 : id + 1
    assert(!this.streams.has(id), 'a new stream has a new id')

    if (v.websocket) {
      this.streams.set(id, { kind: 'live', open: false, parts: [], part_bytes: 0, binary: false })
      const open = { type: frame.ws_open, id, path: v.path, headers: v.headers } as const
      return { id, actions: [mac(open)] }
    }

    const stream: Http = {
      kind: 'http',
      answering: false,
      uploading: v.body,
      send_credit: window_pieces,
      recv_room: window_pieces,
    }
    this.streams.set(id, stream)
    const request = { type: frame.request, id, method: v.method, path: v.path, headers: v.headers }
    const actions: DoorAction[] = [mac(request as Frame)]
    actions.push(v.body ? { kind: 'pull', id } : mac({ type: frame.end, id }))
    return { id, actions }
  }

  // A piece of a visitor's body, read after a pull.
  visitor_piece(id: number, bytes: Uint8Array): DoorAction[] {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'http' || !stream.uploading) return []
    assert(bytes.length > 0 && bytes.length <= piece_bytes_max, 'the caller cuts pieces')
    assert(stream.send_credit > 0, 'a piece is read only when the Mac has room for it')
    stream.send_credit -= 1
    const actions: DoorAction[] = [mac({ type: frame.body, id, bytes })]
    if (stream.send_credit > 0) actions.push({ kind: 'pull', id })
    return actions
  }

  visitor_done(id: number): DoorAction[] {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'http' || !stream.uploading) return []
    stream.uploading = false
    return [mac({ type: frame.end, id })]
  }

  // The visitor went away before the answer ended, or closed its live connection.
  visitor_gone(id: number, code = 1001, reason = ''): DoorAction[] {
    const stream = this.streams.get(id)
    if (stream === undefined) return []
    this.streams.delete(id)
    if (stream.kind === 'live' && stream.open) {
      return [mac({ type: frame.ws_close, id, code: code_sent(code), reason: reason_cut(reason) })]
    }
    return [mac({ type: frame.abort, id })]
  }

  // The visitor has taken a piece of the answer: the Mac may send one more.
  visitor_took(id: number): DoorAction[] {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'http') return []
    assert(stream.recv_room < window_pieces, 'only a piece sent is taken')
    stream.recv_room += 1
    return [mac({ type: frame.credit, id, pieces: 1 })]
  }

  // A live message from the visitor, cut into pieces for the Mac.
  visitor_live(id: number, data: string | Uint8Array): DoorAction[] {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'live' || !stream.open) return []
    const binary = typeof data !== 'string'
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
    if (bytes.length > live_message_bytes_max) return this.visitor_gone(id, 1009, 'Too large.')
    const step = piece_bytes_max - 1
    const actions: DoorAction[] = []
    for (let at = 0; at === 0 || at < bytes.length; at += step) {
      const piece = bytes.subarray(at, at + step)
      const more = at + step < bytes.length
      actions.push(mac({ type: frame.ws_data, id, binary, more, bytes: piece }))
    }
    return actions
  }

  // A frame from the Mac.
  from_mac(data: unknown): DoorAction[] {
    if (!this.mac) return []
    const f = frame_decode(data)
    if ('refused' in f) return this.violation(f.refused)

    if (f.type === frame.keys) {
      this.keys_set(f)
      return [{ kind: 'keys_keep', keys: { devices: f.devices, codes: [...this.codes] } }]
    }

    const stream = this.streams.get(f.id)
    // A stream the visitor has left: what the Mac sent before it heard is let fall.
    if (stream === undefined) return []

    if (stream.kind === 'http') return this.http_frame(f, stream)
    return this.live_frame(f, stream)
  }

  private http_frame(f: Frame, stream: Http): DoorAction[] {
    const id = f.id
    switch (f.type) {
      case frame.response:
        if (stream.answering) return this.violation('a second answer')
        stream.answering = true
        return [{ kind: 'head', id, status: f.status, headers: answer_headers(f.headers) }]
      case frame.body:
        if (!stream.answering || stream.recv_room < 1) return this.violation('a piece without room')
        stream.recv_room -= 1
        return [{ kind: 'piece', id, bytes: f.bytes }]
      case frame.end:
        if (!stream.answering) return this.violation('an end without an answer')
        this.streams.delete(id)
        return [{ kind: 'end', id }]
      case frame.abort:
        this.streams.delete(id)
        return [{ kind: 'fail', id }]
      case frame.credit: {
        if (stream.send_credit + f.pieces > window_pieces) return this.violation('too much room')
        const was = stream.send_credit
        stream.send_credit += f.pieces
        return was === 0 && stream.uploading ? [{ kind: 'pull', id }] : []
      }
    }
    return this.violation('a frame not for a request')
  }

  private live_frame(f: Frame, stream: Live): DoorAction[] {
    const id = f.id
    switch (f.type) {
      case frame.ws_accept:
        if (stream.open) return this.violation('a second accept')
        stream.open = true
        return [{ kind: 'accept', id, protocol: f.protocol }]
      case frame.ws_data: {
        if (!stream.open) return this.violation('live data before accept')
        if (stream.parts.length > 0 && stream.binary !== f.binary) {
          return this.violation('a message changed kind')
        }
        stream.binary = f.binary
        if (this.held_bytes() + f.bytes.length > live_held_bytes_max) {
          return this.violation('too much of its messages held')
        }
        stream.part_bytes += f.bytes.length
        if (stream.part_bytes > live_message_bytes_max) return this.violation('a message too large')
        stream.parts.push(f.bytes)
        if (f.more) return []
        const whole = joined(stream.parts, stream.part_bytes)
        stream.parts = []
        stream.part_bytes = 0
        const text = () => new TextDecoder('utf-8', { fatal: true }).decode(whole)
        try {
          return [{ kind: 'live', id, data: f.binary ? whole : text() }]
        } catch {
          return this.violation('live text is not UTF-8')
        }
      }
      case frame.ws_close:
        this.streams.delete(id)
        return [{ kind: 'shut', id, code: f.code, reason: f.reason }]
      case frame.abort:
        this.streams.delete(id)
        return [{ kind: 'shut', id, code: 1011, reason: 'The computer closed it.' }]
    }
    return this.violation('a frame not for a live connection')
  }

  private keys_set(keys: Keys): void {
    assert(keys.devices.length <= 32 && keys.codes.length <= 4, 'the keys are few')
    this.devices = new Set(keys.devices)
    // A code the door has heard of keeps the life it was first given: said again, it lives no
    // longer, so no one link stays a way in.
    const heard = this.codes
    const first = (d: string, until: number) => Math.min(until, heard.get(d) ?? until)
    this.codes = new Map(keys.codes.map(([d, until]) => [d, first(d, until)] as const))
    assert(this.codes.size <= keys.codes.length, 'the door keeps only codes it was told')
  }

  private held_bytes(): number {
    let held = 0
    for (const s of this.streams.values()) if (s.kind === 'live') held += s.part_bytes
    assert(held >= 0 && held <= live_held_bytes_max, 'a door holds a bounded amount')
    return held
  }

  private violation(reason: string): DoorAction[] {
    return [...this.mac_closed(), { kind: 'drop_mac', reason }]
  }

  private all_failed(): DoorAction[] {
    const actions: DoorAction[] = []
    for (const [id, stream] of this.streams) {
      if (stream.kind === 'http') actions.push({ kind: 'fail', id })
      else actions.push({ kind: 'shut', id, code: 1012, reason: 'The computer went away.' })
    }
    this.streams.clear()
    return actions
  }
}

const mac = (f: Frame): DoorAction => ({ kind: 'mac', bytes: frame_encode(f) })

const pairing_post = (method: string, path: string) =>
  method === 'POST' && (path === '/api/devices/pair' || path.startsWith('/api/devices/pair?'))

// A visitor's close code as the Mac may be told it: one only a server may send becomes 1001.
const code_sent = (code: number) =>
  close_code_ok(code) && code !== 1011 && code !== 1012 && code !== 1013 && code !== 1014
    ? code
    : 1001

function joined(parts: Uint8Array[], length: number): Uint8Array {
  if (parts.length === 1) return parts[0]!
  const whole = new Uint8Array(length)
  let at = 0
  for (const part of parts) {
    whole.set(part, at)
    at += part.length
  }
  assert(at === length, 'the parts make the whole')
  return whole
}
