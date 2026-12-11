// The routes of a board's pictures. A page on the board or the board's agent hands over a PNG
// and is told its name; a page fetches one by name, whole or as a narrower copy. The name is
// the hash of the bytes, so a fetched picture or copy never changes and may be kept by the
// browser.

import { assert } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import {
  picture_asset_id,
  picture_base64_max,
  picture_bytes_max,
  picture_copy_param,
  picture_copy_proper,
  picture_hash_pattern,
  pictures_page_max,
} from '../shared/board_picture'
import { page_id_pattern } from '../shared/take'
import type { Board } from './board'
import { png_size } from '../shared/png'
import { PictureCopies } from './picture_copies'
import type { BoardRegistry } from './board_registry'
import { body_read, json_error, lookup_error } from './http_body'
import { json_no_store } from './http_sessions'

const body_bytes_max = picture_base64_max + 1024
const megabytes = picture_bytes_max / (1024 * 1024)
const unreadable = () => {
  const message = 'Send {"png": "<base64>"}, with "page": "<page:id>" when it goes on one.'
  return json_error(400, 'invalid_picture', message)
}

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

  const keys = typeof value === 'object' && value !== null ? Object.keys(value).join() : ''

  if (value === null || (keys !== 'png' && keys !== 'png,page')) return unreadable()

  const { png } = value
  const page = value.page ?? null

  if (page !== null && (typeof page !== 'string' || !page_id_pattern.test(page))) {
    return unreadable()
  }

  if (typeof png !== 'string' || png.length === 0 || png.length > picture_base64_max) {
    return unreadable()
  }

  const bytes = Buffer.from(png, 'base64')

  if (bytes.toString('base64') !== png) return unreadable()

  if (!current()) return json_error(403, 'not_authorized', 'The host assignment changed.')

  // Looked up after the body has arrived: the board may have been set aside meanwhile.
  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  const kept = await lookup.board.picture_put(bytes, page)

  if (kept === 'not_png') {
    const limits = `up to ${megabytes} MiB and 8192 pixels a side`
    return json_error(415, 'not_png', `A picture is a whole PNG file, ${limits}.`)
  }

  if (kept === 'page_full') {
    const message = `This page shows ${pictures_page_max} pictures. Put it on another page.`
    return json_error(409, 'page_pictures_full', message)
  }

  if (kept === 'full') {
    const message = 'This board holds as many pictures as it can. Delete one from the canvas.'
    return json_error(409, 'pictures_full', message)
  }

  assert(kept.bytes === bytes.byteLength, 'the picture kept is the one sent')
  assert(picture_hash_pattern.test(kept.hash), 'a kept picture is named by its hash')
  return json_no_store({ session, ...kept, asset_id: picture_asset_id(kept.hash) })
}

// One maker of copies for every board: a copy is named by its picture's bytes, and a page is
// given one only from a board that keeps that picture.
const copies = new PictureCopies()

export function picture_get_route(board: Board, url: URL): Response | Promise<Response> {
  const hash = url.searchParams.get('hash') ?? ''
  const width_asked = url.searchParams.get(picture_copy_param)
  assert(board_id_pattern.test(board.session), 'a picture is served by one board')

  // The board is named outright: a picture is never served from whichever board is home.
  if (url.searchParams.get('session') !== board.session || !picture_hash_pattern.test(hash)) {
    return json_error(400, 'invalid_request', 'Name the board and the picture.')
  }

  const picture = board.picture_info(hash)

  if (picture === null) {
    return json_error(404, 'unknown_picture', 'This board keeps no such picture.')
  }

  if (width_asked === null) {
    const bytes = board.picture_read(hash)
    assert(bytes !== null, 'a picture the board knows is on its disk')
    assert(bytes.byteLength <= picture_bytes_max, 'a kept picture is bounded')
    return png_response(bytes)
  }

  const width = /^[0-9]{1,5}$/.test(width_asked) ? Number(width_asked) : 0

  if (!picture_copy_proper(picture.width, width)) {
    const message = 'Ask for a copy 64, 128, 256 or more pixels wide, narrower than the picture.'
    return json_error(400, 'invalid_width', message)
  }

  return picture_copy_response(board, hash, width)
}

async function picture_copy_response(board: Board, hash: string, width: number) {
  assert(picture_hash_pattern.test(hash), 'a copy is of a named picture')
  let copy

  try {
    copy = await copies.copy(hash, width, () => board.picture_read(hash))
  } catch {
    return json_error(503, 'copy_failed', 'The picture could not be copied. Try again.')
  }

  if (copy === 'busy') {
    return json_error(503, 'busy', 'The board is copying many pictures. Try again shortly.')
  }

  if (copy === 'unreadable') {
    return json_error(422, 'unreadable_picture', 'This picture cannot be read to be copied.')
  }

  assert(png_size(copy)?.width_px === width, 'a copy is as wide as was asked')
  return png_response(copy)
}

function png_response(bytes: Uint8Array): Response {
  assert(bytes.byteLength > 0, 'a picture has bytes')
  assert(bytes.byteLength <= picture_bytes_max, 'a picture served is bounded')
  return new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: {
      'content-type': 'image/png',
      'content-length': String(bytes.byteLength),
      'cache-control': 'private, max-age=31536000, immutable',
      'x-content-type-options': 'nosniff',
    },
  })
}
