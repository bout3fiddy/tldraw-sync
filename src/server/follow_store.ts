// One shared workspace state on the host: kept in memory and persisted atomically to a single
// bounded file (`follow.state`) on change. Loaded lazily on first use so startup does no extra
// I/O when follow is off, and a damaged file starts fresh rather than blocking any board.

import { assert } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import {
  follow_apply,
  follow_empty,
  follow_patch_valid,
  follow_prune,
  follow_state_bytes_max,
  follow_state_valid,
  type FollowPatch,
  type FollowState,
} from '../shared/follow_state'
import { envelope_decode, envelope_encode, type Disk } from './storage'

const file_name = 'follow.state'
export const follow_watchers_max = 64

function state_read(disk: Disk): FollowState {
  assert(typeof disk.read === 'function', 'follow reads through the board disk')
  let bytes: Uint8Array | null
  try {
    bytes = disk.read(file_name)
  } catch {
    return follow_empty()
  }
  if (bytes === null || bytes.byteLength > follow_state_bytes_max) return follow_empty()
  const decoded = envelope_decode(bytes, 'follow')
  if (!decoded.ok) return follow_empty()
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload)
    const parsed: unknown = JSON.parse(text)
    const ok = follow_state_valid(parsed)
    assert(!ok || parsed.version >= 0, 'loaded follow state carries a version')
    return ok ? parsed : follow_empty()
  } catch {
    return follow_empty()
  }
}

function state_write(disk: Disk, state: FollowState): boolean {
  assert(follow_state_valid(state), 'only valid follow state reaches disk')
  const payload = new TextEncoder().encode(JSON.stringify(state))
  const bytes = envelope_encode({ kind: 'follow', label: '-', payload })
  assert(bytes.byteLength <= follow_state_bytes_max, 'follow state fits its file bound')
  try {
    disk.write_atomic(file_name, bytes)
    return true
  } catch {
    return false
  }
}

export class FollowStore {
  private state: FollowState | null = null
  private readonly watchers = new Set<() => void>()

  constructor(private readonly disk: Disk) {
    assert(typeof disk.read === 'function', 'follow store has a disk')
    assert(typeof disk.write_atomic === 'function', 'follow store can write atomically')
  }

  read(): FollowState {
    if (this.state === null) this.state = state_read(this.disk)
    assert(follow_state_valid(this.state), 'follow state in memory is valid')
    assert(this.watchers.size <= follow_watchers_max, 'watchers remain bounded')
    return this.state
  }

  apply(patch: FollowPatch): { readonly state: FollowState; readonly changed: boolean } {
    assert(follow_patch_valid(patch), 'follow store applies only valid patches')
    const current = this.read()
    const next = follow_apply(current, patch)
    if (!next.changed) return next
    this.state = next.state
    state_write(this.disk, next.state)
    this.notify()
    assert(this.state.version > current.version, 'applied follow patch advanced version')
    return next
  }

  prune(board: string): void {
    assert(board_id_pattern.test(board), 'pruning names a board id')
    if (this.state === null) return
    const next = follow_prune(this.state, board)
    if (!next.changed) return
    this.state = next.state
    state_write(this.disk, next.state)
    this.notify()
    assert(!(board in this.state.reads), 'pruned board has no lingering reads')
  }

  // Subscribe to the next state change. Returns null when the watcher cap is reached so the
  // caller answers right away instead of holding unbounded connections.
  watch(listener: () => void): (() => void) | null {
    assert(typeof listener === 'function', 'watcher is a callback')
    if (this.watchers.size >= follow_watchers_max) return null
    this.watchers.add(listener)
    assert(this.watchers.size <= follow_watchers_max, 'watcher set stays within bound')
    return () => {
      this.watchers.delete(listener)
    }
  }

  private notify(): void {
    const waiting = [...this.watchers]
    this.watchers.clear()
    assert(this.watchers.size === 0, 'watchers are released before callbacks run')
    assert(waiting.length <= follow_watchers_max, 'notified watchers were bounded')
    for (const wake of waiting) wake()
  }
}
