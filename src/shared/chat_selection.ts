import { assert } from './assert'
import { board_id_pattern } from './board_session'
import { document_hash_pattern } from './constants'
import { document_hash, type DocumentRecord } from './document_hash'

// Leave room for a full note and the delivery envelope in one existing 32 KiB stream frame.
export const selection_count_max = 16
export const selection_bytes_max = 12 * 1024
const encoder = new TextEncoder()
export const selection_too_large = 'Selection exceeds 12 KiB. Attach fewer or smaller shapes.'
export type Selection = { session: string; ids: string[]; hash: string }
const id_valid = (id: unknown) => typeof id === 'string' && /^shape:[\w.-]{1,128}$/.test(id)

export function selection_valid(value: unknown): value is Selection {
  const s = value as Partial<Selection> | null
  return (
    !!s &&
    Object.keys(s).length === 3 &&
    typeof s.session === 'string' &&
    board_id_pattern.test(s.session) &&
    typeof s.hash === 'string' &&
    document_hash_pattern.test(s.hash) &&
    Array.isArray(s.ids) &&
    s.ids.length > 0 &&
    s.ids.length <= selection_count_max &&
    s.ids.every(id_valid) &&
    new Set(s.ids).size === s.ids.length
  )
}

export function selection_equal(a?: Selection, b?: Selection): boolean {
  if (!a || !b) return a === b

  return (
    a.session === b.session &&
    a.hash === b.hash &&
    a.ids.length === b.ids.length &&
    a.ids.every((id, i) => id === b.ids[i])
  )
}

// Size each record before retaining the next. Do not chase parents, bindings, or assets.
export function selection_read(
  ids: readonly string[],
  read: (id: string) => DocumentRecord | void,
) {
  assert(ids.length > 0 && ids.length <= selection_count_max, 'only a bounded selection is read')
  const records: DocumentRecord[] = []
  let bytes = 2

  for (const id of ids) {
    const record = read(id)

    if (record?.typeName !== 'shape' || record.id !== id) return 'stale_selection'

    let json

    try {
      json = JSON.stringify(record)
    } catch (error) {
      if (error instanceof RangeError) return 'selection_too_large'

      throw error
    }

    if (json.length > selection_bytes_max) return 'selection_too_large'

    bytes += encoder.encode(json).length + Number(records.length > 0)

    if (bytes > selection_bytes_max) return 'selection_too_large'

    records.push(record)
  }

  assert(records.length === ids.length, 'selection reads are all or nothing')
  assert(bytes <= selection_bytes_max, 'the selected records fit their transport budget')
  return records
}

// Applied to recovered journals and both delivery transports. A partial selection is not a send.
export function selection_delivery_valid(
  selection: Selection | undefined,
  shapes: unknown,
  include_sketch?: boolean,
  session?: string,
): boolean {
  if (selection === undefined) return shapes === undefined

  if (!selection_valid(selection) || include_sketch !== false) return false

  if (session !== undefined && selection.session !== session) return false

  if (!Array.isArray(shapes) || shapes.length !== selection.ids.length) return false

  let index = 0

  try {
    const records = selection_read(selection.ids, () => shapes[index++])
    return typeof records !== 'string' && document_hash(records) === selection.hash
  } catch (error) {

    // Deeply nested JSON from a damaged peer may exceed the serializer's stack.
    if (error instanceof RangeError) return false

    throw error
  }
}
