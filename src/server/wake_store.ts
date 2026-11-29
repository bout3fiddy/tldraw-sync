import { assert } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import { credential_pattern } from '../shared/whiteboard'
import { wake_thread_valid } from '../shared/wake'
import { envelope_decode, envelope_encode, StorageError, type Disk } from './storage'

// Four independent receivers, each with one attempt, one timer and one bounded output stream.
export const wake_slots = 4
export const tries_max = 3
export type WakeRecord = {
  session: string
  scope: string
  thread: string
  attempt: string | null
  tries: number
  last_success_ms: number | null
  last_error: string | null
}

const damaged = () => new StorageError('Invalid private wake registry. Restore it before serving.')
const event_id = /^[0-9a-f-]{36}$/
const not_started = /^not_started:(input|busy|cancelled|isolation|spawn|cleanup)$/
const uncertain = /^uncertain:(cancelled|timeout|output|exit|cleanup|restart)$/
const valid_time = (ms: number | null) => ms === null || (Number.isSafeInteger(ms) && ms >= 0)

const valid = (r: WakeRecord) =>
  r &&
  typeof r === 'object' &&
  Object.keys(r).length === 7 &&
  typeof r.session === 'string' &&
  board_id_pattern.test(r.session) &&
  typeof r.scope === 'string' &&
  credential_pattern.test(r.scope) &&
  wake_thread_valid(r.thread) &&
  (r.attempt === null || (typeof r.attempt === 'string' && event_id.test(r.attempt))) &&
  Number.isInteger(r.tries) &&
  r.tries >= 0 &&
  r.tries <= tries_max &&
  valid_time(r.last_success_ms) &&
  (r.last_error === null ||
    (typeof r.last_error === 'string' &&
      (r.attempt ? uncertain.test(r.last_error) : not_started.test(r.last_error)))) &&
  (r.last_error !== null || r.tries < tries_max)

export function wake_read(disk: Disk): WakeRecord[] {
  const bytes = disk.read('wake.registry')

  if (!bytes) return []

  const decoded = envelope_decode(bytes, 'wake')

  if (!decoded.ok || bytes.length > 8192) throw damaged()

  let records

  try {
    records = JSON.parse(new TextDecoder().decode(decoded.envelope.payload))
  } catch {
    throw damaged()
  }

  if (!Array.isArray(records) || records.length > wake_slots || !records.every(valid)) {
    throw damaged()
  }

  if (new Set(records.map((r) => r.session)).size !== records.length) throw damaged()

  if (new Set(records.map((r) => r.thread)).size !== records.length) throw damaged()

  return records
}

export function wake_save(disk: Disk, records: WakeRecord[]) {
  assert(records.length <= wake_slots, 'registrations fit the dispatch budget')
  assert(records.every(valid), 'only replayable attempt fences can reach disk')
  assert(new Set(records.map((r) => r.session)).size === records.length, 'one receiver per board')
  assert(new Set(records.map((r) => r.thread)).size === records.length, 'one board per receiver')
  const payload = Buffer.from(JSON.stringify(records))
  const bytes = envelope_encode({ kind: 'wake', label: '-', payload })
  assert(bytes.length <= 8192, 'registry fits its bounded startup read')
  let committed = false

  try {
    disk.write_atomic('wake.registry', bytes)
    committed = true
  } finally {

    // A write error after rename cannot be treated as a rollback in the running daemon.
    let saved

    try {
      saved = disk.read('wake.registry')
    } catch {
      assert(false, 'cannot determine durable wake authority; restart required')
    }

    assert(committed === (!!saved && bytes_equal(bytes, saved)), 'ambiguous wake commit; restart')
  }
}

const bytes_equal = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(b)
