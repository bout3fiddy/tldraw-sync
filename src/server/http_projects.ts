// The project routes: make a project, at the top or in another, rename it, order its boards,
// move it into another or to the top, delete it, and move a board into or out of one. Bodies are
// untrusted JSON, bounded like every other body. A change names what its caller last saw, and is
// refused when that is no longer so.

import { origin_own } from './http_origin'
import { assert } from '../shared/assert'
import { project_id_pattern } from '../shared/board_project'
import { board_id_pattern, board_name_clean } from '../shared/board_session'
import {
  board_name_length_max,
  board_projects_count_max,
  board_sessions_count_max,
  project_depth_max,
  path_projects,
  path_projects_delete,
  path_projects_move,
  path_sessions_order,
  path_projects_rename,
  path_sessions_move,
  session_request_size_bytes_max,
} from '../shared/constants'
import type { BoardRegistry } from './board_registry'
import { body_discard, body_read, json_error } from './http_body'

export const project_paths: readonly string[] = [
  path_projects,
  path_projects_rename,
  path_sessions_order,
  path_projects_delete,
  path_projects_move,
  path_sessions_move,
]

const name_problem = `Send a name of 1 to ${board_name_length_max} characters on one line.`
const unknown_project = () =>
  json_error(404, 'unknown_project', 'No project has that id. List the boards.')
const unknown_board = () =>
  json_error(404, 'unknown_session', 'No board has that session id. List the boards.')
const moved_on = () =>
  json_error(409, 'project_changed', 'That changed since it was listed. List the boards again.')
const too_deep = () =>
  json_error(409, 'too_deep', `Projects go ${project_depth_max} deep at most.`)

export async function projects_route(request: Request, registry: BoardRegistry): Promise<Response> {
  const pathname = new URL(request.url).pathname
  assert(project_paths.includes(pathname), 'only project routes are routed here')

  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use POST to change a project.')
  }

  if (pathname === path_projects_delete && origin_foreign(request)) {
    await body_discard(request)
    return json_error(403, 'wrong_origin', 'Delete a project from its own site.')
  }

  assert(request.method === 'POST', 'a project is only changed by a POST')
  const body = await body_read(request, session_request_size_bytes_max)

  if (!body.ok) return body.response

  const value = body.value

  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return json_error(400, 'malformed_request', 'Send one JSON object.')
  }

  const fields = value as Record<string, unknown>

  if (pathname === path_projects) return create(fields, registry)

  if (pathname === path_sessions_move) return move(fields, registry)

  if (pathname === path_sessions_order) return order(fields, registry)

  const id = fields.project

  if (typeof id !== 'string' || !project_id_pattern.test(id)) {
    return json_error(400, 'malformed_project', 'Name the project with its id.')
  }

  if (pathname === path_projects_rename) return rename(id, fields, registry)

  if (pathname === path_projects_move) return project_move(id, fields, registry)

  return remove(id, fields, registry)
}

// `{"name": "...", "parent": id | null}`, the parent left out for a project at the top.
function create(fields: Record<string, unknown>, registry: BoardRegistry): Response {
  const name = board_name_clean(fields.name, board_name_length_max)
  const parent = fields.parent ?? null

  if (name === null) return json_error(400, 'invalid_name', name_problem)

  if (!place_valid(parent)) {
    return json_error(400, 'malformed_project', 'Name the parent with its id, or null.')
  }

  const result = registry.project_create(name, parent)

  if (result.kind === 'not_found') return unknown_project()

  if (result.kind === 'too_deep') return too_deep()

  if (result.kind !== 'project') {
    const message = `There are ${board_projects_count_max} projects already, the most there can be.`
    return json_error(409, 'projects_full', message)
  }

  assert(result.project.boards.length === 0, 'a new project holds no board')
  assert((result.project.parent ?? null) === parent, 'the new project is where it was asked')
  assert(result.project.name === name, 'the new project has the name asked for')
  return json_no_store({ project: result.project })
}

function rename(id: string, fields: Record<string, unknown>, registry: BoardRegistry): Response {
  const name = board_name_clean(fields.name, board_name_length_max)

  if (name === null) return json_error(400, 'invalid_name', name_problem)

  const result = registry.project_rename(id, name)

  if (result.kind !== 'project') return unknown_project()

  assert(result.project.id === id, 'renamed in place')
  assert(result.project.name === name, 'the project has its new name')
  return json_no_store({ project: result.project })
}

// `{"project": id | null, "boards": [id, ...]}`: list that project's boards, or the boards in
// none, in this order. The boards named are the ones the caller saw there.
function order(fields: Record<string, unknown>, registry: BoardRegistry): Response {
  const { project, boards } = fields

  if (!place_valid(project)) {
    return json_error(400, 'malformed_project', 'Name the project with its id, or null.')
  }

  const named =
    Array.isArray(boards) &&
    boards.length <= board_sessions_count_max &&
    boards.every((board): board is string => typeof board === 'string') &&
    boards.every((board) => board_id_pattern.test(board))

  if (!named) return json_error(400, 'malformed_session', 'List the boards by session id.')

  const result = registry.board_order(project, boards)

  if (result === 'not_found') return unknown_project()

  if (result === 'stale') return moved_on()

  assert(result === 'ordered', 'an order is recorded or refused')
  assert(project === null || registry.project_find(project) !== null, 'the project stays')
  return json_no_store({ project, boards })
}

// `{"project": id, "name": "..."}`. The boards stay, in no project.
function remove(id: string, fields: Record<string, unknown>, registry: BoardRegistry): Response {
  const name = 'name' in fields ? fields.name : null

  if (name !== null && typeof name !== 'string') {
    return json_error(400, 'invalid_name', 'Send the name the project was listed with.')
  }

  const boards_before = registry.list().length
  const result = registry.project_remove(id, name)

  if (result === 'not_found') return unknown_project()

  if (result === 'stale') return moved_on()

  assert(registry.list().length === boards_before, 'deleting a project deletes no board')
  assert(registry.project_find(id) === null, 'the deleted project is not listed')
  return json_no_store({ deleted: id })
}

// `{"project": id, "to": id | null, "from": id | null, "index"?: n}`: file the project, with all
// it holds, in `to` or at the top, given that it is now in `from`; at place `index` among the
// projects there when it is given.
function project_move(
  id: string,
  fields: Record<string, unknown>,
  registry: BoardRegistry,
): Response {
  assert(project_id_pattern.test(id), 'the project is named by its id')
  const { to, from, index } = fields

  if (!place_valid(to) || !place_valid(from)) {
    return json_error(400, 'malformed_project', 'Name to and from with an id, or null.')
  }

  if (!index_valid(index, board_projects_count_max)) return malformed_index()

  const result = registry.project_move(id, to, from, index)

  if (result.kind === 'not_found') return unknown_project()

  if (result.kind === 'stale') return moved_on()

  if (result.kind === 'too_deep') return too_deep()

  if (result.kind === 'inside') {
    return json_error(409, 'project_inside', 'A project cannot go inside itself.')
  }

  assert(result.kind === 'project', 'a move is made or refused')
  assert((result.project.parent ?? null) === to, 'the project is where it was sent')
  return json_no_store({ project: result.project })
}

// `{"session": id, "project": id | null, "from": id | null, "index"?: n}`: file the board in
// `project`, given that it is now in `from`; at place `index` among the boards there when it is
// given, which also rearranges the boards of one place.
function move(fields: Record<string, unknown>, registry: BoardRegistry): Response {
  const { session, project: to, from, index } = fields

  if (typeof session !== 'string' || !board_id_pattern.test(session)) {
    return json_error(400, 'malformed_session', 'Name the board with a session id.')
  }

  if (!place_valid(to) || !place_valid(from)) {
    return json_error(400, 'malformed_project', 'Name project and from with an id, or null.')
  }

  if (!index_valid(index, board_sessions_count_max)) return malformed_index()

  const result = registry.board_move(session, to, from, index)

  if (result.kind === 'home') {
    return json_error(409, 'home_board', 'The first board stays in no project.')
  }

  if (result.kind === 'stale') return moved_on()

  if (result.kind === 'not_found') {
    return registry.find(session) === null ? unknown_board() : unknown_project()
  }

  assert((result.project?.id ?? null) === to, 'the board is where it was sent')
  assert(registry.find(session) !== null, 'a moved board is still listed')
  return json_no_store({ session, project: result.project })
}

// A place in a list is counted from 0 at its top, and may be left out.
function index_valid(value: unknown, count_max: number): value is number | undefined {
  return value === undefined || (Number.isInteger(value) && (value as number) >= 0 &&
    (value as number) <= count_max)
}

const malformed_index = () =>
  json_error(400, 'malformed_index', 'Give the place as a whole number from 0, or leave it out.')

function place_valid(value: unknown): value is string | null {
  return value === null || (typeof value === 'string' && project_id_pattern.test(value))
}

function origin_foreign(request: Request): boolean {
  const origin = request.headers.get('origin')
  const site = request.headers.get('sec-fetch-site')
  return (
    (origin !== null && !origin_own(origin, new URL(request.url))) ||
    site === 'cross-site' ||
    site === 'same-site'
  )
}

function json_no_store(value: object): Response {
  assert(typeof value === 'object' && value !== null, 'a JSON response is an object')
  return Response.json(value, { headers: { 'cache-control': 'no-store' } })
}
