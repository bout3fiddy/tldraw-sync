// Untrusted edit requests: everything hostile is refused with a reason before any planning.

import { expect, test } from 'bun:test'
import { TLDOCUMENT_ID } from '@tldraw/tlschema'
import { scene_record_bytes_max } from '../shared/constants'
import type { SceneRecord } from './native_room_view'
import { scene_request_parse, type SceneRequest } from './native_scene_request'

const page_id = 'page:native'

type Options = { parent?: string }

function shape(id: string, type: string, options: Options): SceneRecord {
  const parentId = options.parent ?? page_id
  return { id, typeName: 'shape', type, x: 0, y: 0, parentId, meta: {}, props: {} }
}

function geo(id: string, options: Options = {}): SceneRecord {
  return shape(id, 'geo', options)
}

function arrow(id: string, options: Options = {}): SceneRecord {
  return shape(id, 'arrow', options)
}

function binding(id: string, from_id: string, to_id: string, terminal: 'start' | 'end') {
  const props = {
    terminal,
    normalizedAnchor: { x: 0.5, y: 0.5 },
    isExact: false,
    isPrecise: false,
    snap: 'none',
  }
  return { id, typeName: 'binding', type: 'arrow', fromId: from_id, toId: to_id, meta: {}, props }
}

function adds(...records: SceneRecord[]): SceneRequest {
  return { adds: records, updates: [], deletes: [] }
}

const hostile: { name: string; value: unknown }[] = [
  { name: 'not an object', value: 'shapes' },
  { name: 'empty', value: { adds: [], updates: [], deletes: [] } },
  { name: 'missing list', value: { adds: [] } },
  {
    name: 'too many',
    value: adds(...Array.from({ length: 801 }, (_, i) => geo(`shape:new-${i}`))),
  },
  { name: 'chosen id', value: adds(geo('shape:mine')) },
  {
    name: 'page record',
    value: adds({ ...geo('shape:new-p'), id: 'page:new-p', typeName: 'page' }),
  },
  { name: 'type name lies', value: adds({ ...geo('shape:new-t'), typeName: 'binding' }) },
  { name: 'no type', value: adds({ ...geo('shape:new-t'), type: '' }) },
  { name: 'parent kind', value: adds(geo('shape:new-q', { parent: 'binding:x' })) },
  { name: 'unknown placeholder', value: adds(geo('shape:new-r', { parent: 'shape:new-none' })) },
  {
    name: 'binding to page',
    value: adds(arrow('shape:new-s'), binding('binding:new-s', 'shape:new-s', page_id, 'end')),
  },
  { name: 'duplicate', value: adds(geo('shape:new-d'), geo('shape:new-d')) },
  {
    name: 'update placeholder',
    value: {
      adds: [],
      updates: [{ record: geo('shape:new-u'), base_hash: '0'.repeat(64) }],
      deletes: [],
    },
  },
  {
    name: 'bad base hash',
    value: { adds: [], updates: [], deletes: [{ id: 'shape:x', base_hash: 'x' }] },
  },
  {
    name: 'delete document',
    value: { adds: [], updates: [], deletes: [{ id: TLDOCUMENT_ID, base_hash: '0'.repeat(64) }] },
  },
  {
    name: 'oversize',
    value: adds({ ...geo('shape:new-o'), meta: { text: 'x'.repeat(scene_record_bytes_max) } }),
  },
  {
    name: 'aggregate byte limit exceeded before the final record',
    value: adds(...Array.from({ length: 19 }, (_, i) => ({
      ...geo(`shape:new-${i}`), meta: { note: 'w'.repeat(60_000) },
    }))),
  },
  { name: 'deep', value: adds({ ...geo('shape:new-n'), meta: nested(40) }) },
  {
    name: 'proto key',
    value: adds(
      JSON.parse(
        '{"id":"shape:new-v","typeName":"shape","type":"geo",' +
          '"parentId":"page:native","__proto__":{}}',
      ),
    ),
  },
  { name: 'not finite', value: adds({ ...geo('shape:new-f'), x: Number.NaN }) },
  { name: 'not plain', value: adds({ ...geo('shape:new-g'), meta: { at: new Date(0) } }) },
]

// What the board fills in may be left out: a typeName the id names, a shape's parent, and in an
// update every field but id and type. A binding added still names both its shapes.
test('a record may leave out what the board fills in, and nothing it cannot', () => {
  const hash = '0'.repeat(64)
  const parsed = scene_request_parse({
    adds: [{ id: 'shape:new-a', type: 'geo' }],
    updates: [
      { record: { id: 'shape:kept', type: 'geo', x: 4 }, base_hash: hash },
      { record: { id: 'binding:kept', type: 'arrow', props: { isExact: true } }, base_hash: hash },
    ],
    deletes: [],
  })
  expect(parsed.ok).toBe(true)

  if (parsed.ok) {
    expect(parsed.request.adds[0]).toEqual({ id: 'shape:new-a', typeName: 'shape', type: 'geo' })
    expect(parsed.request.updates.map((u) => u.record.typeName)).toEqual(['shape', 'binding'])
  }

  const unbound = { id: 'binding:new-b', type: 'arrow', fromId: 'shape:new-a' }
  const untyped = { record: { id: 'shape:kept', x: 4 }, base_hash: hash }
  expect(scene_request_parse(adds(geo('shape:new-a'), unbound as never)).ok).toBe(false)
  expect(scene_request_parse({ adds: [], updates: [untyped], deletes: [] }).ok).toBe(false)
})

function nested(depth: number): unknown {
  let value: unknown = 'leaf'

  for (let level = 0; level < depth; level += 1) value = { value }

  return value
}

test('hostile requests are rejected before planning, with a reason', () => {
  for (const item of hostile) {
    const parsed = scene_request_parse(item.value)
    expect([item.name, parsed.ok]).toEqual([item.name, false])

    if (!parsed.ok) expect(parsed.errors.length).toBeGreaterThan(0)
  }

  expect(scene_request_parse(adds(geo('shape:new-ok'))).ok).toBe(true)

  // Just inside the bound on one record, as a long block of text is.
  const large = { ...geo('shape:new-l'), meta: { text: 'x'.repeat(scene_record_bytes_max - 1024) } }
  expect(scene_request_parse(adds(large)).ok).toBe(true)
})
