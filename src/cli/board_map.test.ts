import { expect, test } from 'bun:test'
import { box_of, brief_text, page_items, regions_heading, type SceneRecord } from './board_context'
import { area_text, regions_max, regions_of, type MapItem } from './board_map'
import { scene_part, type SceneRead } from './native_commands'
import { map_find, page_map } from './whiteboard_map'

const item = (id: string, x: number, y: number, w = 100, h = 100, connector = false): MapItem => ({
  id,
  box: { x, y, w, h },
  words: id,
  connector,
})
const page: SceneRecord = { id: 'page:a', typeName: 'page', name: 'Plan' }
const geo = (id: string, x: number, y: number, text = '', w = 100, h = 60): SceneRecord => ({
  id: `shape:${id}`,
  typeName: 'shape',
  type: 'geo',
  parentId: 'page:a',
  x,
  y,
  props: { w, h, text },
})

// tldraw's agent kit made a hundred regions of this (tldraw/tldraw#10972): it joined a box only
// when it lay inside another.
test('a hundred boxes side by side, twenty units apart, are one region', () => {
  const grid = Array.from({ length: 100 }, (_, n) =>
    item(`s${n}`, (n % 10) * 120, Math.floor(n / 10) * 120),
  )
  const regions = regions_of(grid)
  expect(regions.length).toBe(1)
  expect(regions[0]!.ids.length).toBe(100)
  expect(regions[0]!.box).toEqual({ x: 0, y: 0, w: 1180, h: 1180 })
})

test('groups far apart stay apart, in any order given, and a shape between two joins them', () => {
  const left = [item('a', 0, 0), item('b', 120, 0)]
  const right = [item('c', 1000, 0), item('d', 1120, 0)]
  const areas = (items: MapItem[]) => regions_of(items).map((region) => area_text(region.box))
  expect(areas([...left, ...right])).toEqual(['0,0,220,100', '1000,0,220,100'])
  expect(areas([right[1]!, left[0]!, right[0]!, left[1]!])).toEqual(areas([...left, ...right]))
  expect(areas([...left, ...right, item('bridge', 300, 0, 620, 100)])).toEqual(['0,0,1220,100'])
})

test('an arrow between two regions joins neither and is counted with the nearer', () => {
  const regions = regions_of([
    item('a', 0, 0),
    item('b', 1000, 0),
    item('arrow', 110, 40, 700, 1, true),
  ])
  expect(regions.map((region) => region.ids)).toEqual([['a', 'arrow'], ['b']])
  expect(regions[0]!.box.w).toBe(100)
})

test('a page of many scattered shapes is mapped in few regions, each shape in one', () => {
  const scattered = Array.from({ length: 400 }, (_, n) =>
    item(`s${n}`, (n % 20) * 300, Math.floor(n / 20) * 300),
  )
  const regions = regions_of(scattered)
  expect(regions.length).toBeLessThanOrEqual(regions_max)
  expect(regions.flatMap((region) => region.ids).sort()).toEqual(
    scattered.map(({ id }) => id).sort(),
  )
})

test('a lone label inside a wide drawing is part of it', () => {
  const frame = [
    item('top', 0, 0, 2000, 50),
    item('side', 0, 0, 50, 2000),
    item('foot', 0, 1950, 2000, 50),
  ]
  expect(regions_of([...frame, item('label', 1000, 1000)]).length).toBe(1)
})

test('a box is where the shape is drawn: within its frame, turned, or a stroke of points', () => {
  const frame: SceneRecord = {
    id: 'shape:f',
    typeName: 'shape',
    type: 'frame',
    parentId: 'page:a',
    x: 500,
    y: 500,
    props: { w: 400, h: 400 },
  }
  const inside = { ...geo('in', 10, 20), parentId: 'shape:f' }
  const turned = { ...geo('t', 0, 0, '', 100, 50), rotation: Math.PI / 2 }
  const stroke: SceneRecord = {
    id: 'shape:d',
    typeName: 'shape',
    type: 'draw',
    parentId: 'page:a',
    x: 10,
    y: 10,
    props: {
      scale: 2,
      scaleX: 2,
      scaleY: 2,
      segments: [
        {
          points: [
            { x: 0, y: 0 },
            { x: 30, y: -5 },
            { x: 10, y: 40 },
          ],
        },
      ],
    },
  }
  const by_id = new Map([frame, inside, turned, stroke].map((record) => [record.id, record]))
  expect(box_of(inside, by_id)).toEqual({ x: 510, y: 520, w: 100, h: 60 })
  const box = box_of(turned, by_id)!
  expect([box.x, box.y, box.w, box.h].map(Math.round)).toEqual([-50, 0, 50, 100])
  expect(box_of(stroke, by_id)).toEqual({ x: 10, y: 0, w: 60, h: 90 })
  expect(box_of({ id: 'shape:g', typeName: 'shape', type: 'group' }, by_id)).toBeNull()
})

const records = [
  page,
  geo('title', 0, 0, 'Who does what'),
  geo('desk', 120, 0, 'Desk'),
  geo('bars', 0, 2000, 'Measured: seconds you wait'),
  geo('scale', 120, 2000, 'A music scale'),
  { id: 'page:b', typeName: 'page', name: 'Other' },
  { ...geo('else', 0, 0, 'music elsewhere'), parentId: 'page:b' },
]

test('the brief says where each region of a page is, with its words', () => {
  const text = brief_text({ board: 'Mechanics', records, agents: [], chat: [] }, new Date(0))
  expect(text).toContain(regions_heading)
  expect(text).toContain('- 0,0,220,60 (2): Who does what · Desk')
  expect(text).toContain('- 0,2000,220,60 (2): Measured: seconds you wait · A music scale')
})

test('the map gives every region, and find says where words are, on which page', () => {
  expect(page_map(records, page).regions).toEqual([
    { area: '0,0,220,60', shapes: 2, words: ['Who does what', 'Desk'] },
    { area: '0,2000,220,60', shapes: 2, words: ['Measured: seconds you wait', 'A music scale'] },
  ])
  const pages = records.filter((record) => record.typeName === 'page')
  expect(map_find(records, pages, 'SCALE music')).toEqual([
    {
      page: 'page:a',
      id: 'shape:scale',
      area: '120,2000,100,60',
      region: '0,2000,220,60',
      words: 'A music scale',
    },
  ])
  expect(map_find(records, pages, 'music').map((found) => found.page)).toEqual(['page:a', 'page:b'])
  expect(map_find(records, pages, 'nowhere')).toEqual([])
})

test('an area of the scene is its shapes, their bindings and hashes, and nothing else', () => {
  const arrow: SceneRecord = {
    id: 'shape:arrow',
    typeName: 'shape',
    type: 'arrow',
    parentId: 'page:a',
    x: 50,
    y: 30,
    props: { start: { x: 0, y: 0 }, end: { x: 100, y: 0 } },
  }
  const bound = { id: 'binding:in', typeName: 'binding', fromId: 'shape:arrow', toId: 'shape:desk' }
  const out = { id: 'binding:out', typeName: 'binding', fromId: 'shape:arrow', toId: 'shape:bars' }
  const all = [...records, arrow, bound, out] as SceneRecord[]
  const whole: SceneRead = {
    session: 's',
    base_sequence: 3,
    view_controls: null,
    records: all,
    hashes: Object.fromEntries(all.map(({ id }) => [id, `hash of ${id}`])),
  }
  const part = scene_part(whole, '0,0,300,100', 'page:a') as SceneRead
  expect(part.records.map(({ id }) => id).sort()).toEqual([
    'binding:in',
    'page:a',
    'shape:arrow',
    'shape:desk',
    'shape:title',
  ])
  expect(Object.keys(part.hashes).sort()).toEqual(part.records.map(({ id }) => id).sort())
  expect(part.base_sequence).toBe(3)
  expect(scene_part(whole, '0,0,300,100')).toMatchObject({ code: 'usage_error' })
  expect(scene_part(whole, '0,0,0,100', 'page:a')).toMatchObject({ code: 'usage_error' })
  expect(page_items(all, 'page:b').length).toBe(1)
})
