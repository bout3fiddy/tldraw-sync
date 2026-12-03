// The routes of a board's pictures. A page on the board or the board's agent hands over a PNG
// and is told its name; a page fetches one by name. The name is the hash of the bytes, so a
// fetched picture never changes and may be kept by the browser.

import { assert } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import {
  picture_asset_id,
  picture_base64_max,
  picture_bytes_max,
  picture_hash_pattern,
} from '../shared/board_picture'
import type { Board } from './board'
import type { BoardRegistry } from './board_registry'
import { body_read, json_error, lookup_error } from './http_body'
import { json_no_store } from './http_sessions'

const body_bytes_max = picture_base64_max + 1024
const megabytes = picture_bytes_max / (1024 * 1024)
const unreadable = () =>
  json_error(400, 'invalid_picture', 'Send {"png": "<base64>"}: the picture and nothing else.')

export async function picture_put_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  current: () => boolean,
): Promise<Response> {
  assert(board_id_pattern.test(session), 'a picture is kept by one board')
  assert(typeof current === 'function', 'the sender is checked again after the body')
  const body = await body_read(request, body_bytes_max)

  if (!body.ok) return body.response

  const value = body.value as Record<string, unknown> | null

  if (typeof value !== 'object' || value === null || Object.keys(value).join() !== 'png') {
    return unreadable()
  }

  const { png } = value

  if (typeof png !== 'string' || png.length === 0 || png.length > picture_base64_max) {
    return unreadable()
  }

  const bytes = Buffer.from(png, 'base64')

  if (bytes.toString('base64') !== png) return unreadable()

  if (!current()) return json_error(403, 'not_authorized', 'The host assignment changed.')

  // Looked up after the body has arrived: the board may have been set aside meanwhile.
  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  const kept = await lookup.board.picture_put(bytes)

  if (kept === 'not_png') {
    const limits = `up to ${megabytes} MiB and 8192 pixels a side`
    return json_error(415, 'not_png', `A picture is a whole PNG file, ${limits}.`)
  }

  if (kept === 'full') {
    const message = 'This board holds as many pictures as it can. Delete one from the canvas.'
    return json_error(409, 'pictures_full', message)
  }

  assert(kept.bytes === bytes.byteLength, 'the picture kept is the one sent')
  assert(picture_hash_pattern.test(kept.hash), 'a kept picture is named by its hash')
  return json_no_store({ session, ...kept, asset_id: picture_asset_id(kept.hash) })
}

export function picture_get_route(board: Board, url: URL): Response {
  const hash = url.searchParams.get('hash') ?? ''
  assert(board_id_pattern.test(board.session), 'a picture is served by one board')

  // The board is named outright: a picture is never served from whichever board is home.
  if (url.searchParams.get('session') !== board.session || !picture_hash_pattern.test(hash)) {
    return json_error(400, 'invalid_request', 'Name the board and the picture.')
  }

  const bytes = board.picture_read(hash)

  if (bytes === null) return json_error(404, 'unknown_picture', 'This board keeps no such picture.')

  assert(bytes.byteLength > 0, 'a kept picture has bytes')
  assert(bytes.byteLength <= picture_bytes_max, 'a kept picture is bounded')
  return new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: {
      'content-type': 'image/png',
      'content-length': String(bytes.byteLength),
      'cache-control': 'private, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    },
  })
}
