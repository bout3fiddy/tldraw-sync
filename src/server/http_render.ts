// The routes of a rendered picture (`shared/board_render.ts`). A host holding the board's
// binding names some shapes or an area and waits for the picture; an open stage, told of the
// request over its sync connection, sends the picture back here. The request's name is known
// only to the stages it was sent to, and only an answer to a request still waiting is taken.

import { assert } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import {
  render_answer_bytes_max,
  render_answer_read,
  render_ask_bytes_max,
  render_ask_read,
  render_id_pattern,
  render_ids_count_max,
  render_png_bytes_max,
  type RenderAnswer,
} from '../shared/board_render'
import { png_size } from '../shared/png'
import type { BoardRegistry } from './board_registry'
import type { RenderResult } from './board_renders'
import { body_discard, body_read, json_error, lookup_error } from './http_body'
import { json_no_store } from './http_sessions'

const ask_unreadable = () =>
  json_error(
    400,
    'invalid_request',
    `Send {"shapes": [up to ${render_ids_count_max} ids]} or {"area": {"x", "y", "w", "h"}}.`,
  )

// A host's request: answered with the picture, or with why there is none.
export async function render_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  current: () => boolean,
): Promise<Response> {
  assert(board_id_pattern.test(session), 'a picture is of one board')
  assert(typeof current === 'function', 'the host is checked again after the body')
  const body = await body_read(request, render_ask_bytes_max)

  if (!body.ok) return body.response

  const ask = render_ask_read(body.value)

  if (ask === null) return ask_unreadable()

  if (!current()) return json_error(403, 'not_authorized', 'The host assignment changed.')

  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  // A shape the board does not hold is told at once, with no stage asked.
  const missing = 'shapes' in ask ? lookup.board.shapes_missing(ask.shapes) : []

  if (missing.length > 0) return unknown_shapes(missing)

  return render_response(session, await lookup.board.render(ask))
}

function render_response(session: string, result: RenderResult): Response {
  assert(board_id_pattern.test(session), 'a picture is of one board')

  if (result.kind === 'stage_absent') {
    return json_error(409, 'stage_closed', 'The Mac page that renders the board is closed.')
  }

  if (result.kind !== 'answer') {
    const message = 'The Mac page did not render the picture in time.'
    return json_error(503, 'render_not_ready', message)
  }

  const answer = result.answer
  assert(result.kind === 'answer', 'past here, a stage answered')

  if (!('error' in answer)) return picture_response(session, answer)

  if (answer.error === 'unknown_shapes') return unknown_shapes(answer.missing)

  if (answer.error === 'nothing_there') {
    return json_error(404, 'area_empty', 'No shape lies in that area.')
  }

  if (answer.error === 'too_large') {
    const message = 'The shapes lie too far apart, or too far out, for one picture. Name fewer.'
    return json_error(413, 'shapes_too_far_apart', message)
  }

  return json_error(503, 'render_failed', 'The Mac page could not render the picture.')
}

function picture_response(session: string, answer: Exclude<RenderAnswer, { error: unknown }>) {
  const bytes = Buffer.from(answer.png, 'base64')
  const size = png_size(bytes)

  // Checked when it arrived: the picture is a whole PNG of bounded size.
  assert(size !== null, 'an answered picture is a PNG')
  assert(bytes.byteLength <= render_png_bytes_max, 'an answered picture is bounded')
  return json_no_store({
    session,
    document_hash: answer.document_hash,
    bounds: answer.bounds,
    scale: answer.scale,
    width: size.width_px,
    height: size.height_px,
    shapes: answer.shapes,
    shapes_count: answer.shapes_count,
    png: answer.png,
  })
}

function unknown_shapes(missing: readonly string[]): Response {
  assert(missing.length > 0, 'a missing shape is named')
  assert(missing.length <= render_ids_count_max, 'missing shapes are bounded')
  const message = `No shape on the board has the id ${missing[0]}.`
  return json_error(404, 'unknown_shapes', message, { missing })
}

// A stage's answer to a request it was sent. Any page may send one, but only a stage the
// request went to knows its name.
export async function render_answer_route(
  request: Request,
  url: URL,
  registry: BoardRegistry,
  session: string,
): Promise<Response> {
  assert(board_id_pattern.test(session), 'an answer is for one board')
  assert(url.pathname.endsWith('/render'), 'only an answer is routed here')

  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use POST to answer a render request.')
  }

  const id = url.searchParams.get('request') ?? ''
  const body = await body_read(request, render_answer_bytes_max)

  if (!body.ok) return body.response

  const answer = render_answer_read(body.value)
  const named = url.searchParams.get('session') === session && render_id_pattern.test(id)

  if (!named || answer === null || !picture_whole(answer)) {
    return json_error(400, 'invalid_answer', 'Send a rendered picture, or why there is none.')
  }

  // A board with a request waiting is open: an answer never opens one.
  const board = registry.board_open(session)

  if (board === null || !board.render_answer(id, answer)) {
    return json_error(404, 'not_waiting', 'No request is waiting for that picture.')
  }

  return json_no_store({ session, request: id })
}

// A picture is a whole PNG of bounded size, in canonical base64. An answer without one is
// whole as it is.
function picture_whole(answer: RenderAnswer): boolean {
  if ('error' in answer) return true

  const bytes = Buffer.from(answer.png, 'base64')
  const size = png_size(bytes)
  assert(answer.png.length > 0, 'a read picture has bytes')
  assert(bytes.byteLength <= answer.png.length, 'base64 is longer than what it holds')
  return (
    size !== null &&
    bytes.byteLength <= render_png_bytes_max &&
    bytes.toString('base64') === answer.png
  )
}
