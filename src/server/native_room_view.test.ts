// A room view and the record hash: the hash is independent of key order, and a malformed
// snapshot is reported instead of indexed.

import { expect, test } from 'bun:test'
import {
  record_canonical,
  record_hash,
  room_view_create,
  type RoomSnapshotLike,
  type SceneRecord,
} from './native_room_view'

const epoch = 'room-epoch-1'

function shape(id: string, x: number): SceneRecord {
  return { id, typeName: 'shape', type: 'geo', parentId: 'page:p', x, props: { w: 1 } }
}

test('a record hash ignores key order and treats __proto__ as data', () => {
  const a = { id: 'shape:a', typeName: 'shape', x: 1, props: { b: 2, a: 1 } }
  const b = { props: { a: 1, b: 2 }, x: 1, typeName: 'shape', id: 'shape:a' }
  expect(record_hash(a)).toBe(record_hash(b))
  expect(record_hash(a)).not.toBe(record_hash({ ...a, x: 2 }))

  const hostile = JSON.parse('{"id":"shape:h","typeName":"shape","__proto__":{"x":1}}')
  expect(record_canonical(hostile)).toContain('"__proto__"')
  expect(({} as Record<string, unknown>)['x']).toBeUndefined()
})

test('malformed room snapshots are reported, not indexed', () => {
  const record = shape('shape:a', 1)
  const snapshots: RoomSnapshotLike[] = [
    { clock: -1, documents: [] },
    { clock: 2, documentClock: 3, documents: [] },
    { clock: 2, documents: [{ state: null, lastChangedClock: 1 }] },
    { clock: 2, documents: [{ state: { id: 7, typeName: 'shape' }, lastChangedClock: 1 }] },
    { clock: 2, documents: [{ state: record, lastChangedClock: 3 }] },
    {
      clock: 2,
      documents: [
        { state: record, lastChangedClock: 1 },
        { state: record, lastChangedClock: 2 },
      ],
    },
    { clock: 2, documents: [], tombstones: { 'shape:x': 5 } },
  ]

  for (const snapshot of snapshots) expect(room_view_create(snapshot, epoch).ok).toBe(false)

  const valid = room_view_create(
    { clock: 2, documents: [{ state: record, lastChangedClock: 1 }] },
    epoch,
  )
  expect(valid.ok).toBe(true)
})
