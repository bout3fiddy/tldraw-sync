// A separately started, deterministic receiver. No board binding, model, tools or subprocesses.
import fs from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { board_id_pattern } from '../shared/board_session'
import { selection_delivery_valid } from '../shared/chat_selection'
import { document_hash_pattern } from '../shared/constants'
import {
  event_request_complete,
  request_id_pattern,
  request_text_valid,
} from '../shared/whiteboard'
import { receiver_path } from '../server/receiver_endpoint'
import { wake_frame_bytes_max } from '../server/local_wake'

function reply_for(bytes: Buffer) {
  const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  const { session, id, kind, text, request_id, include_sketch, selection, selected_shapes } = value

  if (
    value.version !== (value.crop || value.voice || value.video ? 2 : 1) ||
    (value.crop && value.crop.session !== session) ||
    (value.voice && value.voice.session !== session) ||
    (value.video && value.video.session !== session) ||
    kind !== 'sketch_notify' ||
    typeof id !== 'string' ||
    !/^[0-9a-f-]{36}$/.test(id) ||
    typeof session !== 'string' ||
    !board_id_pattern.test(session) ||
    typeof include_sketch !== 'boolean' ||
    (text !== undefined && !request_text_valid(text)) ||
    (request_id !== undefined &&
      (typeof request_id !== 'string' || !request_id_pattern.test(request_id))) ||
    !event_request_complete(value) ||
    !selection_delivery_valid(selection, selected_shapes, include_sketch, session) ||
    (include_sketch
      ? !document_hash_pattern.test(value.sketch_hash)
      : value.sketch_hash !== undefined)
  )
    throw Error('Invalid request.')

  const reply = value.crop
    ? 'Received a cropped image reference, not the whole sketch.'
    : selection
      ? `Received ${selection.ids.length} selected shapes.`
      : include_sketch
        ? 'Received your sketch notification.'
        : 'Received your note.'
  return JSON.stringify({ version: 1, session, id, reply }) + '\n'
}

function receive(socket: Socket) {
  const bytes = Buffer.allocUnsafe(wake_frame_bytes_max)
  let size = 0
  let answered = false
  const deadline = setTimeout(() => socket.destroy(), 30_000)
  socket.on('error', () => socket.destroy())
  socket.once('close', () => clearTimeout(deadline))
  socket.on('data', (chunk: Buffer) => {
    if (answered || size + chunk.length > bytes.length) return socket.destroy()

    size += chunk.copy(bytes, size)
    const end = chunk.indexOf(10)

    if (end === -1) return

    if (end !== chunk.length - 1) return socket.destroy()

    try {
      answered = true
      socket.end(reply_for(bytes.subarray(0, size)))
    } catch {
      socket.destroy()
    }
  })
}

const name = process.argv[2] ?? ''
const endpoint = receiver_path(name, true)

if (process.argv.length !== 3 || fs.lstatSync(endpoint, { throwIfNoEntry: false })) {
  throw Error('Expected one unused receiver name. Never replace a running receiver.')
}

process.umask(0o177)
const server = createServer(receive)
server.maxConnections = 1
server.listen(endpoint, 1, () => {
  fs.chmodSync(endpoint, 0o600)

  // Bun may leave the pathname behind on clean close. Never unlink a replacement endpoint.
  const owned = fs.lstatSync(endpoint, { bigint: true })
  server.once('close', () => {
    const current = fs.lstatSync(receiver_path(name), { bigint: true, throwIfNoEntry: false })

    if (current?.dev === owned.dev && current.ino === owned.ino) fs.unlinkSync(endpoint)
  })
  console.log('Receiver ready.')
})

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
  process.once(signal, () => server.close())
}
