import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { board_query } from '../shared/board_session'
import { crop_bytes_max, pictures_count_max } from '../shared/chat_crop'
import { whiteboard_path, type Binding } from '../shared/whiteboard'
import type { Options } from './commands'
import { failure, success } from './output'
import { board_port } from './session_commands'
import { binding_headers } from './whiteboard_scope'

export async function download_crop(binding: Binding, options: Options) {
  const id = options.event
  const refuse = (message: string) =>
    failure('crop_unavailable', message, {
      action: 'fix_usage',
      command: 'tldraw-sync whiteboard-crop --help',
    })

  if (!id || !/^[a-f0-9-]{36}$/.test(id) || !options.out) {
    return refuse('Supply the delivered event id and a new output file.')
  }

  // A message's pictures are counted from one. Without --picture the first is saved.
  const picture = options.picture ?? '1'

  if (!/^[1-9]\d?$/.test(picture) || Number(picture) > pictures_count_max) {
    return refuse(`Use --picture 1 to ${pictures_count_max}: which of the event's pictures.`)
  }

  const port = await board_port()

  if (typeof port !== 'number') return port

  const query = `${board_query(binding.session)}&event=${id}&picture=${picture}`
  const route = `${whiteboard_path}crop?${query}`
  let reply: Response

  try {
    reply = await fetch(`http://127.0.0.1:${port}${route}`, {
      headers: binding_headers(binding),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    })
  } catch {
    return refuse('The board did not answer. Fetch the same event again.')
  }

  const length = Number(reply.headers.get('content-length'))

  if (
    !reply.ok ||
    reply.headers.get('content-type') !== 'image/png' ||
    reply.headers.has('content-encoding') ||
    !Number.isInteger(length) ||
    length <= 0 ||
    length > crop_bytes_max
  ) {
    await reply.body?.cancel()
    return refuse('No active crop for this binding and event. Never substitute the board image.')
  }

  const bytes = Buffer.from(await reply.arrayBuffer())
  const sha256 = createHash('sha256').update(bytes).digest('hex')

  if (bytes.length !== length || sha256 !== reply.headers.get('x-crop-sha256')) {
    return refuse('Incomplete crop. Fetch the same event again.')
  }

  const file = path.resolve(options.out)
  fs.writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' })
  return success('crop_saved', `Saved the cropped image to ${file}.`, file, {
    session: binding.session,
    event: id,
    picture: Number(picture),
    path: file,
    bytes: length,
    sha256,
  })
}
