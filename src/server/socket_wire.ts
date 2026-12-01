// A raw WebSocket client for tests of what the server puts on the wire, which a WebSocket object
// never shows: whether permessage-deflate was agreed, and each frame's size and compressed bit.
import net from 'node:net'
import { assert } from '../shared/assert'

export type WireFrame = { readonly compressed: boolean; readonly bytes: number }
export type Wire = { readonly agreed: boolean; readonly frames: WireFrame[] }

const frames_count_max = 8
const wait_ms = 5000

// Opens `path`, sends one text message and resolves with the first `frames_count` data frames.
export async function wire_frames(
  port: number,
  path: string,
  message: string,
  frames_count: number,
  deflate = true,
): Promise<Wire> {
  assert(frames_count >= 1 && frames_count <= frames_count_max, 'a test reads a few frames')
  assert(path.startsWith('/'), 'a request path is absolute')
  const socket = net.connect(port, '127.0.0.1')
  const done = Promise.withResolvers<Wire>()
  const timer = setTimeout(() => done.reject(new Error('The server sent too few frames.')), wait_ms)
  const frames: WireFrame[] = []
  let buffer: Buffer = Buffer.alloc(0)
  let agreed: boolean | null = null
  socket.on('error', done.reject)
  socket.on('connect', () => socket.write(upgrade_request(port, path, deflate)))
  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk])

    if (agreed === null) {
      const end = buffer.indexOf('\r\n\r\n')

      if (end < 0) return

      const head = buffer.subarray(0, end).toString('latin1')

      if (!head.startsWith('HTTP/1.1 101')) return done.reject(new Error(head.split('\r\n')[0]))

      agreed = /^sec-websocket-extensions:.*permessage-deflate/im.test(head)
      buffer = buffer.subarray(end + 4)
      socket.write(frame_masked(message))
    }

    buffer = frames_take(buffer, frames, frames_count)

    if (frames.length === frames_count) done.resolve({ agreed, frames })
  })

  try {
    return await done.promise
  } finally {
    clearTimeout(timer)
    socket.destroy()
  }
}

function upgrade_request(port: number, path: string, deflate: boolean): string {
  assert(port > 0 && port < 65536, 'a server listens on a port')
  assert(!/\s/.test(path), 'a request path has no spaces')
  return [
    `GET ${path} HTTP/1.1`,
    `Host: 127.0.0.1:${port}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
    'Sec-WebSocket-Version: 13',
    ...(deflate ? ['Sec-WebSocket-Extensions: permessage-deflate'] : []),
    '',
    '',
  ].join('\r\n')
}

// Moves whole data frames from the front of `buffer` to `frames`; returns what is left.
// Server frames are unmasked: two bytes, then an extended length for 126 and 127.
function frames_take(buffer: Buffer, frames: WireFrame[], frames_count: number): Buffer {
  assert(frames.length <= frames_count, 'no more frames are read than were asked for')

  while (buffer.length >= 2 && frames.length < frames_count) {
    const short = buffer[1]! & 0x7f
    const header = short === 126 ? 4 : short === 127 ? 10 : 2
    assert((buffer[1]! & 0x80) === 0, 'a server does not mask its frames')

    if (buffer.length < header) return buffer

    const long = short === 127 ? Number(buffer.readBigUInt64BE(2)) : buffer.readUInt16BE(2)
    const length = short < 126 ? short : long

    if (buffer.length < header + length) return buffer

    const opcode = buffer[0]! & 0x0f

    if (opcode === 1 || opcode === 2) {
      frames.push({ compressed: (buffer[0]! & 0x40) !== 0, bytes: length })
    }

    buffer = buffer.subarray(header + length)
  }

  return buffer
}

// One unfragmented text frame. A client must mask; a mask of zeros leaves the text as it is.
function frame_masked(text: string): Buffer {
  const payload = Buffer.from(text, 'utf8')
  assert(payload.length > 0 && payload.length < 65536, 'a test message is short')
  const header =
    payload.length < 126
      ? Buffer.from([0x81, 0x80 | payload.length])
      : Buffer.from([0x81, 0x80 | 126, payload.length >> 8, payload.length & 0xff])
  assert(header.length === 2 || header.length === 4, 'a short frame has a short header')
  return Buffer.concat([header, Buffer.alloc(4), payload])
}
