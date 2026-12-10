// The words the handshake server and a Mac say to each other over the one connection the Mac keeps
// open to it. Each frame is one binary WebSocket message: a type, the stream it belongs to, and
// what it carries. A stream is one visitor's request, or one visitor's live connection, opened by
// the handshake server. Everything read here is untrusted until it parses: a frame that does not is
// refused whole, and the side that sent it is cut off.

import { assert } from './assert'
import { generation_valid } from './generation'

export const frame = {
  request: 1, // handshake server → Mac: method, path and headers of a visitor's request
  body: 2, // both ways: a piece of a body
  end: 3, // both ways: the body is complete
  abort: 4, // both ways: the stream is over, unfinished
  ws_open: 5, // handshake server → Mac: a visitor opens a live connection
  ws_data: 6, // both ways: a piece of one live message
  ws_close: 7, // both ways: a live connection closes
  credit: 8, // both ways: room for this many more body pieces
  response: 9, // Mac → handshake server: status and headers of the answer
  ws_accept: 10, // Mac → handshake server: the live connection is open
  keys: 11, // Mac → handshake server: which devices and pairing codes may come in
  // Mac → handshake server: which build of the app this Mac runs, which the handshake server
  // serves for it
  app: 12,
} as const

export type FrameType = (typeof frame)[keyof typeof frame]

// Bounds, the same on both sides. A body piece fits one WebSocket message with room to spare.
export const piece_bytes_max = 64 * 1024
export const head_bytes_max = 16 * 1024
export const headers_count_max = 64
export const path_chars_max = 8 * 1024
export const streams_max = 64
export const window_pieces = 8
export const live_message_bytes_max = 16 * 1024 * 1024
export const devices_listed_max = 32
export const codes_listed_max = 4
const frame_bytes_max = 5 + Math.max(piece_bytes_max, head_bytes_max)
const stream_id_max = 0xffff_ffff

export type Header = readonly [string, string]

export type Frame =
  | { type: typeof frame.request; id: number; method: string; path: string; headers: Header[] }
  | { type: typeof frame.body; id: number; bytes: Uint8Array }
  | { type: typeof frame.end; id: number }
  | { type: typeof frame.abort; id: number }
  | { type: typeof frame.ws_open; id: number; path: string; headers: Header[] }
  | { type: typeof frame.ws_data; id: number; binary: boolean; more: boolean; bytes: Uint8Array }
  | { type: typeof frame.ws_close; id: number; code: number; reason: string }
  | { type: typeof frame.credit; id: number; pieces: number }
  | { type: typeof frame.response; id: number; status: number; headers: Header[] }
  | { type: typeof frame.ws_accept; id: number; protocol: string | null }
  | { type: typeof frame.keys; id: 0; devices: string[]; codes: [string, number][] }
  // `direct`: this Mac meets its devices itself, so the handshake server carries nothing of its
  // board.
  | { type: typeof frame.app; id: 0; app: string; generation: string | null; direct?: boolean }

const methods = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const
const digest_pattern = /^[0-9a-f]{64}$/

// The frames that belong to no stream: what the Mac says of itself.
const unstreamed = (type: number) => type === frame.keys || type === frame.app
const header_name_pattern = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,256}$/

export function frame_encode(f: Frame): Uint8Array {
  assert(Number.isInteger(f.id) && f.id >= 0 && f.id <= stream_id_max, 'a stream id fits')
  assert(unstreamed(f.type) === (f.id === 0), 'only what the Mac says of itself has no stream')
  const payload = payload_encode(f)
  assert(payload.length <= frame_bytes_max - 5, 'a frame is within its bound')
  const bytes = new Uint8Array(5 + payload.length)
  bytes[0] = f.type
  new DataView(bytes.buffer).setUint32(1, f.id)
  bytes.set(payload, 5)
  return bytes
}

function payload_encode(f: Frame): Uint8Array {
  switch (f.type) {
    case frame.request:
      return json_bytes({ m: f.method, p: f.path, h: f.headers })
    case frame.ws_open:
      return json_bytes({ p: f.path, h: f.headers })
    case frame.response:
      return json_bytes({ s: f.status, h: f.headers })
    case frame.ws_accept:
      return json_bytes({ p: f.protocol })
    case frame.ws_close:
      return json_bytes({ c: f.code, r: f.reason })
    case frame.keys:
      return json_bytes({ d: f.devices, c: f.codes })
    case frame.app:
      assert(digest_pattern.test(f.app), 'an app is named by its digest')
      assert(f.generation === null || generation_valid(f.generation), 'a plain generation')
      return json_bytes({ a: f.app, g: f.generation, ...(f.direct ? { l: true } : {}) })
    case frame.credit: {
      assert(Number.isInteger(f.pieces) && f.pieces > 0, 'credit is for some pieces')
      const bytes = new Uint8Array(4)
      new DataView(bytes.buffer).setUint32(0, f.pieces)
      return bytes
    }
    case frame.body:
      assert(f.bytes.length > 0 && f.bytes.length <= piece_bytes_max, 'a piece is bounded')
      return f.bytes
    case frame.ws_data: {
      assert(f.bytes.length <= piece_bytes_max, 'a live piece is bounded')
      const bytes = new Uint8Array(1 + f.bytes.length)
      bytes[0] = (f.binary ? 1 : 0) | (f.more ? 2 : 0)
      bytes.set(f.bytes, 1)
      return bytes
    }
    case frame.end:
    case frame.abort:
      return new Uint8Array(0)
  }
}

function json_bytes(value: unknown): Uint8Array {
  assert(value !== null && typeof value === 'object', 'a head is an object')
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  assert(bytes.length <= head_bytes_max, 'a head is within its bound')
  return bytes
}

// Whether a visitor's request can cross as one frame the Mac takes: the handshake server asks
// before it lets one in, by the very rules the Mac reads it with, so no visitor can make the Mac
// leave.
export function request_head_fits(method: string, path: string, headers: Header[]): boolean {
  assert(methods.some((m) => m === method), 'the handshake server lets in only methods it knows')
  if (path_read(path) === null || headers_read(headers) === null) return false
  const bytes = new TextEncoder().encode(JSON.stringify({ m: method, p: path, h: headers }))
  assert(bytes.length > 0, 'a head is never empty')
  return bytes.length <= head_bytes_max
}

// A frame from the other side, or why it is refused. Nothing in a refused frame is used.
export function frame_decode(data: unknown): Frame | { refused: string } {
  if (!(data instanceof Uint8Array) && !(data instanceof ArrayBuffer)) {
    return { refused: 'a frame is binary' }
  }

  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)

  if (bytes.length < 5 || bytes.length > frame_bytes_max) return { refused: 'a frame size' }

  const type = bytes[0]!
  const id = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1)
  const payload = bytes.subarray(5)
  assert(payload.length === bytes.length - 5, 'the payload is all after the head')
  assert(id >= 0 && id <= stream_id_max, 'a stream id fits four bytes')

  if (unstreamed(type) !== (id === 0)) return { refused: 'a stream id' }

  switch (type) {
    case frame.body:
      if (payload.length < 1 || payload.length > piece_bytes_max) return { refused: 'a piece' }
      return { type, id, bytes: payload.slice() }
    case frame.end:
    case frame.abort:
      return payload.length === 0 ? { type, id } : { refused: 'an end carries nothing' }
    case frame.credit: {
      if (payload.length !== 4) return { refused: 'a credit' }
      const pieces = new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0)
      if (pieces < 1 || pieces > window_pieces) return { refused: 'a credit' }
      return { type, id, pieces }
    }
    case frame.ws_data: {
      if (payload.length < 1 || payload[0]! > 3) return { refused: 'a live piece' }
      const binary = (payload[0]! & 1) === 1
      const more = (payload[0]! & 2) === 2
      return { type, id, binary, more, bytes: payload.slice(1) }
    }
  }

  return head_decode(type, id, payload)
}

// A frame whose payload is a head: JSON, every field checked.
function head_decode(type: number, id: number, payload: Uint8Array): Frame | { refused: string } {
  assert(payload.length <= frame_bytes_max, 'a head is within a frame')
  assert(type !== frame.body && type !== frame.ws_data, 'pieces are no heads')
  const value = json_read(payload)

  if (value === null) return { refused: 'a head is not JSON' }

  switch (type) {
    case frame.request: {
      const method = value.m
      const path = path_read(value.p)
      const headers = headers_read(value.h)
      if (typeof method !== 'string' || !methods.some((m) => m === method)) {
        return { refused: 'a method' }
      }
      if (path === null || headers === null) return { refused: 'a request head' }
      return { type, id, method, path, headers }
    }
    case frame.ws_open: {
      const path = path_read(value.p)
      const headers = headers_read(value.h)
      if (path === null || headers === null) return { refused: 'a live head' }
      return { type, id, path, headers }
    }
    case frame.response: {
      const status = value.s
      const headers = headers_read(value.h)
      if (typeof status !== 'number' || !Number.isInteger(status) || status < 200 || status > 599) {
        return { refused: 'a status' }
      }
      if (headers === null) return { refused: 'response headers' }
      return { type, id, status, headers }
    }
    case frame.ws_accept: {
      const protocol = value.p
      if (protocol !== null && (typeof protocol !== 'string' || !header_value_ok(protocol))) {
        return { refused: 'a protocol' }
      }
      return { type, id, protocol: protocol as string | null }
    }
    case frame.ws_close: {
      const code = value.c
      const reason = value.r
      if (typeof code !== 'number' || !close_code_ok(code)) return { refused: 'a close code' }
      if (typeof reason !== 'string' || new TextEncoder().encode(reason).length > 123) {
        return { refused: 'a close reason' }
      }
      return { type, id, code, reason }
    }
    case frame.keys:
      return keys_read(value) ?? { refused: 'the keys' }
    case frame.app: {
      const app = value.a
      const generation = value.g
      if (typeof app !== 'string' || !digest_pattern.test(app)) return { refused: 'an app' }
      if (generation !== null && !generation_valid(generation)) return { refused: 'a generation' }
      if (value.l !== undefined && typeof value.l !== 'boolean') return { refused: 'a build' }
      return { type, id: 0, app, generation, ...(value.l === true ? { direct: true } : {}) }
    }
  }

  return { refused: 'a frame type' }
}

function json_read(payload: Uint8Array): Record<string, unknown> | null {
  assert(payload.length <= frame_bytes_max, 'a head is read only from a frame')
  assert(payload instanceof Uint8Array, 'a head is bytes')
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload))
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch {
    return null
  }
}

// A path as a browser sends it: absolute, no fragment, nothing that could leave the origin or
// split a line. The Mac's own routes refuse what is not theirs.
function path_read(value: unknown): string | null {
  if (typeof value !== 'string' || value.length < 1 || value.length > path_chars_max) return null
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('#')) return null
  if (/[\u0000- \u007f-￿\\]/.test(value)) return null
  assert(value.startsWith('/') && !value.startsWith('//'), 'a path stays on this origin')
  assert(value.length <= path_chars_max, 'a path is bounded')
  return value
}

function headers_read(value: unknown): Header[] | null {
  if (!Array.isArray(value) || value.length > headers_count_max) return null

  const headers: Header[] = []

  for (const item of value) {
    if (!Array.isArray(item) || item.length !== 2) return null
    const [name, text] = item as unknown[]
    if (typeof name !== 'string' || !header_name_pattern.test(name)) return null
    if (typeof text !== 'string' || !header_value_ok(text)) return null
    headers.push([name.toLowerCase(), text])
  }

  assert(headers.length <= headers_count_max, 'headers are few')
  assert(headers.every(([name]) => name === name.toLowerCase()), 'header names are lower case')
  return headers
}

function header_value_ok(text: string): boolean {
  assert(typeof text === 'string', 'a header value is text')
  return text.length <= 8192 && !/[\u0000-\u0008\u000a-\u001f\u007f]/.test(text)
}

// A close reason as a WebSocket carries it: at most 123 bytes of UTF-8, cut on a character.
export function reason_cut(reason: string): string {
  assert(typeof reason === 'string', 'a reason is text')
  let cut = reason.slice(0, 123)
  while (new TextEncoder().encode(cut).length > 123) cut = cut.slice(0, -1)
  assert(new TextEncoder().encode(cut).length <= 123, 'a reason fits its frame')
  return cut
}

// The close codes a page or a server may send: never those that only describe a lost line.
export function close_code_ok(code: number): boolean {
  assert(typeof code === 'number', 'a close code is a number')
  if (!Number.isInteger(code)) return false
  if (code >= 3000 && code <= 4999) return true
  return code >= 1000 && code <= 1014 && code !== 1004 && code !== 1005 && code !== 1006
}

function keys_read(value: Record<string, unknown>): Frame | null {
  const devices = value.d
  const codes = value.c
  if (!Array.isArray(devices) || devices.length > devices_listed_max) return null
  if (!Array.isArray(codes) || codes.length > codes_listed_max) return null
  if (!devices.every((d) => typeof d === 'string' && digest_pattern.test(d))) return null

  const until: [string, number][] = []

  for (const code of codes) {
    if (!Array.isArray(code) || code.length !== 2) return null
    const [digest, ms] = code as unknown[]
    if (typeof digest !== 'string' || !digest_pattern.test(digest)) return null
    if (typeof ms !== 'number' || !Number.isSafeInteger(ms) || ms < 0) return null
    until.push([digest, ms])
  }

  assert(until.length === codes.length, 'every code is read')
  assert(devices.length <= devices_listed_max, 'the devices are few')
  return { type: frame.keys, id: 0, devices: devices as string[], codes: until }
}

// What crosses the handshake server with a request or an answer. Headers about the connection
// itself, the handshake server's own, and those naming where a visitor came from stay behind: the
// Mac sees a request as a browser sent it, no more. Cookies cross only as the one the board sets.
const hop = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
  'forwarded',
  'x-real-ip',
  'true-client-ip',
  'cdn-loop',
  'sec-websocket-key',
  'sec-websocket-version',
  'sec-websocket-extensions',
  'sec-websocket-accept',
])

export const device_cookie = '__Host-tldraw-sync-device'

// The length of a body, from the Mac's connection to its own listener (relay_client.ts): Bun
// sends a body it streams in chunks, without its length. Never a visitor's: the x-relay- names
// stay behind at the handshake server and on the Mac.
export const relay_length_header = 'x-relay-length'

export function headers_crossing(headers: Iterable<readonly [string, string]>): Header[] {
  const kept: Header[] = []

  for (const [raw, value] of headers) {
    const name = raw.toLowerCase()
    if (hop.has(name) || name.startsWith('cf-') || name.startsWith('x-forwarded-')) continue
    if (name.startsWith('x-relay-')) continue
    if (!header_name_pattern.test(name) || !header_value_ok(value)) continue
    if (kept.length === headers_count_max) break
    if (name === 'cookie') {
      const ours = cookie_read(value, device_cookie)
      if (ours !== null) kept.push(['cookie', `${device_cookie}=${ours}`])
      continue
    }
    kept.push([name, value])
  }

  assert(kept.length <= headers_count_max, 'headers crossing are few')
  assert(kept.every(([name]) => !hop.has(name) && !name.startsWith('x-relay-')), 'none stay')
  return kept
}

// One cookie's value from a Cookie header, if it is there once and is a device token.
export function cookie_read(header: string | null, name: string): string | null {
  assert(/^[A-Za-z_-]+$/.test(name), 'a cookie is read by a plain name')
  if (header === null || header.length > 16 * 1024) return null

  const found = header
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${name}=`))
    .map((part) => part.slice(name.length + 1))

  if (found.length !== 1 || !/^[0-9a-f]{64}$/.test(found[0]!)) return null

  assert(found[0]!.length === 64, 'a device token is 64 hex digits')
  return found[0]!
}
