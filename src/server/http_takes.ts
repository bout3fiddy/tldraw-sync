// Talk while sketching over HTTP. A page with the board's link sends a take's pieces, stops
// it, and reads it as its words come, as a screen watching the board reads the take being
// recorded; none of that is host control. The agent's listener,
// with its binding, is handed sound to hear and says what it heard, and an agent reads a take
// a person sent it. The board keeps the sound and the words and makes neither.

import { assert } from '../shared/assert'
import { chat_wait_ms } from '../shared/constants'
import { record_plain } from '../shared/ink_points'
import { piece_base64_max, takes_held_max, takes_named, type TakeView } from '../shared/take'
import type { Board } from './board'
import type { TakeRead } from './board_takes'
import { body_discard, body_read, json_error } from './http_body'
import { json_no_store } from './http_sessions'

export const take_page_actions = ['take/piece', 'take/stop', 'take/view', 'take/now'] as const
export const take_host_actions = ['take/hear', 'take/heard', 'take/read'] as const

// A piece: its sound as base64, sixty-four shape ids, and the fields around them.
const piece_body_bytes_max = piece_base64_max + 16 * 1024
const small_body_bytes_max = 4096

const refusals = {
  invalid: [400, 'invalid_take', 'Check the take fields.'],
  gone: [404, 'take_gone', 'The board no longer keeps this take.'],
  stopped: [409, 'take_stopped', 'This take has ended.'],
  order: [409, 'take_order', 'This piece does not follow the last one kept.'],
  full: [409, 'take_full', 'This take holds as much as a take may.'],
} as const

function refused(outcome: keyof typeof refusals): Response {
  const [status, code, message] = refusals[outcome]
  assert(status >= 400 && status < 500, 'a refused piece is the sender’s to mend')
  assert(code.startsWith('take_') || code === 'invalid_take', 'a refusal is named for takes')
  return json_error(status, code, message)
}

const settled = (outcome: 'kept' | keyof typeof refusals) =>
  outcome === 'kept' ? json_no_store({ kept: true }) : refused(outcome)

// Held until the take changes, or until a held question ends; then answered as it stands.
function changed(board: Board, request: Request): Promise<void> {
  assert(chat_wait_ms > 0, 'a held question ends')
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer)
      stop?.()
      request.signal.removeEventListener('abort', done)
      resolve()
    }
    const stop = board.takes.watch(done)
    const timer = setTimeout(done, stop === null ? 0 : chat_wait_ms)
    request.signal.addEventListener('abort', done, { once: true })
    assert(typeof done === 'function', 'whichever comes first ends the wait')
  })
}

async function view_route(board: Board, url: URL, request: Request): Promise<Response> {
  const id = url.searchParams.get('take') ?? ''
  const rev = url.searchParams.get('rev')
  let view: TakeView | null = board.takes.view(id)
  assert(rev === null || typeof rev === 'string', 'a reader may say what it last saw')

  if (view !== null && url.searchParams.get('wait') === '1' && rev === String(view.rev)) {
    await changed(board, request)
    view = board.takes.view(id)
  }

  assert(view === null || view.id === id, 'the take read is the take asked for')
  return view === null ? refused('gone') : json_no_store(view)
}

// The take being recorded on the board, for a screen that watches it: held until anything of
// the board's takes changes, or until a held question ends.
async function now_route(board: Board, url: URL, request: Request): Promise<Response> {
  let now = board.takes.now()
  const rev = url.searchParams.get('rev')

  if (url.searchParams.get('wait') === '1' && rev === String(now.rev)) {
    await changed(board, request)
    now = board.takes.now()
  }

  assert(now.take === null || !now.take.stopped, 'a take being recorded has not stopped')
  return json_no_store(now)
}

// What a page may do with its board's takes.
export async function take_page_route(
  action: string,
  board: Board,
  url: URL,
  request: Request,
): Promise<Response> {
  assert(take_page_actions.some((known) => known === action), 'only a take route is routed here')

  if (action === 'take/view' || action === 'take/now') {
    if (request.method !== 'GET') return json_error(405, 'take_method', 'Read a take with GET.')

    return action === 'take/now' ? now_route(board, url, request) : view_route(board, url, request)
  }

  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'take_method', 'Send a take with POST.')
  }

  const piece = action === 'take/piece'
  const body = await body_read(request, piece ? piece_body_bytes_max : small_body_bytes_max)

  if (!body.ok) return body.response

  if (piece) return settled(board.takes.piece(body.value))

  const { take, length_ms, discard, ...rest } = (body.value ?? {}) as Record<string, unknown>
  assert(action === 'take/stop', 'the other writing route stops a take')

  if (typeof take !== 'string' || Object.keys(rest).length > 0) return refused('invalid')

  if (discard === true && length_ms === undefined) return settled(board.takes.drop(take))

  if (discard !== undefined) return refused('invalid')

  return settled(board.takes.stop(take, length_ms as number))
}

// Sound for the listener to hear, held until there is some. No content means nothing yet.
async function hear_route(board: Board, url: URL, request: Request): Promise<Response> {
  let next = board.takes.hear_next()

  if (next === null && url.searchParams.get('wait') === '1') {
    await changed(board, request)
    next = board.takes.hear_next()
  }

  if (next === null) return new Response(null, { status: 204 })

  assert(next.bytes.length > 0, 'there is sound to hear')
  assert(next.pieces >= 1, 'the sound is counted in pieces')
  return new Response(next.bytes, {
    headers: {
      'content-type': next.type,
      'cache-control': 'no-store',
      'content-length': String(next.bytes.length),
      'x-take': next.take,
      'x-take-phrase': String(next.phrase),
      'x-take-pieces': String(next.pieces),
      'x-take-whole': next.whole ? '1' : '0',
      'x-content-type-options': 'nosniff',
    },
  })
}

// What an agent's listener and the agent itself may do with the takes of their board.
export async function take_host_route(
  action: string,
  board: Board,
  url: URL,
  request: Request,
): Promise<Response> {
  assert(take_host_actions.some((known) => known === action), 'only a take route is routed here')

  if (action === 'take/hear' && request.method === 'GET') return hear_route(board, url, request)

  if (action === 'take/read' && request.method === 'GET') {
    const read = take_read(board, url.searchParams.get('take') ?? '')
    return read === null ? refused('gone') : json_no_store(read)
  }

  if (action !== 'take/heard' || request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'take_method', 'No such take operation.')
  }

  const body = await body_read(request, 16 * 1024)

  if (!body.ok) return body.response

  const fields = (body.value ?? {}) as Record<string, unknown>
  const { take, phrase, pieces, words, whole, ...rest } = fields

  if (typeof take !== 'string' || typeof words !== 'string' || Object.keys(rest).length > 0) {
    return refused('invalid')
  }

  if (whole !== undefined && typeof whole !== 'boolean') return refused('invalid')

  // A listener started before it said whether it heard the whole is taken at its count.
  const of_whole = whole ?? true
  const outcome = board.takes.heard(take, phrase as number, pieces as number, words, of_whole)

  if (outcome === 'kept') board.takes_words_keep()

  return settled(outcome)
}

// A take as an agent reads it, with the shapes its phrases name as they are on the board
// now: the person sent these, and nothing else of the board goes with them.
function take_read(board: Board, id: string) {
  const read = board.takes.read(id)

  if (read === null) return null

  const named = new Set(read.phrases.flatMap((phrase) => phrase.ids))
  const shapes = board.shapes().filter((shape) => named.has(shape.id)).map(record_plain)
  assert(shapes.length <= named.size, 'only named shapes go with a take')
  assert(read.id === id, 'the take read is the take asked for')
  return { ...read, shapes }
}

// The takes a request's words name, for the host it is handed to, in the order named: none
// for any other words, and without any the board no longer keeps.
export function takes_of(board: Board, text: string | undefined): TakeRead[] {
  const ids = takes_named(text)
  const read = ids.flatMap((id) => board.takes.read(id) ?? [])
  assert(read.length <= ids.length, 'only the takes named are handed over')
  assert(read.every((take) => ids.includes(take.id)), 'a take handed over is one named')
  return read
}

// A request that sends takes carries their phrases: what was said, and the shapes drawn with
// it. `take` is the first, as it has always been; `takes` is all of them, in order, and is
// there only when the request names more than one.
export function takes_handed(board: Board, text: string | undefined) {
  const takes = takes_of(board, text)
  const named = takes_named(text).length
  assert(takes.length <= named, 'a request hands over no more takes than it names')
  assert(named <= takes_held_max, 'a request names a bounded few takes')

  if (takes.length === 0) return {}

  return named > 1 ? { take: takes[0], takes } : { take: takes[0] }
}
