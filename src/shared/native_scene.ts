// What a native board, its pages and its host agree on. On a native board the agent and the
// person edit one scene of tldraw records. Every agent write and every undo or redo of one is a
// numbered revision the board keeps (`src/server/native_scene.ts`). The push that applies a
// revision also writes `native_revision` into the document record's meta, so a page learns of
// each revision in the same sync message as its records, in order with the person's own edits.
// The marker is only a hint for ordering a page's undo: the board decides every revert itself.
//
// A page that was away sees only the newest marker. The same push therefore also writes the
// trail: the retained revisions, oldest first, ending at the marker. A page places each one it
// missed from that, in order. The trail is a hint like the marker, and no more authority.

import { assert } from './assert'

export const native_marker_key = 'native_revision'
export const native_trail_key = 'native_revision_trail'

// As many as the board retains (`revisions_retained_max`): an older one cannot be taken back.
export const native_trail_max = 8

// `reverts` is the revision a revert took back, or null for an agent edit.
export type NativeMarker = { readonly sequence: number; readonly reverts: number | null }
export type NativeTrail = readonly NativeMarker[]

// Routes under `whiteboard_path`. The host reads and edits with its binding; a paired pad
// reverts, which is how its Undo and Redo reach an agent revision.
export const native_route_scene = 'native/scene'
export const native_route_edit = 'native/edit'
export const native_route_revert = 'native/revert'

export const native_edit_bytes_max = 1024 * 1024 + 4096
export const native_revert_bytes_max = 256

// A retry names the same request id; a new request should name a new one.
export const native_request_id_pattern = /^[A-Za-z0-9_-]{8,64}$/

export function native_marker_read(meta: unknown): NativeMarker | null {
  if (typeof meta !== 'object' || meta === null) return null

  return revision_read((meta as Record<string, unknown>)[native_marker_key])
}

function revision_read(value: unknown): NativeMarker | null {
  if (typeof value !== 'object' || value === null) return null

  const { sequence, reverts } = value as { sequence?: unknown; reverts?: unknown }

  if (!sequence_valid(sequence)) return null

  if (reverts !== null && !sequence_valid(reverts)) return null

  // Meta is writable by any page: a marker that could not have been written is ignored.
  if (reverts !== null && reverts >= sequence) return null

  const marker = { sequence, reverts: reverts as number | null }
  assert(marker.sequence >= 1, 'a marker names a revision')
  assert(marker.reverts === null || marker.reverts < marker.sequence, 'a revert is newer')
  return marker
}

// The trail written with `marker`, or null when there is none to rely on: every revision in it
// follows the one before, and it ends at the marker itself. One left by an earlier push, cut
// short or rewritten by a page fails that and is ignored whole.
export function native_trail_read(meta: unknown, marker: NativeMarker): NativeTrail | null {
  if (typeof meta !== 'object' || meta === null) return null

  const value = (meta as Record<string, unknown>)[native_trail_key]

  if (!Array.isArray(value) || value.length === 0 || value.length > native_trail_max) return null

  const trail: NativeMarker[] = []

  for (const item of value) {
    const revision = revision_read(item)
    const previous = trail[trail.length - 1]

    if (revision === null) return null

    if (previous !== undefined && revision.sequence !== previous.sequence + 1) return null

    trail.push(revision)
  }

  const last = trail[trail.length - 1]
  assert(last !== undefined, 'a trail that was read is not empty')
  assert(trail.length <= native_trail_max, 'a trail is bounded')

  if (last.sequence !== marker.sequence || last.reverts !== marker.reverts) return null

  return trail
}

// The trail the board writes with a revision: the retained revisions that lead to it without
// a break, oldest first, then the revision itself.
export function native_trail_write(retained: NativeTrail, marker: NativeMarker): NativeTrail {
  assert(sequence_valid(marker.sequence), 'a trail ends at a revision')

  const trail: NativeMarker[] = [{ sequence: marker.sequence, reverts: marker.reverts }]

  for (let i = retained.length - 1; i >= 0 && trail.length < native_trail_max; i--) {
    const revision = retained[i]
    const next = trail[0]
    assert(revision !== undefined && next !== undefined, 'both ends of the step exist')

    if (revision.sequence !== next.sequence - 1) break

    trail.unshift({ sequence: revision.sequence, reverts: revision.reverts })
  }

  assert(trail.length >= 1 && trail.length <= native_trail_max, 'a trail is bounded')
  assert(trail[trail.length - 1]?.sequence === marker.sequence, 'a trail ends at its marker')
  return trail
}

export function sequence_valid(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}
