// The far side of a line from the one RelayClientCore answers (relay_client_core.ts), for a page
// that holds the line itself: its channel straight to its own computer (client/direct_line.ts).
// With no clock or network of its own. Each request the page makes, and each live connection it
// opens, becomes a stream of frames (relay_frames.ts), and each frame from the computer becomes
// what the page is to be told. It is the handshake server's part in a visit
// (relay/handshake_core.ts) without the handshake server's judgement: nobody else comes in by a
// page's own line, and the computer judges every stream again. A computer that breaks the rules of
// its frames is left.

import { assert } from './assert'
import {
  close_code_ok,
  frame,
  frame_decode,
  frame_encode,
  live_message_bytes_max,
  piece_bytes_max,
  reason_cut,
  request_head_fits,
  streams_max,
  window_pieces,
  type Frame,
  type Header,
} from './relay_frames'

export type VisitorAction =
  | { kind: 'line'; bytes: Uint8Array } // a frame for the computer
  | { kind: 'pull'; id: number } // the computer has room for one more piece of the body
  | { kind: 'head'; id: number; status: number; headers: Header[] }
  | { kind: 'piece'; id: number; bytes: Uint8Array }
  | { kind: 'end'; id: number }
  | { kind: 'fail'; id: number }
  | { kind: 'accept'; id: number; protocol: string | null }
  | { kind: 'live'; id: number; data: string | Uint8Array }
  | { kind: 'shut'; id: number; code: number; reason: string }
  | { kind: 'leave'; reason: string }

type Http = {
  kind: 'http'
  answering: boolean
  uploading: boolean
  send_credit: number // pieces this side may still send the computer
  recv_room: number // pieces the computer may still send here
}

type Live = {
  kind: 'live'
  open: boolean
  parts: Uint8Array[]
  part_bytes: number
  binary: boolean
}

export type Opened = { readonly id: number; readonly actions: VisitorAction[] }

const methods = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']

export class VisitorCore {
  private readonly streams = new Map<number, Http | Live>()
  private next_id = 1

  get streams_open(): number {
    return this.streams.size
  }

  // Whether the line holds all the streams it may: one more waits for one to end.
  get full(): boolean {
    assert(this.streams.size <= streams_max, 'the streams are few')
    return this.streams.size >= streams_max
  }

  // A request of the page's. Null when the line is full, or the request could not cross it:
  // the page then makes it some other way, or fails it.
  request(method: string, path: string, headers: Header[], body: boolean): Opened | null {
    assert(typeof body === 'boolean', 'a request says whether it sends a body')
    if (!methods.includes(method) || !request_head_fits(method, path, headers)) return null
    if (this.streams.size >= streams_max) return null

    const id = this.id_take()
    this.streams.set(id, {
      kind: 'http',
      answering: false,
      uploading: body,
      send_credit: window_pieces,
      recv_room: window_pieces,
    })
    assert(this.streams.size <= streams_max, 'the streams are few')
    const actions = [line({ type: frame.request, id, method, path, headers })]
    actions.push(body ? { kind: 'pull', id } : line({ type: frame.end, id }))
    return { id, actions }
  }

  // A live connection of the page's, open once the computer accepts it.
  live(path: string, headers: Header[]): Opened | null {
    assert(typeof path === 'string', 'a live connection has a path')
    if (!request_head_fits('GET', path, headers)) return null
    if (this.streams.size >= streams_max) return null

    const id = this.id_take()
    this.streams.set(id, { kind: 'live', open: false, parts: [], part_bytes: 0, binary: false })
    assert(this.streams.size <= streams_max, 'the streams are few')
    return { id, actions: [line({ type: frame.ws_open, id, path, headers })] }
  }

  private id_take(): number {
    let id = this.next_id
    // An id still in use is passed over: after four thousand million streams they come round.
    while (this.streams.has(id)) id = id === 0xffff_ffff ? 1 : id + 1
    this.next_id = id === 0xffff_ffff ? 1 : id + 1
    assert(id >= 1 && id <= 0xffff_ffff, 'a stream id fits four bytes and is never the line own')
    assert(!this.streams.has(id), 'a new stream has a new id')
    return id
  }

  // A piece of a request's body, read after a pull.
  piece(id: number, bytes: Uint8Array): VisitorAction[] {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'http' || !stream.uploading) return []
    assert(bytes.length > 0 && bytes.length <= piece_bytes_max, 'the caller cuts pieces')
    assert(stream.send_credit > 0, 'a piece is read only when the computer has room for it')
    stream.send_credit -= 1
    const actions: VisitorAction[] = [line({ type: frame.body, id, bytes })]
    if (stream.send_credit > 0) actions.push({ kind: 'pull', id })
    return actions
  }

  // The request's body is all sent.
  done(id: number): VisitorAction[] {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'http' || !stream.uploading) return []
    stream.uploading = false
    assert(this.streams.get(id) === stream, 'a body ends on its own stream')
    return [line({ type: frame.end, id })]
  }

  // The page gave a request up before its answer ended, or closed its live connection.
  gone(id: number, code = 1001, reason = ''): VisitorAction[] {
    const stream = this.streams.get(id)
    assert(Number.isInteger(code), 'a close code is a whole number')
    if (stream === undefined) return []
    this.streams.delete(id)
    assert(!this.streams.has(id), 'a stream given up is gone')
    if (stream.kind === 'live' && stream.open) {
      const sent = close_code_ok(code) ? code : 1001
      return [line({ type: frame.ws_close, id, code: sent, reason: reason_cut(reason) })]
    }
    return [line({ type: frame.abort, id })]
  }

  // The page has taken a piece of the answer: the computer may send one more.
  took(id: number): VisitorAction[] {
    const stream = this.streams.get(id)
    if (stream?.kind !== 'http') return []
    assert(stream.recv_room < window_pieces, 'only a piece sent is taken')
    stream.recv_room += 1
    assert(stream.recv_room <= window_pieces, 'room never grows past its window')
    return [line({ type: frame.credit, id, pieces: 1 })]
  }

  // A live message from the page, cut into pieces. One too large closes its connection.
  say(id: number, data: string | Uint8Array): VisitorAction[] {
    const stream = this.streams.get(id)
    assert(typeof data === 'string' || data instanceof Uint8Array, 'a message is text or bytes')
    if (stream?.kind !== 'live' || !stream.open) return []
    const binary = typeof data !== 'string'
    const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
    if (bytes.length > live_message_bytes_max) {
      const reason = 'A message too large.'
      return [...this.gone(id, 1009, reason), { kind: 'shut', id, code: 1009, reason }]
    }
    const step = piece_bytes_max - 1
    const actions: VisitorAction[] = []
    for (let at = 0; at === 0 || at < bytes.length; at += step) {
      const more = at + step < bytes.length
      const piece = bytes.subarray(at, at + step)
      actions.push(line({ type: frame.ws_data, id, binary, more, bytes: piece }))
    }
    assert(actions.length >= 1, 'even an empty message is one piece')
    return actions
  }

  // The line ended, however it did: everything it carried ends here too.
  line_closed(): VisitorAction[] {
    const actions: VisitorAction[] = []
    for (const [id, stream] of this.streams) {
      actions.push(stream.kind === 'http' ? { kind: 'fail', id } : shut_lost(id))
    }
    this.streams.clear()
    assert(this.streams.size === 0, 'nothing is carried without the line')
    assert(actions.length <= streams_max, 'the streams ended were few')
    return actions
  }

  // A frame from the computer.
  from_line(data: unknown): VisitorAction[] {
    const f = frame_decode(data)
    if ('refused' in f) return this.leave(f.refused)
    assert(Number.isInteger(f.id) && f.id >= 0, 'a frame read has a whole stream id')

    // Only this side opens streams, and only the computer says who may come in.
    const computers = [frame.response, frame.ws_accept, frame.body, frame.end, frame.abort]
    const known = [...computers, frame.ws_data, frame.ws_close, frame.credit] as number[]
    if (!known.includes(f.type)) return this.leave('a frame not for a page')

    const stream = this.streams.get(f.id)
    // A stream this side has finished: what the computer sent before it heard is let fall.
    if (stream === undefined) return []

    return stream.kind === 'http' ? this.http_frame(f, stream) : this.live_frame(f, stream)
  }

  private http_frame(f: Frame, stream: Http): VisitorAction[] {
    const id = f.id
    assert(stream.recv_room >= 0 && stream.recv_room <= window_pieces, 'room fits its window')
    assert(stream.send_credit >= 0 && stream.send_credit <= window_pieces, 'credit fits too')
    switch (f.type) {
      case frame.response:
        if (stream.answering) return this.leave('a second answer')
        stream.answering = true
        return [{ kind: 'head', id, status: f.status, headers: f.headers }]
      case frame.body:
        if (!stream.answering || stream.recv_room < 1) return this.leave('a piece without room')
        stream.recv_room -= 1
        return [{ kind: 'piece', id, bytes: f.bytes }]
      case frame.end:
        if (!stream.answering) return this.leave('an end without an answer')
        this.streams.delete(id)
        return [{ kind: 'end', id }]
      case frame.abort:
        this.streams.delete(id)
        return [{ kind: 'fail', id }]
      case frame.credit: {
        if (stream.send_credit + f.pieces > window_pieces) return this.leave('too much room')
        const was = stream.send_credit
        stream.send_credit += f.pieces
        return was === 0 && stream.uploading ? [{ kind: 'pull', id }] : []
      }
    }
    return this.leave('a frame not for a request')
  }

  private live_frame(f: Frame, stream: Live): VisitorAction[] {
    const id = f.id
    assert(stream.part_bytes <= live_message_bytes_max, 'a message in parts is bounded')
    assert(stream.parts.length > 0 || stream.part_bytes === 0, 'no bytes are held without parts')
    switch (f.type) {
      case frame.ws_accept:
        if (stream.open) return this.leave('a second accept')
        stream.open = true
        return [{ kind: 'accept', id, protocol: f.protocol }]
      case frame.ws_data: {
        if (!stream.open) return this.leave('live data before accept')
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
          const text = () => new TextDecoder('utf-8', { fatal: true }).decode(whole)
          return [{ kind: 'live', id, data: f.binary ? whole : text() }]
        } catch {
          return this.leave('live text is not UTF-8')
        }
      }
      case frame.ws_close:
        this.streams.delete(id)
        return [{ kind: 'shut', id, code: f.code, reason: f.reason }]
      case frame.abort:
        this.streams.delete(id)
        return [{ kind: 'shut', id, code: 1011, reason: 'The computer closed it.' }]
    }
    return this.leave('a frame not for a live connection')
  }

  private leave(reason: string): VisitorAction[] {
    assert(reason.length > 0, 'leaving says why')
    const actions = this.line_closed()
    assert(this.streams.size === 0, 'a line left carries nothing')
    return [...actions, { kind: 'leave', reason }]
  }
}

const line = (f: Frame): VisitorAction => ({ kind: 'line', bytes: frame_encode(f) })

// A live connection whose line was lost: the code a browser gives one that ended unsaid.
const shut_lost = (id: number): VisitorAction => ({ kind: 'shut', id, code: 1006, reason: '' })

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
