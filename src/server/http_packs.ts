// The packs routes, for the person's own devices: which packs are on this computer's shelf,
// which the list names, and which of them a board's agents are told. Fetching a pack, or
// reading the list, asks GitHub and takes seconds, so those are done one at a time and never
// hold the board: git runs beside it.
//
//   GET  /api/packs?session=<board>      the packs, as this board has them
//   POST /api/packs?session=<board>      { name, on }: give the board a pack, or take it back
//   POST /api/packs/check                read the list again, with each pack's latest release
//   POST /api/packs/get                  { name }: fetch that pack's latest release
//   POST /api/packs/remove               { name }: take that pack off this computer

import path from 'node:path'
import { folder_bare, folder_find } from '../cli/board_context'
import {
  board_pack_set,
  git,
  list_check,
  list_kept,
  pack_get,
  pack_remove,
  packs_kept,
  packs_shown,
  type Git,
  type Refused,
} from '../cli/packs'
import { assert, AssertionError } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import { pack_name_pattern, packs_count_max } from '../shared/pack'
import type { BoardRegistry } from './board_registry'
import { body_discard, body_read, json_error, lookup_error } from './http_body'
import { json_no_store } from './http_sessions'

const path_packs = '/api/packs'
const path_check = '/api/packs/check'
const path_get = '/api/packs/get'
const path_remove = '/api/packs/remove'
export const packs_paths = [path_packs, path_check, path_get, path_remove]
const request_size_bytes_max = 1024

export type PacksOptions = {
  readonly registry: BoardRegistry
  // Where the boards' folders and the shelf are: none for a board under test, which serves none.
  readonly home: string | null
  readonly writer: boolean
  readonly who: string
  readonly run?: Git
  readonly on_fatal: (error: AssertionError) => void
}

// One fetch at a time: two at once would each move a pack into the same place.
let fetching: Promise<unknown> = Promise.resolve()

function in_turn<T>(work: () => Promise<T>): Promise<T> {
  assert(typeof work === 'function', 'a turn is work to do')
  const turn = fetching.then(work, work)
  fetching = turn.catch(() => {})
  return turn
}

// A broken invariant is the board's to hear of; anything else that fails is said, not dropped.
export function packs_route(request: Request, url: URL, options: PacksOptions) {
  assert(packs_paths.includes(url.pathname), 'only the packs routes come here')
  return packs_answer(request, url, options).catch((error) => {
    if (error instanceof AssertionError) options.on_fatal(error)

    return json_error(503, 'storage_failure', 'The packs could not be read or changed. Retry.')
  })
}

async function packs_answer(
  request: Request,
  url: URL,
  options: PacksOptions,
): Promise<Response> {
  assert(packs_paths.includes(url.pathname), 'only the packs routes come here')
  const { home, writer } = options
  assert(home === null || path.isAbsolute(home), 'the shelf is in a definite place')
  const posted = request.method === 'POST'
  const read = request.method === 'GET' && url.pathname === path_packs
  assert(!(posted && read), 'a request reads or changes')

  if (home === null || (!posted && !read)) {
    await body_discard(request)
    return home === null
      ? json_error(503, 'packs_unserved', 'This board serves no packs.')
      : json_error(405, 'method_not_allowed', 'Use GET to read the packs, and POST to change one.')
  }

  if (posted && !writer) {
    await body_discard(request)
    return json_error(403, 'unpaired', 'Only a paired device changes a pack.')
  }

  const session = url.searchParams.get('session')

  if (session !== null && options.registry.find(session) === null) {
    await body_discard(request)
    return lookup_error({ kind: 'not_found' })
  }

  assert(session === null || board_id_pattern.test(session), 'a listed board has an id')

  if (read) return shown(home, session)

  const body = await body_read(request, request_size_bytes_max)

  if (!body.ok) return body.response

  const plain = typeof body.value === 'object' && body.value !== null
  const { name, on } = (plain ? body.value : {}) as { name?: unknown; on?: unknown }

  if (url.pathname === path_check) return check(home, session, options.run ?? git)

  if (typeof name !== 'string' || !pack_name_pattern.test(name)) {
    return json_error(400, 'malformed_pack', 'Name the pack.')
  }

  if (url.pathname === path_get) return get(home, session, name, options)

  if (url.pathname === path_remove) return removed(home, session, name, options)

  return given(home, session, name, on, options)
}

// The packs as a board has them; with no board named, as a board given none would.
function shown(home: string, session: string | null): Response {
  assert(path.isAbsolute(home), 'the shelf is in a definite place')
  assert(session === null || board_id_pattern.test(session), 'a board is named by its id')
  const folder = session === null ? null : folder_find(home, session)
  const checked_ms = list_kept(home)?.checked_ms ?? null
  const packs = packs_shown(home, folder)
  assert(folder !== null || packs.every((pack) => !pack.on), 'a board with no folder has no pack')
  return json_no_store({ packs, checked_ms })
}

function unreached(answer: Refused): Response {
  assert(answer.refused.endsWith('.'), 'a refusal is a sentence')
  return json_error(502, 'pack_unreached', answer.refused)
}

// One reading of the list serves everyone who asked while it was under way.
let checking: ReturnType<typeof list_check> | null = null

async function check(home: string, session: string | null, run: Git): Promise<Response> {
  assert(path.isAbsolute(home), 'the shelf is in a definite place')
  checking ??= in_turn(() => list_check(home, run)).finally(() => {
    checking = null
  })
  const checked = await checking
  assert('refused' in checked || checked.packs.length <= packs_count_max, 'a list is bounded')
  return 'refused' in checked ? unreached(checked) : shown(home, session)
}

async function get(
  home: string,
  session: string | null,
  name: string,
  options: PacksOptions,
): Promise<Response> {
  assert(pack_name_pattern.test(name), 'a pack is named plainly')
  assert(path.isAbsolute(home), 'the shelf is in a definite place')
  const listed = list_kept(home)?.packs.find((pack) => pack.name === name)

  if (listed === undefined) {
    return json_error(404, 'unknown_pack', 'No pack on the list has that name.')
  }

  const got = await in_turn(() => pack_get(home, listed, options.run ?? git))

  if ('refused' in got) return unreached(got)

  assert(got.name === name, 'the pack fetched is the one asked for')
  console.error(`packs: ${got.name} ${got.version} fetched by ${options.who}`)
  return shown(home, session)
}

// Taken in turn with the fetches, so a pack is never removed from under one being put there.
async function removed(
  home: string,
  session: string | null,
  name: string,
  options: PacksOptions,
): Promise<Response> {
  assert(pack_name_pattern.test(name), 'a pack is named plainly')
  assert(path.isAbsolute(home), 'the shelf is in a definite place')
  const gone = await in_turn(async () => pack_remove(home, name))

  if (!gone) return json_error(404, 'unknown_pack', 'No pack on this computer has that name.')

  console.error(`packs: ${name} removed by ${options.who}`)
  return shown(home, session)
}

function given(
  home: string,
  session: string | null,
  name: string,
  on: unknown,
  options: PacksOptions,
): Response {
  assert(pack_name_pattern.test(name), 'a pack is named plainly')
  assert(path.isAbsolute(home), 'the shelf is in a definite place')

  if (session === null || typeof on !== 'boolean') {
    return json_error(400, 'malformed_pack', 'Name the board, the pack, and whether it is given.')
  }

  if (on && !packs_kept(home).some((pack) => pack.name === name)) {
    return json_error(404, 'unknown_pack', 'No pack on this computer has that name.')
  }

  const folder = folder_bare(home, session, options.registry.find(session)?.name ?? null)

  if (folder === null) return json_error(503, 'storage_failure', 'The pack was not given.')

  assert(path.isAbsolute(folder), "the board's folder is a definite place")
  const names = board_pack_set(folder, name, on)

  if (names === null) {
    return json_error(409, 'packs_full', 'This board has as many packs as a board may have.')
  }

  assert(names.includes(name) === on, 'the board has the pack, or has it no longer')
  console.error(`packs: ${name} ${on ? 'given to' : 'taken from'} ${session} by ${options.who}`)
  return shown(home, session)
}
