// The `/api/todos` route: GET reads (or long-polls with `?since=<version>`) the shared to-do
// state across all boards; POST applies one validated action (add, suggest, keep, skip, update,
// delete, mute_board). Bound agent calls authenticate via their board binding and cannot spoof
// another board or bypass the anti-flood gates.

import { uuid_v7 } from '../runtime/runtime'
import { assert } from '../shared/assert'
import { project_id_pattern, project_of } from '../shared/board_project'
import { board_id_pattern } from '../shared/board_session'
import { chat_wait_ms } from '../shared/constants'
import {
  path_todos,
  todo_date_valid,
  todo_event_pattern,
  todo_id_pattern,
  todo_key_clean,
  todo_note_clean,
  todo_title_clean,
  todos_body_bytes_max,
  type TodoMutation,
  type TodoRefusalCode,
} from '../shared/todos'
import type { BoardRegistry } from './board_registry'
import { body_discard, body_read, json_error } from './http_body'
import { json_no_store } from './http_sessions'
import { authorized } from './whiteboard_keys'

export type TodosContext = {
  readonly registry: BoardRegistry
  readonly machine_key?: string
  readonly wait_ms?: number
}

export async function todos_route(
  request: Request,
  url: URL,
  context: TodosContext,
): Promise<Response> {
  assert(url.pathname === path_todos, 'only the todos route comes here')
  const wait_ms = context.wait_ms ?? chat_wait_ms
  assert(wait_ms > 0, 'held todos wait is bounded')

  if (request.method === 'GET') return todos_get(request, url, context.registry, wait_ms)

  if (request.method === 'POST') return todos_post(request, url, context)

  await body_discard(request)
  return json_error(405, 'method_not_allowed', 'Use GET or POST for to-dos.')
}

async function todos_get(
  request: Request,
  url: URL,
  registry: BoardRegistry,
  wait_ms: number,
): Promise<Response> {
  const since = url.searchParams.get('since')
  if (since !== null && !/^\d{1,15}$/u.test(since)) {
    return json_error(400, 'invalid_since', 'Name a non-negative version number.')
  }
  const wanted = since === null ? null : Number(since)
  const now_ms = registry.now_ms()
  const current = registry.todos.read(now_ms)

  if (wanted !== null && wanted === current.version) {
    await todos_wait(request, registry, wait_ms)
  }

  const latest = registry.todos.read(registry.now_ms())
  if (wanted !== null && wanted === latest.version) {
    return json_no_store({ version: latest.version, unchanged: true })
  }

  return json_no_store(latest)
}

async function todos_wait(
  request: Request,
  registry: BoardRegistry,
  wait_ms: number,
): Promise<void> {
  if (request.signal.aborted) return
  let released = false
  await new Promise<void>((resolve) => {
    const done = () => {
      if (released) return
      released = true
      clearTimeout(timer)
      stop?.()
      request.signal.removeEventListener('abort', done)
      resolve()
    }
    const stop = registry.todos.watch(done)
    const timer = setTimeout(done, stop === null ? 0 : wait_ms)
    request.signal.addEventListener('abort', done, { once: true })
  })
  assert(released, 'todos wait always cleans up before returning')
}

type BoundAgent = {
  readonly board: string
  readonly who: string
  readonly project: string | null
}

// Authenticates an agent CLI call carrying x-board-owner + Authorization + ?session=<board>.
function bound_agent(
  request: Request,
  url: URL,
  registry: BoardRegistry,
  machine_key: string | undefined,
): BoundAgent | null {
  const session = url.searchParams.get('session')
  const owner = request.headers.get('x-board-owner')
  if (!session || !owner || !machine_key || !board_id_pattern.test(session)) return null
  const member = registry.member_for_owner(session, owner)
  if (!member) return null
  const term = registry.credential(machine_key, session, owner)
  if (!authorized(request, term)) return null
  const project = project_of(registry.projects(), session)?.id ?? null
  return { board: session, who: member.label, project }
}

const refusal_status: Record<TodoRefusalCode, number> = {
  board_muted: 409,
  previously_skipped: 409,
  turn_limit: 429,
  board_slots_full: 409,
  home_slots_full: 409,
  list_full: 409,
  not_found: 404,
  invalid_state: 400,
}

function mutation_response(result: TodoMutation): Response {
  if (!result.ok) {
    return Response.json(
      {
        error: result.code,
        message: result.message,
        ...(result.existing !== undefined ? { existing: result.existing } : {}),
      },
      { status: refusal_status[result.code], headers: { 'cache-control': 'no-store' } },
    )
  }
  return json_no_store({
    version: result.state.version,
    changed: result.changed,
    ...(result.item !== undefined ? { item: result.item } : {}),
    ...(result.deduped === true ? { deduped: true } : {}),
    ...(result.offer_mute === true ? { offer_mute: true } : {}),
    state: result.state,
  })
}

const opt_string = (v: unknown): string | null | undefined =>
  v === undefined ? undefined : v === null ? null : typeof v === 'string' ? v : undefined

function parse_due(raw: unknown): { ok: true; value: string | null | undefined } | { ok: false } {
  if (raw === undefined) return { ok: true, value: undefined }
  if (raw === null || raw === '') return { ok: true, value: null }
  if (typeof raw !== 'string' || !todo_date_valid(raw)) return { ok: false }
  return { ok: true, value: raw }
}

function parse_project(
  raw: unknown,
  registry: BoardRegistry,
): { ok: true; value: string | null | undefined } | { ok: false } {
  if (raw === undefined) return { ok: true, value: undefined }
  if (raw === null || raw === '') return { ok: true, value: null }
  if (typeof raw !== 'string' || !project_id_pattern.test(raw)) return { ok: false }
  if (!registry.projects().some((one) => one.id === raw)) return { ok: false }
  return { ok: true, value: raw }
}

type CommonFields = {
  readonly title: string
  readonly note: string | null
  readonly due_date: string | null
  readonly key: string | null
}

function parse_common(input: Record<string, unknown>): CommonFields | Response {
  assert(typeof input === 'object' && input !== null, 'input is an object')
  const title = typeof input.title === 'string' ? todo_title_clean(input.title) : null
  if (title === null) return json_error(400, 'invalid_title', 'Give a short one-line title.')
  const note_raw = opt_string(input.note)
  if (input.note !== undefined && input.note !== null && typeof input.note !== 'string') {
    return json_error(400, 'invalid_note', 'Note must be plain text.')
  }
  const note = todo_note_clean(note_raw)
  if (note_raw !== undefined && note_raw !== null && note_raw.trim() !== '' && note === null) {
    return json_error(400, 'invalid_note', 'Keep notes under 400 characters.')
  }
  const due = parse_due(input.due_date)
  if (!due.ok) return json_error(400, 'invalid_due_date', 'Use YYYY-MM-DD for a due date.')
  const key_raw = opt_string(input.key)
  const key = todo_key_clean(key_raw)
  if (key_raw !== undefined && key_raw !== null && key_raw.trim() !== '' && key === null) {
    return json_error(400, 'invalid_key', 'Use lowercase letters, digits, or : . - _ / for key.')
  }
  assert(title.length > 0, 'parsed title is non-empty')
  return { title, note, due_date: due.value ?? null, key }
}

function post_suggest(
  input: Record<string, unknown>,
  agent: BoundAgent | null,
  registry: BoardRegistry,
  now_ms: number,
): Response {
  assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'suggest timestamp is valid')
  if (agent === null) {
    return json_error(403, 'agent_binding_required', 'Use --binding to suggest a to-do.')
  }
  const fields = parse_common(input)
  if (fields instanceof Response) return fields
  const event = opt_string(input.event) ?? null
  if (event !== null && !todo_event_pattern.test(event)) {
    return json_error(400, 'invalid_event', 'Event id is malformed.')
  }
  const replace = opt_string(input.replace) ?? null
  if (replace !== null && !todo_id_pattern.test(replace)) {
    return json_error(400, 'invalid_replace', 'Replace id is malformed.')
  }
  assert(board_id_pattern.test(agent.board), 'agent board is valid')
  return mutation_response(
    registry.todos.suggest(
      {
        id: uuid_v7(),
        ...fields,
        project: agent.project,
        board: agent.board,
        who: agent.who,
        event,
        replace,
      },
      now_ms,
    ),
  )
}

function post_add(
  input: Record<string, unknown>,
  agent: BoundAgent | null,
  registry: BoardRegistry,
  now_ms: number,
): Response {
  assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'add timestamp is valid')
  const fields = parse_common(input)
  if (fields instanceof Response) return fields

  if (agent !== null) {
    const event = opt_string(input.requested_by) ?? opt_string(input.event) ?? null
    if (event === null || !todo_event_pattern.test(event)) {
      return json_error(
        400,
        'requested_by_required',
        'Agents need --requested-by <event-id> to add directly; otherwise use todo-suggest.',
      )
    }
    const lookup = registry.board(agent.board)
    const human_event =
      lookup.kind === 'board'
        ? lookup.board.events.chat().events.find((e) => e.id === event && e.asked === undefined)
        : undefined
    if (human_event === undefined) {
      return json_error(
        403,
        'unknown_human_event',
        'No human request on this board matches --requested-by. Use todo-suggest instead.',
      )
    }
    assert(human_event.asked === undefined, 'verified event is from the person')
    return mutation_response(
      registry.todos.add(
        {
          id: uuid_v7(),
          ...fields,
          project: agent.project,
          board: agent.board,
          who: agent.who,
          event,
        },
        now_ms,
      ),
    )
  }

  const project = parse_project(input.project, registry)
  if (!project.ok) return json_error(400, 'invalid_project', 'Unknown project id.')
  assert(agent === null, 'direct personal add has no bound agent')
  return mutation_response(
    registry.todos.add(
      {
        id: uuid_v7(),
        ...fields,
        project: project.value ?? null,
        board: null,
        who: null,
        event: null,
      },
      now_ms,
    ),
  )
}

function post_update(
  input: Record<string, unknown>,
  registry: BoardRegistry,
  now_ms: number,
): Response {
  assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'update timestamp is valid')
  const id = typeof input.id === 'string' && todo_id_pattern.test(input.id) ? input.id : null
  if (id === null) return json_error(400, 'invalid_id', 'Name a valid to-do id.')
  let status: 'open' | 'done' | undefined
  if (input.status !== undefined) {
    if (input.status !== 'open' && input.status !== 'done') {
      return json_error(400, 'invalid_status', 'Status must be open or done.')
    }
    status = input.status
  }
  let title: string | undefined
  if (input.title !== undefined) {
    const cleaned = typeof input.title === 'string' ? todo_title_clean(input.title) : null
    if (cleaned === null) return json_error(400, 'invalid_title', 'Give a short one-line title.')
    title = cleaned
  }
  let note: string | null | undefined
  if (input.note !== undefined) {
    if (input.note !== null && typeof input.note !== 'string') {
      return json_error(400, 'invalid_note', 'Note must be plain text.')
    }
    const cleaned = todo_note_clean(input.note)
    if (input.note !== null && input.note.trim() !== '' && cleaned === null) {
      return json_error(400, 'invalid_note', 'Keep notes under 400 characters.')
    }
    note = cleaned
  }
  const due = parse_due(input.due_date)
  if (!due.ok) return json_error(400, 'invalid_due_date', 'Use YYYY-MM-DD for a due date.')
  const project = parse_project(input.project, registry)
  if (!project.ok) return json_error(400, 'invalid_project', 'Unknown project id.')
  assert(todo_id_pattern.test(id), 'update target id is valid')
  return mutation_response(
    registry.todos.update(
      { id, status, title, note, due_date: due.value, project: project.value },
      now_ms,
    ),
  )
}

function post_person_action(
  action: unknown,
  input: Record<string, unknown>,
  registry: BoardRegistry,
  now_ms: number,
): Response {
  assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'person action timestamp is valid')
  if (action === 'keep' || action === 'skip' || action === 'delete') {
    const id = typeof input.id === 'string' && todo_id_pattern.test(input.id) ? input.id : null
    if (id === null) return json_error(400, 'invalid_id', 'Name a valid to-do id.')
    assert(todo_id_pattern.test(id), 'action targets a valid id')
    if (action === 'keep') return mutation_response(registry.todos.keep(id, now_ms))
    if (action === 'skip') return mutation_response(registry.todos.skip(id, now_ms))
    return mutation_response(registry.todos.delete(id, now_ms))
  }
  if (action === 'update') return post_update(input, registry, now_ms)
  if (action === 'mute_board') {
    const board =
      typeof input.board === 'string' && board_id_pattern.test(input.board) ? input.board : null
    if (board === null || typeof input.muted !== 'boolean') {
      return json_error(400, 'invalid_mute', 'Name a board id and muted boolean.')
    }
    const { state, changed } = registry.todos.mute_board(board, input.muted, now_ms)
    return json_no_store({ version: state.version, changed, state })
  }
  return json_error(400, 'invalid_action', 'Unknown to-do action.')
}

async function todos_post(
  request: Request,
  url: URL,
  context: TodosContext,
): Promise<Response> {
  assert(request.method === 'POST', 'todos_post only handles POST')
  const { registry, machine_key } = context
  const body = await body_read(request, todos_body_bytes_max)
  if (!body.ok) return body.response

  const raw = body.value
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return json_error(400, 'invalid_todo', 'Send a JSON object.')
  }
  const input = raw as Record<string, unknown>
  const now_ms = registry.now_ms()
  const has_agent_header = request.headers.has('x-board-owner')
  const agent = bound_agent(request, url, registry, machine_key)
  if (has_agent_header && agent === null) {
    return json_error(403, 'unauthorized_agent', 'Board binding is not valid for this session.')
  }
  assert(!has_agent_header || agent !== null, 'agent headers are authenticated before dispatch')

  if (input.action === 'suggest') return post_suggest(input, agent, registry, now_ms)
  if (input.action === 'add') return post_add(input, agent, registry, now_ms)
  if (agent !== null) {
    return json_error(403, 'person_only', 'Only the person can perform this action.')
  }
  return post_person_action(input.action, input, registry, now_ms)
}
