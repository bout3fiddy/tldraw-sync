import { assert } from '../shared/assert'
import { member_id_valid } from '../shared/board_member'
import { board_id_pattern } from '../shared/board_session'
import { credential_pattern } from '../shared/whiteboard'
import { wake_receiver_valid } from '../shared/wake'
import { envelope_decode, envelope_encode, StorageError, type Disk } from './storage'

// Four independent receivers, each with one attempt, one timer and one bounded output stream.
export const wake_slots = 4

// Saturating exponent: one second to 32 seconds, no lifetime retry counter.
export const tries_max = 6
export type WakeRecord = {
  member?: string
  session: string
  scope: string
  receiver: string
  attempt: string | null
  tries: number
  last_success_ms: number | null
  last_error: string | null
}

export const wake_lane = (r: Pick<WakeRecord, 'session' | 'member'>) =>
  `${r.session}:${r.member ?? 'initial'}`

const damaged = () => new StorageError('Invalid private wake registry. Restore it before serving.')
const event_id = /^[0-9a-f-]{36}$/
const not_started = /^not_started:(unavailable|endpoint)$/
const uncertain = /^uncertain:(transport|output|restart)$/
const valid_time = (ms: number | null) => ms === null || (Number.isSafeInteger(ms) && ms >= 0)

const valid = (r: WakeRecord) =>
  r &&
  typeof r === 'object' &&
  Object.keys(r).length === (r.member === undefined ? 7 : 8) &&
  (r.member === undefined || member_id_valid(r.member)) &&
  typeof r.session === 'string' &&
  board_id_pattern.test(r.session) &&
  typeof r.scope === 'string' &&
  credential_pattern.test(r.scope) &&
  wake_receiver_valid(r.receiver) &&
  (r.attempt === null || (typeof r.attempt === 'string' && event_id.test(r.attempt))) &&
  Number.isInteger(r.tries) &&
  r.tries >= 0 &&
  r.tries <= tries_max &&
  valid_time(r.last_success_ms) &&
  (r.last_error === null ||
    (typeof r.last_error === 'string' &&
      (r.attempt ? uncertain.test(r.last_error) : not_started.test(r.last_error)))) &&
  (r.last_error !== 'not_started:unavailable' || r.tries > 0)

const legacy_thread = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const legacy_error = /^not_started:(input|busy|cancelled|isolation|spawn|cleanup)$/
const legacy_uncertain = /^uncertain:(cancelled|timeout|output|exit|cleanup|restart)$/
const legacy_record = (record: Omit<WakeRecord, 'receiver'> & { thread?: unknown }) => {
  if (!record || typeof record.thread !== 'string' || !legacy_thread.test(record.thread)) {
    return false
  }

  const { thread: _, last_error, ...fields } = record
  return (
    !('receiver' in fields) &&
    valid({ ...fields, receiver: 'retired', last_error: null }) &&
    fields.tries <= 3 &&
    (last_error === null
      ? fields.tries < 3
      : typeof last_error === 'string' &&
        (fields.attempt ? legacy_uncertain : legacy_error).test(last_error))
  )
}

export function wake_read(disk: Disk): WakeRecord[] {
  const bytes = disk.read('wake.registry')

  if (!bytes) return []

  const decoded = envelope_decode(bytes, 'wake')

  if (!decoded.ok || bytes.length > 8192) throw damaged()

  assert(bytes.length <= 8192, 'the registry is read within its startup bound')

  let records

  try {
    records = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload))
  } catch {
    throw damaged()
  }

  if (!Array.isArray(records) || records.length > wake_slots) throw damaged()

  // Never interpret an old thread as a socket name. The retired production adapter did not
  // dispatch. Leave the ordinary journal intact, including previously exposed queued requests.
  if (records.length && records.every(legacy_record)) {
    wake_save(disk, [])
    return []
  }

  if (!records.every(valid)) throw damaged()

  if (new Set(records.map(wake_lane)).size !== records.length) throw damaged()

  if (new Set(records.map((r) => r.receiver)).size !== records.length) throw damaged()

  assert(records.length <= wake_slots, 'read registrations fit the dispatch budget')
  return records
}

export function wake_save(disk: Disk, records: WakeRecord[]) {
  assert(records.length <= wake_slots, 'registrations fit the dispatch budget')
  assert(records.every(valid), 'only replayable attempt fences can reach disk')
  assert(new Set(records.map(wake_lane)).size === records.length, 'one receiver per member')
  assert(new Set(records.map((r) => r.receiver)).size === records.length, 'one board per receiver')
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
