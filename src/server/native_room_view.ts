// One synchronous read of a native room, and the content hash of a record in it. Nothing a
// client sends is trusted for concurrency checks: `meta` is client-writable and forgeable, so
// an edit is guarded by the room's per-record change clock and a hash of the record's bytes.
// Any human change, including an undo or redo that restores identical bytes, moves the room
// clock, and clocks never run backwards within one room epoch.

import { createHash } from 'node:crypto'
import { assert } from '../shared/assert'

export type SceneRecord = {
  readonly id: string
  readonly typeName: string
  readonly [key: string]: unknown
}

export type RoomDocument = { readonly state: SceneRecord; readonly lastChangedClock: number }

// A synchronous read of one room. `clock` is the room's logical clock: the next push, including
// one made by `updateStore`, lands at `clock + 1`. `document_clock` is the last document change.
export type RoomView = {
  readonly room_epoch: string
  readonly clock: number
  readonly document_clock: number
  readonly documents: ReadonlyMap<string, RoomDocument>
  readonly tombstones: ReadonlyMap<string, number>
}

// The subset of sync-core's `RoomSnapshot` a view reads, as `getCurrentSnapshot()` returns.
export type RoomSnapshotLike = {
  // Rooms saved by the earlier sync library also kept a clock that presence advanced.
  readonly clock?: number
  readonly documentClock?: number
  readonly documents: readonly { readonly state: unknown; readonly lastChangedClock: number }[]
  readonly tombstones?: Readonly<Record<string, number>>
}

export type RoomViewOutcome =
  { readonly ok: true; readonly view: RoomView } | { readonly ok: false; readonly reason: string }

// Planning an edit indexes a whole room per request; this bounds that work to a few milliseconds.
export const room_records_max = 20_000
export const room_tombstones_max = 20_000
export const room_epoch_pattern = /^[A-Za-z0-9_-]{1,64}$/
export const id_namespace_pattern = /^[a-z0-9]{8,32}$/
export const record_hash_pattern = /^[0-9a-f]{64}$/
const record_id_length_max = 256

// Key order is not part of a record's meaning; sorting keys makes the hash independent of the
// path that built the record. Keys are copied onto prototype-free objects, so a `__proto__` key
// is ordinary data here.
export function record_canonical(record: SceneRecord): string {
  const json = JSON.stringify(record, (_key, value: unknown) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value

    const source = value as Record<string, unknown>
    const target = Object.create(null) as Record<string, unknown>

    for (const key of Object.keys(source).sort()) target[key] = source[key]

    return target
  })
  assert(typeof json === 'string', 'a record always serialises')
  assert(json.startsWith('{'), 'a record serialises as an object')
  return json
}

export function record_hash(record: SceneRecord): string {
  const hash = createHash('sha256').update(record_canonical(record), 'utf8').digest('hex')
  assert(record_hash_pattern.test(hash), 'a record hash is 64 lowercase hex characters')
  assert(hash.length === 64, 'sha-256 is 32 bytes')
  return hash
}

export function room_view_create(snapshot: RoomSnapshotLike, room_epoch: string): RoomViewOutcome {
  assert(room_epoch_pattern.test(room_epoch), 'the server owns a well-formed room epoch')
  assert(typeof snapshot === 'object' && snapshot !== null, 'a snapshot is an object')

  const clock = snapshot.clock ?? snapshot.documentClock
  const document_clock = snapshot.documentClock ?? clock

  if (!clock_valid(clock) || !clock_valid(document_clock)) {
    return { ok: false, reason: 'room clocks must be non-negative safe integers' }
  }

  if (document_clock > clock) return { ok: false, reason: 'document clock passes room clock' }

  if (snapshot.documents.length > room_records_max) {
    return { ok: false, reason: `the room holds more than ${room_records_max} records` }
  }

  const documents = new Map<string, RoomDocument>()

  for (const document of snapshot.documents) {
    const reason = room_document_problem(document, clock)

    if (reason !== null) return { ok: false, reason }

    const state = document.state as SceneRecord

    if (documents.has(state.id)) return { ok: false, reason: `duplicate record ${state.id}` }

    documents.set(state.id, { state, lastChangedClock: document.lastChangedClock })
  }

  const tombstones = tombstones_read(snapshot.tombstones ?? {}, clock)

  if (tombstones === null) return { ok: false, reason: 'tombstones are malformed or too many' }

  const view: RoomView = { room_epoch, clock, document_clock, documents, tombstones }
  assert(view.documents.size === snapshot.documents.length, 'every document is indexed once')
  return { ok: true, view }
}

function room_document_problem(
  document: { readonly state: unknown; readonly lastChangedClock: number },
  clock: number,
): string | null {
  assert(clock_valid(clock), 'the room clock was validated first')

  const state = document.state

  if (typeof state !== 'object' || state === null) return 'a document state is not an object'

  const record = state as { id?: unknown; typeName?: unknown }

  if (typeof record.id !== 'string' || record.id.length > record_id_length_max) {
    return 'a document id is not a bounded string'
  }

  if (typeof record.typeName !== 'string') return `document ${record.id} has no type name`

  if (!clock_valid(document.lastChangedClock) || document.lastChangedClock > clock) {
    return `document ${record.id} has an invalid change clock`
  }

  return null
}

function tombstones_read(
  tombstones: Readonly<Record<string, number>>,
  clock: number,
): ReadonlyMap<string, number> | null {
  assert(clock_valid(clock), 'the room clock was validated first')

  const ids = Object.keys(tombstones)

  if (ids.length > room_tombstones_max) return null

  const read = new Map<string, number>()

  for (const id of ids) {
    const deleted_clock = tombstones[id]

    if (deleted_clock === undefined || !clock_valid(deleted_clock)) return null

    if (deleted_clock > clock) return null

    read.set(id, deleted_clock)
  }

  assert(read.size === ids.length, 'every tombstone is read once')
  return read
}

export function clock_valid(clock: unknown): clock is number {
  return typeof clock === 'number' && Number.isSafeInteger(clock) && clock >= 0
}
