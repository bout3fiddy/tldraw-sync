import { expect, test } from 'bun:test'
import {
  selection_bytes_max,
  selection_count_max,
  selection_read,
  selection_valid,
} from './chat_selection'

test('selection limits count distinct shape IDs and actual UTF-8 record bytes', () => {
  const ids = Array.from({ length: selection_count_max }, (_, i) => `shape:${i}`)
  const selection = { session: 'default', ids, hash: 'f'.repeat(16) }
  expect(selection_valid(selection)).toBe(true)
  expect(selection_valid({ ...selection, ids: [...ids, 'shape:another'] })).toBe(false)

  const records = ids.map((id) => ({ id, typeName: 'shape', type: 'text', text: '筆' }))
  const chosen = new Map(records.map((record) => [record.id, record]))
  const first = records[0]!
  first.text += 'a'.repeat(selection_bytes_max - Buffer.byteLength(JSON.stringify(records)))
  const read = () => selection_read(ids, (id) => chosen.get(id))
  expect(read()).toEqual(records)
  first.text += 'x'
  expect(read()).toBe('selection_too_large')
})
