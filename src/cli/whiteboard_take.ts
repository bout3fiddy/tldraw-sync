// Save a take a person sent: what they said while they drew, phrase by phrase, with the
// shapes drawn with each phrase as they are on the board now. The request's line already
// carries the phrases; this adds the shape records, which the person sent with them.

import fs from 'node:fs'
import path from 'node:path'
import { board_query } from '../shared/board_session'
import { take_id_pattern } from '../shared/take'
import { whiteboard_path, type Binding } from '../shared/whiteboard'
import { api_request } from './board_client'
import type { Options } from './commands'
import { failure, success } from './output'
import { board_port } from './session_commands'
import { binding_headers } from './whiteboard_scope'

export async function download_take(binding: Binding, options: Options) {
  const id = options.take
  const refuse = (message: string) =>
    failure('take_unavailable', message, {
      action: 'fix_usage',
      command: 'tldraw-sync whiteboard-take --help',
    })

  if (!id || !take_id_pattern.test(id) || !options.out) {
    return refuse('Supply the take id from the request and a new output file.')
  }

  const port = await board_port()

  if (typeof port !== 'number') return port

  const route = `${whiteboard_path}take/read?${board_query(binding.session)}&take=${id}`
  const read = await api_request(port, route, null, binding_headers(binding))

  if (read.kind !== 'answer' || read.status !== 200 || read.body.id !== id) {
    return refuse('The board no longer keeps this take for this binding.')
  }

  const file = path.resolve(options.out)
  fs.writeFileSync(file, JSON.stringify(read.body), { mode: 0o600, flag: 'wx' })
  const phrases = Array.isArray(read.body.phrases) ? read.body.phrases.length : 0
  const shapes = Array.isArray(read.body.shapes) ? read.body.shapes.length : 0
  return success('take_saved', `Saved the take to ${file}.`, file, {
    session: binding.session,
    take: id,
    path: file,
    seconds: read.body.seconds,
    phrases_count: phrases,
    shapes_count: shapes,
  })
}
