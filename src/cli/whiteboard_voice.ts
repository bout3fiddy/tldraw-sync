// Save the recording a delivered request carries. The board hands over the bytes as the
// person's browser recorded them; turning them into words is the agent's own work.

import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { board_query } from '../shared/board_session'
import { voice_bytes_max, voice_types } from '../shared/chat_voice'
import { whiteboard_path, type Binding } from '../shared/whiteboard'
import type { Options } from './commands'
import { failure, success } from './output'
import { board_port } from './session_commands'
import { binding_headers } from './whiteboard_scope'

export async function download_voice(binding: Binding, options: Options) {
  const id = options.event
  const refuse = (message: string) =>
    failure('voice_unavailable', message, {
      action: 'fix_usage',
      command: 'tldraw-sync whiteboard-voice --help',
    })

  if (!id || !/^[a-f0-9-]{36}$/.test(id) || !options.out) {
    return refuse('Supply the delivered event id and a new output file.')
  }

  const port = await board_port()

  if (typeof port !== 'number') return port

  const sound = await voice_fetch(binding, port, id, AbortSignal.timeout(5000))

  if (sound === null) return refuse('No active recording for this binding and event, or not whole.')

  const { bytes, type, sha256 } = sound
  const length = bytes.length
  const file = path.resolve(options.out)
  fs.writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' })
  return success('voice_saved', `Saved the recording to ${file}.`, file, {
    session: binding.session,
    event: id,
    path: file,
    type,
    bytes: length,
    sha256,
  })
}

// The recording of a delivered, unfinished request, whole and as its hash says, or nothing.
export async function voice_fetch(binding: Binding, port: number, id: string, signal: AbortSignal) {
  const route = `${whiteboard_path}voice?${board_query(binding.session)}&event=${id}`
  let reply: Response

  try {
    reply = await fetch(`http://127.0.0.1:${port}${route}`, {
      headers: binding_headers(binding),
      redirect: 'error',
      signal,
    })
  } catch {
    return null
  }

  const length = Number(reply.headers.get('content-length'))
  const type = reply.headers.get('content-type') ?? ''

  if (
    !reply.ok ||
    !voice_types.some((known) => known === type) ||
    reply.headers.has('content-encoding') ||
    !Number.isInteger(length) ||
    length <= 0 ||
    length > voice_bytes_max
  ) {
    await reply.body?.cancel()
    return null
  }

  const bytes = Buffer.from(await reply.arrayBuffer())
  const sha256 = createHash('sha256').update(bytes).digest('hex')

  if (bytes.length !== length || sha256 !== reply.headers.get('x-voice-sha256')) return null

  return { bytes, type, sha256 }
}
