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

  const route = `${whiteboard_path}voice?${board_query(binding.session)}&event=${id}`
  const reply = await fetch(`http://127.0.0.1:${port}${route}`, {
    headers: binding_headers(binding),
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  })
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
    return refuse('No active recording for this binding and event.')
  }

  const bytes = Buffer.from(await reply.arrayBuffer())
  const sha256 = createHash('sha256').update(bytes).digest('hex')

  if (bytes.length !== length || sha256 !== reply.headers.get('x-voice-sha256')) {
    return refuse('Incomplete recording. Fetch the same event again.')
  }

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
