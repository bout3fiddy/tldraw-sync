// The Mac's side of the handshake server, with no network of its own: each frame from the handshake
// server becomes a request or a live connection to this board's own relay listener, and each answer
// goes back as frames. The handshake server decides who may come in; the board decides again
// (http.ts), as for any device. relay_client.ts does what comes back from here. A handshake server
// that breaks the rules of its frames is left, and called again.

import { assert } from '../shared/assert'
import {
  frame,
  frame_decode,
  frame_encode,
  headers_crossing,
  live_message_bytes_max,
  piece_bytes_max,
  close_code_ok,
  codes_listed_max,
  devices_listed_max,
  reason_cut,
  streams_max,
  window_pieces,
  type Frame,
  type Header,
} from '../shared/relay_frames'

export type ClientAction =
  | { kind: 'handshake'; bytes: Uint8Array }
  | { kind: 'fetch'; id: number; method: string; path: string; headers: Header[]; body: boolean }
  | { kind: 'fetch_piece'; id: number; bytes: Uint8Array }
  | { kind: 'fetch_done'; id: number }
  | { kind: 'cancel'; id: number }
  | { kind: 'resume'; id: number }
  | { kind: 'ws_open'; id: number; path: string; headers: Header[] }
  | { kind: 'ws_send'; id: number; data: string | Uint8Array }
  | { kind: 'ws_close'; id: number; code: number; reason: string }
  | { kind: 'leave'; reason: string }

type Http = {
  kind: 'http'
  receiving: boolean
  recv_room: number // pieces the handshake server may still send here
  send_credit: number // pieces this side may still send the handshake server
  answered: boolean
}

type Live = {
  kind: 'live'
  open: boolean
  parts: Uint8Array[]
  part_bytes: number
  binary: boolean
}

export class RelayClientCore {
  private readonly streams = new Map<number, Http | Live>()

  // `streams`: how many this side takes at once. The far side opens `streams_max` at most; a
  // line of two channels (shared/line_lanes.ts) may hear one opened by one channel before it
  // hears another ended by the other, so it takes as many again before it calls that a breach.
  constructor(private readonly streams_cap: number = streams_max) {
    assert(Number.isInteger(streams_cap) && streams_cap >= streams_max, 'a whole line at least')
    assert(streams_cap <= 2 * streams_max, 'a cap no more than two channels need')
  }

  get streams_open(): number {
    return this.streams.size
  }

  can_send(id: number): boolean {
    const stream = this.streams.get(id)
    assert(Number.isInteger(id) && id >= 0, 'a stream has a whole id')
    assert(stream?.kind !== 'http' || stream.send_credit <= window_pieces, 'credit fits its window')
    return stream?.kind === 'http' && stream.answered && stream.send_credit > 0
  }

  // The connection to the handshake server ended: everything it carried ends here too.
  handshake_closed(): ClientAction[] {
    const actions: ClientAction[] = []
    for (const [id, stream] of this.streams) {
      actions.push(stream.kind === 'http' ? { kind: 'cancel', id } : ws_end(id, 1001, ''))
    }
    this.streams.clear()
    assert(this.streams.size === 0, 'nothing is carried without the handshake server')
    assert(actions.length <= this.streams_cap, 'the streams ended were few')
    return actions
  }

  from_handshake(data: unknown): ClientAction[] {
    const f = frame_decode(data)
    if ('refused' in f) return this.leave(f.refused)

    if (f.type === frame.request || f.type === frame.ws_open) {
      if (this.streams.has(f.id)) return this.leave('a stream opened twice')
      if (this.streams.size >= this.streams_cap) return this.leave('too many streams')
    }

    if (f.type === frame.request) {
      const body = f.method !== 'GET' && f.method !== 'HEAD'
      this.streams.set(f.id, {
        kind: 'http',
        receiving: true,
        recv_room: window_pieces,
        send_credit: window_pieces,
        answered: false,
      })
      assert(this.streams.size <= this.streams_cap, 'the streams are few')
      return [{ kind: 'fetch', id: f.id, method: f.method, path: f.path, headers: f.headers, body }]
    }

    if (f.type === frame.ws_open) {
      this.streams.set(f.id, { kind: 'live', open: false, parts: [], part_bytes: 0, binary: false })
      assert(this.streams.size <= this.streams_cap, 'the streams are few')
      return [{ kind: 'ws_open', id: f.id, path: f.path, headers: f.headers }]
    }

    const stream = this.streams.get(f.id)
    // A stream this side has finished: what the handshake server sent before it heard is let fall.
    if (stream === undefined) return []

    return stream.kind === 'http' ? this.http_frame(f, stream) : this.live_frame(f, stream)
  }

  private http_frame(f: Frame, stream: Http): ClientAction[] {
    const id = f.id
    assert(stream.recv_room >= 0 && stream.recv_room <= window_pieces, 'room fits its window')
    assert(stream.send_credit >= 0 && stream.send_credit <= window_pieces, 'credit fits too')
    switch (f.type) {
      case frame.body:
        if (!stream.receiving || stream.recv_room < 1) return this.leave('a piece without room')
        stream.recv_room -= 1
        return [{ kind: 'fetch_piece', id, bytes: f.bytes }]
      case frame.end:
        if (!stream.receiving) return this.leave('a second end')
        stream.receiving = false
        return [{ kind: 'fetch_done', id }]
      case frame.abort:
        this.streams.delete(id)
        return [{ kind: 'cancel', id }]
      case frame.credit: {
        if (stream.send_credit + f.pieces > window_pieces) return this.leave('too much room')
        const was = stream.send_credit
        stream.send_credit += f.pieces
        return was === 0 ? [{ kind: 'resume', id }] : []
      }
    }
    return this.leave('a frame not for a request')
  }

  private live_frame(f: Frame, stream: Live): ClientAction[] {
    const id = f.id
    assert(stream.part_bytes <= live_message_bytes_max, 'a message in parts is bounded')
    assert(stream.parts.length > 0 || stream.part_bytes === 0, 'no bytes are held without parts')
    switch (f.type) {
      case frame.ws_data: {
        if (!stream.open) return this.leave('live data before it opened')
        if (stream.parts.length > 0 && stream.binary !== f.binary) {
          return this.leave('a message changed kind')
        }
        stream.binary = f.binary
        stream.part_bytes += f.bytes.length
        if (stream.part_bytes > live_message_bytes_max) return this.leave('a message too large')
        stream.parts.push(f.bytes)
        if (f.more) return []
        const whole = joined(stream.parts, stream.part_bytes)
        stream.parts = []
        stream.part_bytes = 0
        try {
          const data = f.binary ? whole : new TextDecoder('utf-8', { fatal: true }).decode(whole)
          return [{ kind: 'ws_send', id, data }]
        } catch {
          return this.leave('live text is not UTF-8')
        }
      }
      case frame.ws_close:
        this.streams.delete(id)
        return [{ kind: 'ws_close', id, code: f.code, reason: f.reason }]
      case frame.abort:
        this.streams.delete(id)
        return [{ kind: 'ws_close', id, code: 1001, reason: '' }]
    }
    return this.leave('a frame not for a live connection')
  }

  // The local fetch read a piece of the request body: the handshake server may send one more.
  local_took(id: number): ClientAction[] {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'http') return []
    assert(stream.recv_room < window_pieces, 'only a piece received is taken')
    stream.recv_room += 1
    assert(stream.recv_room <= window_pieces, 'room never grows past its window')
    return [handshake({ type: frame.credit, id, pieces: 1 })]
  }

  local_head(id: number, status: number, headers: Iterable<[string, string]>): ClientAction[] {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'http' || stream.answered) return []
    assert(Number.isInteger(status) && status >= 200 && status <= 599, 'an answer has a status')
    stream.answered = true
    assert(this.streams.get(id) === stream, 'the answer is for its own stream')
    return [handshake({ type: frame.response, id, status, headers: headers_crossing(headers) })]
  }

  local_piece(id: number, bytes: Uint8Array): ClientAction[] {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'http') return []
    assert(this.can_send(id), 'a piece is sent only into room the handshake server gave')
    assert(bytes.length > 0 && bytes.length <= piece_bytes_max, 'the caller cuts pieces')
    stream.send_credit -= 1
    return [handshake({ type: frame.body, id, bytes })]
  }

  local_end(id: number): ClientAction[] {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'http' || !stream.answered) return []
    assert(!stream.receiving || stream.recv_room >= 0, 'an answer may end before its request')
    this.streams.delete(id)
    assert(!this.streams.has(id), 'an ended stream is gone')
    return [handshake({ type: frame.end, id })]
  }

  local_failed(id: number): ClientAction[] {
    const stream = this.streams.get(id)
    if (stream === undefined) return []
    this.streams.delete(id)
    assert(!this.streams.has(id), 'a failed stream is gone')
    assert(Number.isInteger(id) && id > 0, 'only a stream fails, never the keys')
    return [handshake({ type: frame.abort, id })]
  }

  ws_opened(id: number, protocol: string | null): ClientAction[] {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'live' || stream.open) return []
    assert(protocol === null || protocol.length > 0, 'a protocol named is not empty')
    stream.open = true
    assert(stream.parts.length === 0, 'nothing is heard before it opens')
    return [handshake({ type: frame.ws_accept, id, protocol })]
  }

  ws_message(id: number, data: string | Uint8Array): ClientAction[] {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'live' || !stream.open) return []
    const binary = typeof data !== 'string'
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
    // One the handshake server would refuse ends the connection here, as the handshake server
    // would: never the board.
    if (bytes.length > live_message_bytes_max) {
      this.streams.delete(id)
      const reason = 'A message too large for the handshake server.'
      return [handshake({ type: frame.ws_close, id, code: 1009, reason }), ws_end(id, 1009, reason)]
    }
    const taken = bytes.length <= live_message_bytes_max
    assert(taken, 'only a message the handshake server takes crosses it')
    const step = piece_bytes_max - 1
    const actions: ClientAction[] = []
    for (let at = 0; at === 0 || at < bytes.length; at += step) {
      const piece = bytes.subarray(at, at + step)
      const more = at + step < bytes.length
      actions.push(handshake({ type: frame.ws_data, id, binary, more, bytes: piece }))
    }
    return actions
  }

  ws_closed(id: number, code: number, reason: string): ClientAction[] {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'live') return []
    this.streams.delete(id)
    assert(!this.streams.has(id), 'a closed connection is gone')
    if (!stream.open) return [handshake({ type: frame.abort, id })]
    const sent = close_code_ok(code) ? code : 1001
    assert(close_code_ok(sent), 'the handshake server is told a code it accepts')
    return [handshake({ type: frame.ws_close, id, code: sent, reason: reason_cut(reason) })]
  }

  keys(devices: readonly string[], codes: readonly [string, number][]): ClientAction[] {
    assert(devices.length <= devices_listed_max, 'the devices fit one keys frame')
    assert(codes.length <= codes_listed_max, 'the codes fit one keys frame')
    return [handshake({ type: frame.keys, id: 0, devices: [...devices], codes: [...codes] })]
  }

  // The build of the app this Mac runs: the handshake server serves the app's pages and files from
  // its own copy of that build, and never takes them from the Mac.
  app(id: string, generation: string | null, direct = false): ClientAction[] {
    assert(/^[0-9a-f]{64}$/.test(id), 'a build is named by its digest')
    assert(generation === null || generation.startsWith('n1-'), 'a generation of the board')
    const said = { type: frame.app, id: 0, app: id, generation } as const
    return [handshake(direct ? { ...said, direct } : said)]
  }

  private leave(reason: string): ClientAction[] {
    assert(reason.length > 0, 'leaving says why')
    const actions = this.handshake_closed()
    assert(this.streams.size === 0, 'a handshake server left carries nothing')
    return [...actions, { kind: 'leave', reason }]
  }
}

const handshake = (f: Frame): ClientAction => ({ kind: 'handshake', bytes: frame_encode(f) })

const ws_end = (id: number, code: number, reason: string): ClientAction => ({
  kind: 'ws_close',
  id,
  code,
  reason,
})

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
