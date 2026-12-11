// One shared to-do store on the host: kept in memory and persisted atomically to a single
// bounded file (`todos.state`) on change, modeled on FollowStore. Loaded lazily on first use
// so startup does no extra I/O when `todos` is off, and a damaged file starts fresh.

import { assert } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import {
  todos_add,
  todos_board_mute,
  todos_delete,
  todos_empty,
  todos_keep,
  todos_prune_board,
  todos_prune_expired,
  todos_skip,
  todos_state_bytes_max,
  todos_state_valid,
  todos_suggest,
  todos_update,
  type TodoAddInput,
  type TodoMutation,
  type TodoState,
  type TodoSuggestInput,
  type TodoUpdatePatch,
} from '../shared/todos'
import { envelope_decode, envelope_encode, type Disk } from './storage'

const file_name = 'todos.state'
export const todos_watchers_max = 64

function state_read(disk: Disk): TodoState {
  assert(typeof disk.read === 'function', 'todos reads through the board disk')
  let bytes: Uint8Array | null
  try {
    bytes = disk.read(file_name)
  } catch {
    return todos_empty()
  }
  if (bytes === null || bytes.byteLength > todos_state_bytes_max) return todos_empty()
  const decoded = envelope_decode(bytes, 'todos')
  if (!decoded.ok) return todos_empty()
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload)
    const parsed: unknown = JSON.parse(text)
    return todos_state_valid(parsed) ? parsed : todos_empty()
  } catch {
    return todos_empty()
  }
}

function state_write(disk: Disk, state: TodoState): boolean {
  assert(todos_state_valid(state), 'only valid todo state reaches disk')
  const payload = new TextEncoder().encode(JSON.stringify(state))
  const bytes = envelope_encode({ kind: 'todos', label: '-', payload })
  assert(bytes.byteLength <= todos_state_bytes_max, 'todo state fits its file bound')
  try {
    disk.write_atomic(file_name, bytes)
    return true
  } catch {
    return false
  }
}

export class TodoStore {
  private state: TodoState | null = null
  private readonly watchers = new Set<() => void>()

  constructor(private readonly disk: Disk) {
    assert(typeof disk.read === 'function', 'todo store has a disk')
    assert(typeof disk.write_atomic === 'function', 'todo store can write atomically')
  }

  read(now_ms: number): TodoState {
    if (this.state === null) this.state = state_read(this.disk)
    const pruned = todos_prune_expired(this.state, now_ms)
    if (pruned.changed) {
      this.state = pruned.state
      state_write(this.disk, pruned.state)
    }
    assert(todos_state_valid(this.state), 'todo state in memory is valid')
    assert(this.watchers.size <= todos_watchers_max, 'watchers remain bounded')
    return this.state
  }

  private commit(result: TodoMutation): TodoMutation {
    assert(typeof result.ok === 'boolean', 'mutation reports ok flag')
    if (!result.ok || !result.changed) return result
    assert(todos_state_valid(result.state), 'committed todo state is valid')
    this.state = result.state
    state_write(this.disk, result.state)
    this.notify()
    return result
  }

  add(input: TodoAddInput, now_ms: number): TodoMutation {
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'add timestamp is valid')
    assert(input.title.length > 0, 'add title is non-empty')
    return this.commit(todos_add(this.read(now_ms), input, now_ms))
  }

  suggest(input: TodoSuggestInput, now_ms: number): TodoMutation {
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'suggest timestamp is valid')
    assert(board_id_pattern.test(input.board), 'suggest names a board id')
    return this.commit(todos_suggest(this.read(now_ms), input, now_ms))
  }

  keep(id: string, now_ms: number): TodoMutation {
    assert(id.length > 0, 'keep names an item id')
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'keep timestamp is valid')
    return this.commit(todos_keep(this.read(now_ms), id, now_ms))
  }

  skip(id: string, now_ms: number): TodoMutation {
    assert(id.length > 0, 'skip names an item id')
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'skip timestamp is valid')
    return this.commit(todos_skip(this.read(now_ms), id, now_ms))
  }

  update(patch: TodoUpdatePatch, now_ms: number): TodoMutation {
    assert(patch.id.length > 0, 'update names an item id')
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'update timestamp is valid')
    return this.commit(todos_update(this.read(now_ms), patch, now_ms))
  }

  delete(id: string, now_ms: number): TodoMutation {
    assert(id.length > 0, 'delete names an item id')
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'delete timestamp is valid')
    return this.commit(todos_delete(this.read(now_ms), id, now_ms))
  }

  mute_board(
    board: string,
    muted: boolean,
    now_ms: number,
  ): { readonly state: TodoState; readonly changed: boolean } {
    assert(board_id_pattern.test(board), 'mute names a board id')
    assert(typeof muted === 'boolean', 'mute is a boolean')
    const next = todos_board_mute(this.read(now_ms), board, muted, now_ms)
    if (!next.changed) return next
    this.state = next.state
    state_write(this.disk, next.state)
    this.notify()
    return next
  }

  prune_board(board: string): void {
    assert(board_id_pattern.test(board), 'pruning names a board id')
    if (this.state === null) return
    const next = todos_prune_board(this.state, board)
    if (!next.changed) return
    this.state = next.state
    state_write(this.disk, next.state)
    this.notify()
  }

  watch(listener: () => void): (() => void) | null {
    assert(typeof listener === 'function', 'watcher is a callback')
    if (this.watchers.size >= todos_watchers_max) return null
    this.watchers.add(listener)
    assert(this.watchers.size <= todos_watchers_max, 'watcher set stays within bound')
    return () => {
      this.watchers.delete(listener)
    }
  }

  private notify(): void {
    const waiting = [...this.watchers]
    this.watchers.clear()
    assert(this.watchers.size === 0, 'watchers are released before callbacks run')
    for (const wake of waiting) wake()
  }
}
