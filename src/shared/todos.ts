// The person's to-do list, across every project and inside each one, with an anti-flood gate
// between agents and the list. A person's own items (added from Home, a project, or explicitly
// asked of an agent in a turn) land in `open` and are counted on the tab; unasked agent ideas
// land in `suggested`, capped at 1 per turn, 2 per board, and 6 across Home, deduplicated by
// topic key, muted for 30 days when skipped, and cleared automatically after 7 days.

import { assert } from './assert'
import { member_label_valid } from './board_member'
import { project_id_pattern } from './board_project'
import { board_id_pattern } from './board_session'

export const path_todos = '/api/todos'

export const todo_statuses = ['suggested', 'open', 'done'] as const
export type TodoStatus = (typeof todo_statuses)[number]

export const todo_title_length_max = 140
export const todo_note_length_max = 400
export const todo_key_length_max = 64
export const todos_count_max = 512
export const todos_muted_boards_max = 128
export const todos_skipped_keys_max = 256
export const todos_state_bytes_max = 512 * 1024
export const todos_body_bytes_max = 8 * 1024

// Anti-flood bounds enforced by the server on every agent suggestion or turn-scoped add.
export const todo_suggest_per_turn_max = 1
export const todo_add_per_turn_max = 2
export const todo_suggest_per_board_max = 2
export const todo_suggest_home_max = 6
export const todo_suggest_ttl_ms = 7 * 24 * 60 * 60_000
export const todo_skip_mute_ms = 30 * 24 * 60 * 60_000
export const todo_skip_streak_offer = 3

export const todo_id_pattern = /^[0-9a-f-]{8,64}$/u
export const todo_date_pattern = /^\d{4}-\d{2}-\d{2}$/u
export const todo_key_pattern = /^[a-z0-9][a-z0-9._:/-]{0,63}$/u
export const todo_event_pattern = /^[0-9a-f-]{8,64}$/u

export type TodoItem = {
  readonly id: string
  readonly status: TodoStatus
  readonly title: string
  readonly note: string | null
  readonly project: string | null
  readonly board: string | null
  readonly who: string | null
  readonly event: string | null
  readonly key: string | null
  readonly due_date: string | null
  readonly created_at_ms: number
  readonly updated_at_ms: number
  readonly expires_at_ms: number | null
  readonly done_at_ms: number | null
}

export type TodoState = {
  readonly version: number
  readonly items: readonly TodoItem[]
  readonly muted_boards: readonly string[]
  readonly skip_streaks: Readonly<Record<string, number>>
  readonly skipped_keys: Readonly<Record<string, number>>
}

export type TodoAddInput = {
  readonly id: string
  readonly title: string
  readonly note?: string | null
  readonly project?: string | null
  readonly board?: string | null
  readonly who?: string | null
  readonly event?: string | null
  readonly key?: string | null
  readonly due_date?: string | null
}

export type TodoSuggestInput = TodoAddInput & {
  readonly board: string
  readonly who: string
  readonly replace?: string | null
}

export type TodoUpdatePatch = {
  readonly id: string
  readonly status?: 'open' | 'done'
  readonly title?: string
  readonly note?: string | null
  readonly project?: string | null
  readonly due_date?: string | null
}

export type TodoRefusalCode =
  | 'board_muted'
  | 'previously_skipped'
  | 'turn_limit'
  | 'board_slots_full'
  | 'home_slots_full'
  | 'list_full'
  | 'not_found'
  | 'invalid_state'

export type TodoMutation =
  | {
      readonly ok: true
      readonly state: TodoState
      readonly changed: boolean
      readonly item?: TodoItem
      readonly deduped?: boolean
      readonly offer_mute?: boolean
    }
  | {
      readonly ok: false
      readonly code: TodoRefusalCode
      readonly message: string
      readonly existing?: readonly TodoItem[]
    }

export const todos_empty = (): TodoState => ({
  version: 0,
  items: [],
  muted_boards: [],
  skip_streaks: {},
  skipped_keys: {},
})

export function todo_title_clean(raw: string): string | null {
  assert(typeof raw === 'string', 'title input is a string')
  const cleaned = raw.replace(/[\r\n\t\x00-\x1f\x7f]+/gu, ' ').replace(/\s+/gu, ' ').trim()
  if (cleaned.length === 0 || cleaned.length > todo_title_length_max) return null
  assert(cleaned.length <= todo_title_length_max, 'cleaned title fits bound')
  return cleaned
}

export function todo_note_clean(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null
  assert(typeof raw === 'string', 'note input is a string')
  const cleaned = raw
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+/gu, ' ')
    .replace(/\r\n?/gu, '\n')
    .trim()
  if (cleaned.length === 0 || cleaned.length > todo_note_length_max) return null
  assert(cleaned.length <= todo_note_length_max, 'cleaned note fits bound')
  return cleaned
}

export function todo_key_clean(raw: string | null | undefined): string | null {
  if (raw === undefined || raw === null) return null
  assert(typeof raw === 'string', 'key input is a string')
  const cleaned = raw.trim().toLowerCase()
  if (cleaned.length === 0 || !todo_key_pattern.test(cleaned)) return null
  assert(cleaned.length <= todo_key_length_max, 'cleaned key fits bound')
  return cleaned
}

export function todo_date_valid(value: string): boolean {
  assert(typeof value === 'string', 'date input is a string')
  if (!todo_date_pattern.test(value)) return false
  const [y, m, d] = value.split('-').map(Number) as [number, number, number]
  assert(Number.isInteger(y) && Number.isInteger(m) && Number.isInteger(d), 'date parts are ints')
  if (m < 1 || m > 12 || d < 1 || d > 31) return false
  const parsed = new Date(Date.UTC(y, m - 1, d))
  return (
    parsed.getUTCFullYear() === y &&
    parsed.getUTCMonth() === m - 1 &&
    parsed.getUTCDate() === d
  )
}

const time_valid = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export function todo_item_valid(value: unknown): value is TodoItem {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Partial<TodoItem>
  return (
    typeof item.id === 'string' &&
    todo_id_pattern.test(item.id) &&
    typeof item.status === 'string' &&
    todo_statuses.includes(item.status as TodoStatus) &&
    typeof item.title === 'string' &&
    todo_title_clean(item.title) === item.title &&
    (item.note === null ||
      (typeof item.note === 'string' &&
        item.note.length > 0 &&
        item.note.length <= todo_note_length_max)) &&
    (item.project === null ||
      (typeof item.project === 'string' && project_id_pattern.test(item.project))) &&
    (item.board === null ||
      (typeof item.board === 'string' && board_id_pattern.test(item.board))) &&
    (item.who === null || (typeof item.who === 'string' && member_label_valid(item.who))) &&
    (item.event === null ||
      (typeof item.event === 'string' && todo_event_pattern.test(item.event))) &&
    (item.key === null || (typeof item.key === 'string' && todo_key_pattern.test(item.key))) &&
    (item.due_date === null ||
      (typeof item.due_date === 'string' && todo_date_valid(item.due_date))) &&
    time_valid(item.created_at_ms) &&
    time_valid(item.updated_at_ms) &&
    (item.expires_at_ms === null || time_valid(item.expires_at_ms)) &&
    (item.done_at_ms === null || time_valid(item.done_at_ms))
  )
}

export function todos_state_valid(value: unknown): value is TodoState {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const state = value as Partial<TodoState>
  if (!time_valid(state.version)) return false
  if (!Array.isArray(state.items) || state.items.length > todos_count_max) return false
  if (!state.items.every(todo_item_valid)) return false
  if (new Set(state.items.map((one) => one.id)).size !== state.items.length) return false
  if (!Array.isArray(state.muted_boards) || state.muted_boards.length > todos_muted_boards_max) {
    return false
  }
  if (!state.muted_boards.every((id) => typeof id === 'string' && board_id_pattern.test(id))) {
    return false
  }
  if (new Set(state.muted_boards).size !== state.muted_boards.length) return false
  if (
    state.skip_streaks === null ||
    typeof state.skip_streaks !== 'object' ||
    Array.isArray(state.skip_streaks)
  ) {
    return false
  }
  const streak_entries = Object.entries(state.skip_streaks)
  if (streak_entries.length > todos_muted_boards_max) return false
  for (const [board, count] of streak_entries) {
    if (!board_id_pattern.test(board) || !time_valid(count)) return false
  }
  if (
    state.skipped_keys === null ||
    typeof state.skipped_keys !== 'object' ||
    Array.isArray(state.skipped_keys)
  ) {
    return false
  }
  const key_entries = Object.entries(state.skipped_keys)
  if (key_entries.length > todos_skipped_keys_max) return false
  for (const [key, until] of key_entries) {
    if (key.length === 0 || key.length > 96 || !time_valid(until)) return false
  }
  return true
}

const skip_scope_key = (project: string | null, board: string | null, key: string): string =>
  `${project ?? board ?? 'global'}:${key}`

// Drops expired suggestions and expired skipped-key cool-offs. Pure; advances version only if
// anything actually dropped.
export function todos_prune_expired(
  state: TodoState,
  now_ms: number,
): { readonly state: TodoState; readonly changed: boolean } {
  assert(todos_state_valid(state), 'pruning reads a valid todo state')
  assert(time_valid(now_ms), 'now_ms is a valid timestamp')
  const items = state.items.filter(
    (item) =>
      item.status !== 'suggested' || item.expires_at_ms === null || item.expires_at_ms > now_ms,
  )
  const skipped_entries = Object.entries(state.skipped_keys).filter(([, until]) => until > now_ms)
  const changed =
    items.length !== state.items.length ||
    skipped_entries.length !== Object.keys(state.skipped_keys).length
  if (!changed) return { state, changed: false }
  const next: TodoState = {
    ...state,
    version: state.version + 1,
    items,
    skipped_keys: Object.fromEntries(skipped_entries),
  }
  assert(todos_state_valid(next), 'pruned todo state stays valid')
  return { state: next, changed: true }
}

// Removes old completed items when the list hits its bound so fresh work is never blocked by
// ancient history.
function make_room(items: readonly TodoItem[]): TodoItem[] | null {
  assert(Array.isArray(items), 'make_room reads an item list')
  if (items.length < todos_count_max) return [...items]
  const done_oldest = items
    .filter((item) => item.status === 'done')
    .sort((a, b) => (a.done_at_ms ?? a.updated_at_ms) - (b.done_at_ms ?? b.updated_at_ms))[0]
  if (done_oldest === undefined) return null
  const next = items.filter((item) => item.id !== done_oldest.id)
  assert(next.length === items.length - 1, 'make_room removes one done item')
  return next
}

function dedupe_open(
  state: TodoState,
  version: number,
  params: {
    key: string
    project: string | null
    board: string | null
    title: string
    note: string | null
    due_date: string | null
    now_ms: number
  },
): TodoMutation | null {
  assert(params.key.length > 0, 'dedupe key is non-empty')
  const match = state.items.find(
    (one) =>
      one.status === 'open' &&
      one.key === params.key &&
      (one.project === params.project || (params.project === null && one.board === params.board)),
  )
  if (match === undefined) return null
  const updated: TodoItem = {
    ...match,
    title: params.title,
    note: params.note ?? match.note,
    due_date: params.due_date ?? match.due_date,
    updated_at_ms: params.now_ms,
  }
  const next: TodoState = {
    ...state,
    version,
    items: state.items.map((one) => (one.id === match.id ? updated : one)),
  }
  assert(todos_state_valid(next), 'deduped add keeps state valid')
  return { ok: true, state: next, changed: true, item: updated, deduped: true }
}

export function todos_add(
  current: TodoState,
  input: TodoAddInput,
  now_ms: number,
): TodoMutation {
  assert(todos_state_valid(current), 'add reads a valid todo state')
  assert(time_valid(now_ms), 'now_ms is valid')
  const { state } = todos_prune_expired(current, now_ms)
  const title = todo_title_clean(input.title)
  assert(title !== null, 'add title was validated')
  const note = todo_note_clean(input.note)
  const key = todo_key_clean(input.key)
  const project = input.project ?? null
  const board = input.board ?? null
  const who = input.who ?? null
  const event = input.event ?? null
  const due_date = input.due_date ?? null

  if (who !== null && event !== null) {
    const turn_count = state.items.filter(
      (one) => one.event === event && one.board === board && one.status === 'open',
    ).length
    if (turn_count >= todo_add_per_turn_max) {
      return {
        ok: false,
        code: 'turn_limit',
        message: `At most ${todo_add_per_turn_max} to-dos can be added from one turn.`,
      }
    }
  }

  if (key !== null) {
    const deduped = dedupe_open(state, current.version + 1, {
      key,
      project,
      board,
      title,
      note,
      due_date,
      now_ms,
    })
    if (deduped !== null) return deduped
  }

  const kept = make_room(state.items)
  if (kept === null) {
    return { ok: false, code: 'list_full', message: 'The to-do list is full.' }
  }

  const item: TodoItem = {
    id: input.id,
    status: 'open',
    title,
    note,
    project,
    board,
    who,
    event,
    key,
    due_date,
    created_at_ms: now_ms,
    updated_at_ms: now_ms,
    expires_at_ms: null,
    done_at_ms: null,
  }
  const next: TodoState = { ...state, version: current.version + 1, items: [item, ...kept] }
  assert(todos_state_valid(next), 'added todo keeps state valid')
  return { ok: true, state: next, changed: true, item }
}

function suggest_gate_key(
  state: TodoState,
  version: number,
  params: {
    key: string
    project: string | null
    board: string
    title: string
    note: string | null
    due_date: string | null
    now_ms: number
  },
): TodoMutation | null {
  assert(params.key.length > 0, 'suggest topic key is non-empty')
  const scoped = skip_scope_key(params.project, params.board, params.key)
  const until = state.skipped_keys[scoped]
  if (until !== undefined && until > params.now_ms) {
    return {
      ok: false,
      code: 'previously_skipped',
      message: `Topic "${params.key}" was skipped recently and is muted for 30 days.`,
    }
  }
  const existing = state.items.find(
    (one) =>
      (one.status === 'open' || one.status === 'suggested') &&
      one.key === params.key &&
      (one.project === params.project || one.board === params.board),
  )
  if (existing === undefined) return null
  const updated: TodoItem = {
    ...existing,
    title: params.title,
    note: params.note ?? existing.note,
    due_date: params.due_date ?? existing.due_date,
    updated_at_ms: params.now_ms,
    expires_at_ms:
      existing.status === 'suggested'
        ? params.now_ms + todo_suggest_ttl_ms
        : existing.expires_at_ms,
  }
  const next: TodoState = {
    ...state,
    version,
    items: state.items.map((one) => (one.id === existing.id ? updated : one)),
  }
  assert(todos_state_valid(next), 'deduped suggestion keeps state valid')
  return { ok: true, state: next, changed: true, item: updated, deduped: true }
}

function suggest_slot_base(
  state: TodoState,
  board: string,
  event: string | null,
  replace: string | null,
): readonly TodoItem[] | TodoMutation {
  assert(board.length > 0, 'suggest slot check names a board')
  if (event !== null) {
    const turn_existing = state.items.filter(
      (one) => one.status === 'suggested' && one.event === event && one.board === board,
    )
    if (turn_existing.length >= todo_suggest_per_turn_max) {
      return {
        ok: false,
        code: 'turn_limit',
        message: 'Only 1 suggestion per agent turn is allowed.',
        existing: turn_existing,
      }
    }
  }
  const active_suggested = state.items.filter((one) => one.status === 'suggested')
  const board_suggested = active_suggested.filter((one) => one.board === board)
  if (replace !== null) {
    const target = board_suggested.find((one) => one.id === replace)
    if (target === undefined) {
      return {
        ok: false,
        code: 'not_found',
        message: 'No pending suggestion on this board matches --replace.',
        existing: board_suggested,
      }
    }
    const base = state.items.filter((one) => one.id !== replace)
    assert(base.length === state.items.length - 1, 'replace drops exactly one suggestion')
    return base
  }
  if (board_suggested.length >= todo_suggest_per_board_max) {
    return {
      ok: false,
      code: 'board_slots_full',
      message:
        `This board already has ${todo_suggest_per_board_max} pending suggestions. ` +
        'Pass --replace <id> to swap one, or skip suggesting.',
      existing: board_suggested,
    }
  }
  if (active_suggested.length >= todo_suggest_home_max) {
    return {
      ok: false,
      code: 'home_slots_full',
      message:
        `Home already has ${todo_suggest_home_max} pending suggestions. ` +
        'Wait until the person clears some.',
      existing: active_suggested,
    }
  }
  assert(board_suggested.length < todo_suggest_per_board_max, 'board slot is available')
  return state.items
}

// Agent suggestion: enforces all five anti-flood gates on the server.
export function todos_suggest(
  current: TodoState,
  input: TodoSuggestInput,
  now_ms: number,
): TodoMutation {
  assert(todos_state_valid(current), 'suggest reads a valid todo state')
  assert(time_valid(now_ms), 'now_ms is valid')
  const { state } = todos_prune_expired(current, now_ms)
  const title = todo_title_clean(input.title)
  assert(title !== null, 'suggest title was validated')
  const note = todo_note_clean(input.note)
  const key = todo_key_clean(input.key)
  const project = input.project ?? null
  const board = input.board
  const event = input.event ?? null
  const due_date = input.due_date ?? null

  if (state.muted_boards.includes(board)) {
    return { ok: false, code: 'board_muted', message: 'Suggestions are muted for this board.' }
  }
  if (key !== null) {
    const key_result = suggest_gate_key(state, current.version + 1, {
      key,
      project,
      board,
      title,
      note,
      due_date,
      now_ms,
    })
    if (key_result !== null) return key_result
  }
  const base = suggest_slot_base(state, board, event, input.replace ?? null)
  if ('ok' in base) return base
  const kept = make_room(base)
  if (kept === null) {
    return { ok: false, code: 'list_full', message: 'The to-do list is full.' }
  }
  const item: TodoItem = {
    id: input.id,
    status: 'suggested',
    title,
    note,
    project,
    board,
    who: input.who,
    event,
    key,
    due_date,
    created_at_ms: now_ms,
    updated_at_ms: now_ms,
    expires_at_ms: now_ms + todo_suggest_ttl_ms,
    done_at_ms: null,
  }
  const next: TodoState = { ...state, version: current.version + 1, items: [item, ...kept] }
  assert(todos_state_valid(next), 'suggested todo keeps state valid')
  return { ok: true, state: next, changed: true, item }
}

export function todos_keep(current: TodoState, id: string, now_ms: number): TodoMutation {
  assert(todos_state_valid(current), 'keep reads a valid todo state')
  assert(time_valid(now_ms), 'keep timestamp is valid')
  const { state } = todos_prune_expired(current, now_ms)
  const target = state.items.find((one) => one.id === id)
  if (target === undefined) {
    return { ok: false, code: 'not_found', message: 'That to-do is gone.' }
  }
  if (target.status !== 'suggested') {
    return { ok: true, state: current, changed: false, item: target }
  }
  const kept_item: TodoItem = {
    ...target,
    status: 'open',
    expires_at_ms: null,
    updated_at_ms: now_ms,
  }
  const streaks = { ...state.skip_streaks }
  if (target.board !== null) delete streaks[target.board]
  const next: TodoState = {
    ...state,
    version: current.version + 1,
    items: state.items.map((one) => (one.id === id ? kept_item : one)),
    skip_streaks: streaks,
  }
  assert(kept_item.expires_at_ms === null, 'kept item never expires')
  assert(todos_state_valid(next), 'kept todo state is valid')
  return { ok: true, state: next, changed: true, item: kept_item }
}

export function todos_skip(current: TodoState, id: string, now_ms: number): TodoMutation {
  assert(todos_state_valid(current), 'skip reads a valid todo state')
  assert(time_valid(now_ms), 'skip timestamp is valid')
  const { state } = todos_prune_expired(current, now_ms)
  const target = state.items.find((one) => one.id === id)
  if (target === undefined) {
    return { ok: false, code: 'not_found', message: 'That suggestion is gone.' }
  }
  if (target.status !== 'suggested') {
    return { ok: false, code: 'invalid_state', message: 'Only suggestions can be skipped.' }
  }
  const skipped_keys = { ...state.skipped_keys }
  if (target.key !== null) {
    const scoped = skip_scope_key(target.project, target.board, target.key)
    const entries = Object.entries(skipped_keys)
      .filter(([k]) => k !== scoped)
      .sort((a, b) => b[1] - a[1])
      .slice(0, todos_skipped_keys_max - 1)
    entries.unshift([scoped, now_ms + todo_skip_mute_ms])
    for (const k of Object.keys(skipped_keys)) delete skipped_keys[k]
    for (const [k, v] of entries) skipped_keys[k] = v
  }
  const streaks = { ...state.skip_streaks }
  let offer_mute = false
  if (target.board !== null) {
    const streak = (streaks[target.board] ?? 0) + 1
    streaks[target.board] = streak
    offer_mute = streak >= todo_skip_streak_offer && !state.muted_boards.includes(target.board)
  }
  const next: TodoState = {
    ...state,
    version: current.version + 1,
    items: state.items.filter((one) => one.id !== id),
    skip_streaks: streaks,
    skipped_keys,
  }
  assert(next.items.length === state.items.length - 1, 'skip removes one suggestion')
  assert(todos_state_valid(next), 'skipped todo state is valid')
  return { ok: true, state: next, changed: true, offer_mute }
}

export function todos_update(
  current: TodoState,
  patch: TodoUpdatePatch,
  now_ms: number,
): TodoMutation {
  assert(todos_state_valid(current), 'update reads a valid todo state')
  const { state } = todos_prune_expired(current, now_ms)
  const target = state.items.find((one) => one.id === patch.id)
  if (target === undefined) {
    return { ok: false, code: 'not_found', message: 'That to-do is gone.' }
  }
  const next_title = patch.title !== undefined ? todo_title_clean(patch.title) : target.title
  assert(next_title !== null, 'updated title was validated')
  const next_note = patch.note !== undefined ? todo_note_clean(patch.note) : target.note
  const next_project = patch.project !== undefined ? patch.project : target.project
  const next_due = patch.due_date !== undefined ? patch.due_date : target.due_date
  const next_status = patch.status ?? target.status
  const next_done =
    next_status === 'done'
      ? (target.done_at_ms ?? now_ms)
      : next_status === 'open'
        ? null
        : target.done_at_ms
  const next_expires = next_status === 'suggested' ? target.expires_at_ms : null

  const updated: TodoItem = {
    ...target,
    status: next_status,
    title: next_title,
    note: next_note,
    project: next_project,
    due_date: next_due,
    done_at_ms: next_done,
    expires_at_ms: next_expires,
    updated_at_ms: now_ms,
  }
  const changed =
    updated.status !== target.status ||
    updated.title !== target.title ||
    updated.note !== target.note ||
    updated.project !== target.project ||
    updated.due_date !== target.due_date
  if (!changed) return { ok: true, state: current, changed: false, item: target }

  const next: TodoState = {
    ...state,
    version: current.version + 1,
    items: state.items.map((one) => (one.id === patch.id ? updated : one)),
  }
  assert(todos_state_valid(next), 'updated todo state is valid')
  return { ok: true, state: next, changed: true, item: updated }
}

export function todos_delete(current: TodoState, id: string, now_ms: number): TodoMutation {
  assert(todos_state_valid(current), 'delete reads a valid todo state')
  const { state } = todos_prune_expired(current, now_ms)
  if (!state.items.some((one) => one.id === id)) {
    return { ok: false, code: 'not_found', message: 'That to-do is gone.' }
  }
  const next: TodoState = {
    ...state,
    version: current.version + 1,
    items: state.items.filter((one) => one.id !== id),
  }
  assert(todos_state_valid(next), 'deleted todo state is valid')
  return { ok: true, state: next, changed: true }
}

export function todos_board_mute(
  current: TodoState,
  board: string,
  muted: boolean,
  now_ms: number,
): { readonly state: TodoState; readonly changed: boolean } {
  assert(todos_state_valid(current), 'mute reads a valid todo state')
  assert(board_id_pattern.test(board), 'mute names a board id')
  const { state } = todos_prune_expired(current, now_ms)
  const had = state.muted_boards.includes(board)
  const streaks = { ...state.skip_streaks }
  const had_streak = board in streaks
  delete streaks[board]
  if (had === muted && !had_streak) return { state: current, changed: false }
  const muted_boards = muted
    ? [...state.muted_boards.filter((one) => one !== board), board].slice(-todos_muted_boards_max)
    : state.muted_boards.filter((one) => one !== board)
  const next: TodoState = {
    ...state,
    version: current.version + 1,
    muted_boards,
    skip_streaks: streaks,
  }
  assert(todos_state_valid(next), 'muted board state is valid')
  return { state: next, changed: true }
}

export function todos_prune_board(
  current: TodoState,
  board: string,
): { readonly state: TodoState; readonly changed: boolean } {
  assert(todos_state_valid(current), 'prune board reads a valid state')
  assert(board_id_pattern.test(board), 'prune board names a board id')
  const muted_boards = current.muted_boards.filter((one) => one !== board)
  const streaks = { ...current.skip_streaks }
  const had_streak = board in streaks
  delete streaks[board]
  const items = current.items.filter((one) => !(one.status === 'suggested' && one.board === board))
  const changed =
    muted_boards.length !== current.muted_boards.length ||
    had_streak ||
    items.length !== current.items.length
  if (!changed) return { state: current, changed: false }
  const next: TodoState = {
    ...current,
    version: current.version + 1,
    items,
    muted_boards,
    skip_streaks: streaks,
  }
  assert(todos_state_valid(next), 'pruned board state is valid')
  return { state: next, changed: true }
}

// Open items ordered by urgency: earliest due date first, undated last, newest first on ties.
export function todos_sort_open(items: readonly TodoItem[]): TodoItem[] {
  assert(Array.isArray(items), 'sort reads a list of items')
  const sorted = [...items].sort((a, b) => {
    if (a.due_date !== null && b.due_date !== null && a.due_date !== b.due_date) {
      return a.due_date < b.due_date ? -1 : 1
    }
    if (a.due_date !== null && b.due_date === null) return -1
    if (a.due_date === null && b.due_date !== null) return 1
    return b.created_at_ms - a.created_at_ms
  })
  assert(sorted.length === items.length, 'sorting preserves item count')
  return sorted
}

export type DueTone = 'overdue' | 'soon' | 'later'

export function today_iso(now_ms = Date.now()): string {
  assert(Number.isFinite(now_ms), 'today_iso receives finite timestamp')
  const d = new Date(now_ms)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const iso = `${y}-${m}-${day}`
  assert(todo_date_valid(iso), 'today_iso produces a valid calendar date')
  return iso
}

function days_between(from_iso: string, to_iso: string): number {
  assert(todo_date_valid(from_iso), 'from_iso is a valid date')
  assert(todo_date_valid(to_iso), 'to_iso is a valid date')
  const parse = (s: string) => {
    const [y, m, d] = s.split('-').map(Number) as [number, number, number]
    return Date.UTC(y, m - 1, d)
  }
  return Math.round((parse(to_iso) - parse(from_iso)) / (24 * 60 * 60_000))
}

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

export function due_label(due_date: string, today: string): string {
  assert(todo_date_valid(due_date), 'due_label due_date is valid')
  assert(todo_date_valid(today), 'due_label today is valid')
  const diff = days_between(today, due_date)
  if (diff === -1) return 'Yesterday'
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Tomorrow'
  const [, m, d] = due_date.split('-').map(Number) as [number, number, number]
  return `${d} ${months[m - 1] ?? ''}`
}

export function due_tone(due_date: string, today: string): DueTone {
  assert(todo_date_valid(due_date), 'due_tone due_date is valid')
  assert(todo_date_valid(today), 'due_tone today is valid')
  const diff = days_between(today, due_date)
  if (diff < 0) return 'overdue'
  if (diff <= 1) return 'soon'
  return 'later'
}

export function days_left_label(expires_at_ms: number, now_ms: number): string {
  assert(Number.isFinite(expires_at_ms), 'expiry timestamp is finite')
  assert(Number.isFinite(now_ms), 'now timestamp is finite')
  const left = Math.max(1, Math.ceil((expires_at_ms - now_ms) / (24 * 60 * 60_000)))
  return left === 1 ? '1 day left' : `${left} days left`
}
