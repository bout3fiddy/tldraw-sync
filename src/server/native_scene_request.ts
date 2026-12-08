// The shape of one agent edit request on the native shared scene, and the parser that turns
// untrusted input into it. `native_edit_revision.ts` plans and applies what is parsed here.

import { assert } from '../shared/assert'
import { scene_record_bytes_max } from '../shared/constants'
import { page_name_clean, page_name_length_max } from '../shared/page_name'
import {
  record_canonical,
  record_hash_pattern,
  type RoomSnapshotLike,
  type SceneRecord,
} from './native_room_view'

import { controls_edit_read, type ControlsEdit } from './native_view_edit'

export type SceneUpdate = { readonly record: SceneRecord; readonly base_hash: string }
export type SceneDelete = { readonly id: string; readonly base_hash: string }

// Additions use placeholder ids, `shape:new-<key>`, `binding:new-<key>` or `page:new-<key>`,
// which other records in the same request may reference: a shape may be put on a page added
// with it. Updates and deletes name a record and the hash of the version the agent read, as
// returned by `record_hash`. A page is added and named, or renamed, but never deleted by an edit:
// one the agent made goes again only when the person takes the edit back.
//
// A record may leave out what the board can fill in (`native_edit_fill.ts`): its typeName, which
// its id names; a shape's parentId; a page's place among the pages; and, in an update, every
// field it keeps. A binding added names both its shapes, and a page added its name.
export type SceneRequest = {
  readonly view_controls?: ControlsEdit
  readonly adds: readonly SceneRecord[]
  readonly updates: readonly SceneUpdate[]
  readonly deletes: readonly SceneDelete[]
}

export type SceneRequestParse =
  | { readonly ok: true; readonly request: SceneRequest }
  | { readonly ok: false; readonly errors: readonly string[] }

// One request is at most the 800 shapes a unified proposal may hold, within its 1 MiB.
export const scene_operations_max = 800
const scene_request_bytes_max = 1024 * 1024
const record_depth_max = 32
const record_values_max = 20_000
const request_errors_max = 16
const placeholder_pattern = /^(shape|binding|page):new-[A-Za-z0-9_-]{1,64}$/
const record_type_pattern = /^[A-Za-z0-9_-]{1,64}$/
const record_id_length_max = 256

assert(scene_record_bytes_max <= scene_request_bytes_max, 'one record fits in a request')

// Validates untrusted input completely before any planning. Records are checked only for what
// the planner reads; the room validates every record against its schema and refuses the whole
// push if one fails.
export function scene_request_parse(value: unknown): SceneRequestParse {
  const errors: string[] = []

  if (typeof value !== 'object' || value === null) return { ok: false, errors: ['not an object'] }

  const input = value as Record<string, unknown>
  const { adds, updates, deletes } = input

  if (!Array.isArray(adds) || !Array.isArray(updates) || !Array.isArray(deletes)) {
    return { ok: false, errors: ['adds, updates and deletes must be arrays'] }
  }

  const controls =
    input.view_controls === undefined ? undefined : controls_edit_read(input.view_controls)

  if (typeof controls === 'string') return { ok: false, errors: [controls] }

  const records_count = adds.length + updates.length + deletes.length
  const operations_count = records_count + Number(controls !== undefined)

  if (operations_count === 0 || operations_count > scene_operations_max) {
    return { ok: false, errors: [`operations must number 1 to ${scene_operations_max}`] }
  }

  const bytes = controls === undefined ? 0 : Buffer.byteLength(JSON.stringify(controls))
  assert(bytes <= scene_record_bytes_max, 'the metadata budget leaves room for the CAS token')
  const reading: Reading = { errors, bytes, ids: new Set(), placeholders: new Set() }
  const request: SceneRequest = {
    ...(controls && { view_controls: controls }),
    adds: adds_read(reading, adds as unknown[]),
    updates: updates_read(reading, updates as unknown[]),
    deletes: deletes_read(reading, deletes as unknown[]),
  }
  references_validate(reading, request)

  if (errors.length > 0) return { ok: false, errors }

  assert(reading.bytes <= scene_request_bytes_max, 'the request is within its byte bound')
  assert(reading.ids.size === records_count, 'every operation names a distinct record')
  return { ok: true, request }
}

type Reading = {
  readonly errors: string[]
  bytes: number
  readonly ids: Set<string>
  readonly placeholders: Set<string>
}

function error_add(reading: Reading, message: string): void {
  assert(message.length > 0, 'an error says what is wrong')
  assert(reading.errors.length <= request_errors_max, 'errors are bounded')

  if (reading.errors.length < request_errors_max) reading.errors.push(message)
}

function id_claim(reading: Reading, id: string): boolean {
  assert(id.length > 0, 'a claimed id is not empty')
  assert(reading.ids.size <= scene_operations_max, 'claimed ids are bounded')

  if (reading.ids.has(id)) {
    error_add(reading, `${id} appears more than once`)
    return false
  }

  reading.ids.add(id)
  return true
}

function adds_read(reading: Reading, items: unknown[]): SceneRecord[] {
  assert(items.length <= scene_operations_max, 'adds are bounded')

  const records: SceneRecord[] = []

  for (const item of items) {
    const record = record_read(reading, item, false)

    if (record === null) continue

    if (!placeholder_pattern.test(record.id)) {
      error_add(reading, `added ${record.id} must use a placeholder id like shape:new-key`)
      continue
    }

    if (!id_claim(reading, record.id)) continue

    reading.placeholders.add(record.id)
    records.push(record)
  }

  assert(records.length <= items.length, 'each add yields at most one record')
  return records
}

function updates_read(reading: Reading, items: unknown[]): SceneUpdate[] {
  assert(items.length <= scene_operations_max, 'updates are bounded')

  const updates: SceneUpdate[] = []

  for (const [n, item] of items.entries()) {
    const update = item as { record?: unknown; base_hash?: unknown } | null

    if (typeof update !== 'object' || update === null || !hash_valid(update.base_hash)) {
      const which = `update ${n + 1}${named((update?.record as Named)?.id)}`
      error_add(reading, `${which} needs a record and a base_hash`)
      continue
    }

    const record = record_read(reading, update.record, true)

    if (record === null) continue

    if (placeholder_pattern.test(record.id)) {
      error_add(reading, `updated ${record.id} cannot use a placeholder id`)
      continue
    }

    if (id_claim(reading, record.id)) updates.push({ record, base_hash: update.base_hash })
  }

  assert(updates.length <= items.length, 'each update yields at most one update')
  return updates
}

function deletes_read(reading: Reading, items: unknown[]): SceneDelete[] {
  assert(items.length <= scene_operations_max, 'deletes are bounded')

  const deletes: SceneDelete[] = []

  for (const [n, item] of items.entries()) {
    const removal = item as { id?: unknown; base_hash?: unknown } | null

    if (typeof removal !== 'object' || removal === null || !hash_valid(removal.base_hash)) {
      error_add(reading, `delete ${n + 1}${named(removal?.id)} needs an id and a base_hash`)
      continue
    }

    const id = removal.id

    if (!record_id_valid(id) || placeholder_pattern.test(id) || id.startsWith('page:')) {
      error_add(reading, 'a deleted id must name an existing shape or binding')
      continue
    }

    if (id_claim(reading, id)) deletes.push({ id, base_hash: removal.base_hash })
  }

  assert(deletes.length <= items.length, 'each delete yields at most one delete')
  return deletes
}

// Which update or delete is wrong, by its place in its list and the id it gives, so the agent
// can find it in a long edit.
type Named = { id?: unknown } | null | undefined
const named = (id: unknown) => (typeof id === 'string' ? ` (${id.slice(0, 80)})` : '')

function hash_valid(value: unknown): value is string {
  return typeof value === 'string' && record_hash_pattern.test(value)
}

function record_id_valid(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > record_id_length_max) return false

  return value.startsWith('shape:') || value.startsWith('binding:') || value.startsWith('page:')
}

// `partial` is an update's record, which names only the fields it changes.
function record_read(reading: Reading, value: unknown, partial: boolean): SceneRecord | null {
  assert(reading.bytes <= scene_request_bytes_max, 'bytes read so far are bounded')

  const structure = value_structure_problem(value)

  if (structure !== null) {
    error_add(reading, structure)
    return null
  }

  const record = value as { id?: unknown; typeName?: unknown; type?: unknown }

  if (!record_id_valid(record.id)) {
    error_add(reading, 'a record id must start with shape:, binding: or page:')
    return null
  }

  const id = record.id
  const type_name = id.slice(0, id.indexOf(':'))

  if (record.typeName !== undefined && record.typeName !== type_name) {
    error_add(reading, `${id} must have the typeName its id names`)
    return null
  }

  // A page has no type: it is only a page.
  const typed = typeof record.type === 'string' && record_type_pattern.test(record.type)

  if (type_name === 'page' ? record.type !== undefined : !typed) {
    const wrong = type_name === 'page' ? 'is a page: it has no type' : 'must have a type'
    error_add(reading, `${id} ${wrong}`)
    return null
  }

  const named = { ...(value as SceneRecord), typeName: type_name }
  const problem = record_fields_problem(named, partial)

  if (problem !== null) {
    error_add(reading, problem)
    return null
  }

  assert(['shape', 'binding', 'page'].includes(named.typeName), 'a scene record')
  return record_measured(reading, named)
}

function record_measured(reading: Reading, record: SceneRecord): SceneRecord | null {
  assert(record_id_valid(record.id), 'the id was validated first')

  const bytes = Buffer.byteLength(record_canonical(record), 'utf8')

  if (bytes > scene_record_bytes_max) {
    error_add(reading, `${record.id} is larger than ${scene_record_bytes_max} bytes`)
    return null
  }

  if (reading.bytes + bytes > scene_request_bytes_max) {
    error_add(reading, `the request is larger than ${scene_request_bytes_max} bytes`)
    return null
  }

  reading.bytes += bytes
  assert(bytes > 0, 'a record has bytes')
  return record
}

// A shape may leave its parent out, and an update its endpoints or a page's name; what is given
// must be valid.
function record_fields_problem(record: SceneRecord, partial: boolean): string | null {
  assert(['shape', 'binding', 'page'].includes(record.typeName), 'type name was checked')

  if (record.typeName === 'page') {
    const name = record['name']

    if (partial && name === undefined) return null

    if (typeof name === 'string' && page_name_clean(name) === name) return null

    return `${record.id} must have a name of one line, 1 to ${page_name_length_max} characters`
  }

  if (record.typeName === 'shape') {
    const parent_id = record['parentId']

    if (parent_id === undefined) return null

    const valid = typeof parent_id === 'string' && parent_id.length <= record_id_length_max

    if (!valid || !(parent_id.startsWith('shape:') || parent_id.startsWith('page:'))) {
      return `${record.id} must have a page or shape parentId`
    }

    return null
  }

  for (const endpoint of [record['fromId'], record['toId']]) {
    if (partial && endpoint === undefined) continue

    if (typeof endpoint !== 'string' || !endpoint.startsWith('shape:')) {
      return `${record.id} must bind shapes by fromId and toId`
    }

    if (endpoint.length > record_id_length_max) return `${record.id} has an overlong endpoint`
  }

  assert(record.typeName === 'binding', 'only bindings reach here')
  return null
}

// JSON data only, bounded in depth and size, without `__proto__` keys; checked with an explicit
// stack so a hostile nesting cannot exhaust the call stack in serialisation.
function value_structure_problem(value: unknown): string | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return 'a record must be an object'
  }

  const pending: { value: unknown; depth: number }[] = [{ value, depth: 0 }]
  let values_count = 0

  while (pending.length > 0) {
    const item = pending.pop()
    assert(item !== undefined, 'the stack is not empty')
    values_count += 1

    if (values_count > record_values_max) return 'a record holds too many values'

    if (item.depth > record_depth_max) return 'a record is nested too deeply'

    const problem = value_scalar_problem(item.value)

    if (problem !== null) return problem

    if (typeof item.value !== 'object' || item.value === null) continue

    for (const [key, child] of Object.entries(item.value)) {
      if (key === '__proto__') return 'a record may not hold a __proto__ key'

      pending.push({ value: child, depth: item.depth + 1 })
    }
  }

  assert(values_count >= 1, 'the record itself was visited')
  return null
}

function value_scalar_problem(value: unknown): string | null {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return null

  if (typeof value === 'number') return Number.isFinite(value) ? null : 'a number is not finite'

  if (typeof value !== 'object') return 'a record holds a value JSON cannot carry'

  const prototype = Object.getPrototypeOf(value) as unknown
  const plain = Array.isArray(value) || prototype === Object.prototype || prototype === null
  return plain ? null : 'a record holds a non-plain object'
}

// A placeholder-shaped reference must name an add in this request, of the right kind.
function references_validate(reading: Reading, request: SceneRequest): void {
  assert(reading.placeholders.size === request.adds.length, 'every add has a placeholder')

  const records = [...request.adds, ...request.updates.map((update) => update.record)]

  for (const record of records) {
    for (const reference of record_references(record)) {
      if (!placeholder_pattern.test(reference)) continue

      // Only a shape is put on a page; a binding binds shapes.
      const kind = reference.startsWith('shape:') ||
        (record.typeName === 'shape' && reference.startsWith('page:'))

      if (!kind || !reading.placeholders.has(reference)) {
        error_add(reading, `${record.id} references ${reference}, which this request does not add`)
      }
    }
  }

  assert(records.length <= scene_operations_max, 'references checked are bounded')
}

// The fields in which a record names another: a page names none.
export const record_reference_fields: Readonly<Record<string, readonly string[]>> = {
  shape: ['parentId'],
  binding: ['fromId', 'toId'],
}

function record_references(record: SceneRecord): string[] {
  assert(['shape', 'binding', 'page'].includes(record.typeName), 'a scene record')

  const fields = record_reference_fields[record.typeName] ?? []
  const references: string[] = []

  for (const field of fields) {
    const reference = record[field]

    if (typeof reference === 'string') references.push(reference)
    else assert(reference === undefined, 'a parsed reference is a string or left out')
  }

  assert(references.length <= fields.length, 'a record has at most its own references')
  return references
}

// The store `updateStore` hands its updater. `R` is the room's record type; the room validates
// each put against its schema and refuses the whole push when one fails.
export type SceneStore<R> = {
  get(id: string): R | null
  put(record: R): void
  delete(id: string): void
}

// The room surface a write needs; `TLSocketRoom` provides it. Calls must be serialized by the
// caller: `updateStore` snapshots the room when called, so overlapping writes lose each other.
export type SceneRoom<R> = {
  getCurrentDocumentClock(): number
  getCurrentSnapshot(): RoomSnapshotLike
  updateStore(updater: (store: SceneStore<R>) => void): Promise<void>
}
