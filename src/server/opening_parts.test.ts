// A board's opening message split into what the view at rest shows and batches of the rest.
// Whatever the drawing, the parts together are the message; the first part shows the view at
// rest and holds every bound arrow; and no part holds a shape without the whole of its
// groups, or one end of a binding without the other. So nothing a page can do to what it
// holds reaches a record it has yet to receive.

import { expect, test } from 'bun:test'
import { Prng } from '../simulation/prng'
import {
  batch_records,
  opening_parts,
  opening_split as open_split,
  type DiffOp,
  type OpenDiff,
} from './opening_parts'

const controls = [
  {
    id: 'season',
    kind: 'choice',
    label: 'Season',
    options: [
      { value: 'summer', label: 'Summer' },
      { value: 'winter', label: 'Winter' },
    ],
  },
]
const winter = {
  view: { visible_when: [{ control: 'season', values: ['winter'] }] },
}
const summer = {
  view: { visible_when: [{ control: 'season', values: ['summer'] }] },
}
const document = {
  id: 'document:document',
  typeName: 'document',
  meta: { view_controls: controls },
}
const page = { id: 'page:page', typeName: 'page' }

type Fields = { parent?: string; index?: string; meta?: object; type?: string }

const shape = (
  id: string,
  { parent = 'page:page', index = 'a1', meta = {}, type = 'geo' }: Fields,
) => [
  `shape:${id}`,
  [
    'put',
    {
      id: `shape:${id}`,
      typeName: 'shape',
      type,
      parentId: parent,
      index,
      meta,
    },
  ],
]
const binding = (id: string, from: string, to: string) => [
  `binding:${id}`,
  ['put', { id: `binding:${id}`, typeName: 'binding', fromId: from, toId: to }],
]
const diff_of = (...entries: (readonly unknown[])[]): OpenDiff =>
  Object.fromEntries([
    ['document:document', ['put', document]],
    ['page:page', ['put', page]],
    ...entries,
  ] as [string, DiffOp][])

const ids = (diff: OpenDiff) => Object.keys(diff)

test('the view at rest comes first, with whole groups and every bound arrow', () => {
  const diff = diff_of(
    shape('summer-card', { meta: summer, index: 'a2' }),
    shape('winter-card', { meta: winter, index: 'a3' }),
    shape('winter-group', { meta: winter, index: 'a4', type: 'group' }),
    shape('plain-in-winter-group', { parent: 'shape:winter-group' }),
    shape('winter-in-winter-group', { parent: 'shape:winter-group', meta: winter }),
    shape('summer-arrow', { meta: summer, index: 'a5', type: 'arrow' }),
    binding('to-winter', 'shape:summer-arrow', 'shape:winter-card'),
    shape('winter-arrow', { meta: winter, index: 'a6', type: 'arrow' }),
    binding('to-far', 'shape:winter-arrow', 'shape:winter-far'),
    shape('winter-far', { meta: winter, index: 'a7' }),
    shape('winter-frame', { meta: winter, index: 'a71', type: 'frame' }),
    shape('winter-in-frame', { parent: 'shape:winter-frame', meta: winter }),
    shape('winter-alone', { meta: winter, index: 'a72' }),
    shape('winter-top', { meta: winter, index: 'a9' }),
    shape('winter-bottom', { meta: winter, index: 'a0' }),
  )
  const split = open_split(diff)!

  // The shown arrow brings the hidden card it points at. A shape that names no view is shown,
  // and brings the whole of its hidden group. A bound arrow comes with both its ends, though
  // no view at rest shows them. The stack's two ends come whatever they show.
  expect(ids(split.first).sort()).toEqual(
    [
      'document:document',
      'page:page',
      'shape:summer-card',
      'shape:summer-arrow',
      'shape:winter-card',
      'binding:to-winter',
      'shape:winter-group',
      'shape:plain-in-winter-group',
      'shape:winter-in-winter-group',
      'shape:winter-arrow',
      'shape:winter-far',
      'binding:to-far',
      'shape:winter-top',
      'shape:winter-bottom',
    ].sort(),
  )
  expect(split.rest.map(ids)).toEqual([
    ['shape:winter-frame', 'shape:winter-in-frame', 'shape:winter-alone'],
  ])

  // Every entry is the message's own, untouched.
  for (const part of [split.first, ...split.rest]) {
    for (const [id, op] of Object.entries(part)) expect(op).toBe(diff[id]!)
  }
})

test('the board sends the first part as its opening, then each batch, or the message whole', () => {
  const diff = diff_of(
    shape('a', { index: 'a0' }),
    shape('w', { meta: winter }),
    shape('z', { index: 'a9' }),
  )
  const opening = { type: 'connect', hydrationType: 'wipe_all', serverClock: 7, diff }
  const parts = opening_parts(JSON.stringify(opening))!.map((part) => JSON.parse(part))
  expect(parts).toHaveLength(2)
  expect(parts[0]).toMatchObject({ type: 'connect', serverClock: 7, parts: 1 })
  expect(ids(parts[0].diff)).toEqual(['document:document', 'page:page', 'shape:a', 'shape:z'])
  expect(parts[1]).toEqual({
    type: 'custom',
    data: { part: 0, diff: { 'shape:w': diff['shape:w'] } },
  })

  // What a reconnecting page is sent, and everything that is no opening, goes as it is.
  expect(opening_parts(JSON.stringify({ ...opening, hydrationType: 'wipe_presence' }))).toBeNull()
  expect(opening_parts(JSON.stringify({ ...opening, diff: null }))).toBeNull()
  expect(opening_parts(JSON.stringify({ type: 'data', data: [] }))).toBeNull()
  expect(opening_parts('{"type":"pong"}')).toBeNull()
})

test('a message with nothing to hold back, or that is no plain opening, is taken whole', () => {
  const all_shown = diff_of(shape('a', { meta: summer }), shape('b', {}))
  expect(open_split(all_shown)).toBeNull()
  const plain = Object.fromEntries(
    Object.entries(all_shown).filter(([id]) => !id.startsWith('doc')),
  )
  expect(
    open_split({
      ...plain,
      'shape:w': shape('w', { meta: winter })[1] as DiffOp,
    }),
  ).toBeNull()
  const hidden = diff_of(shape('a', { meta: summer }), shape('w', { meta: winter, index: 'a0V' }))
  expect(open_split(hidden)).toBeNull()
  const held = diff_of(
    shape('a', { index: 'a0' }),
    shape('w', { meta: winter }),
    shape('z', { index: 'a9' }),
  )
  expect(open_split(held)?.rest).toHaveLength(1)

  // A reconnection's diff patches and removes: never split.
  expect(open_split({ ...held, 'shape:a': ['patch', { x: ['put', 1] }] })).toBeNull()
  expect(open_split({ ...held, 'shape:gone': ['remove'] })).toBeNull()
  expect(open_split({ ...held, 'shape:odd': ['put', null] })).toBeNull()
  expect(open_split({})).toBeNull()
})

// A drawing of up to seven hundred shapes in any order: groups that nest, sometimes in a
// ring or under a shape that is not there, and bindings between any two names.
function drawing_random(prng: Prng): OpenDiff {
  const count = prng.between(1, 700)
  const name = (n: number) => `shape:s${n}`
  const entries: (readonly unknown[])[] = []
  const metas = [{}, summer, winter, winter, winter, { view: 'damaged' }]

  for (let n = 0; n < count; n++) {
    const parent = prng.chance(0.2) ? name(prng.below(count + 2)) : 'page:page'
    const index = `a${prng.below(5000).toString(36)}V`
    const meta = metas[prng.below(metas.length)]!
    entries.push(shape(`s${n}`, { parent, index, meta }))

    if (prng.chance(0.03)) {
      entries.push(binding(`b${n}`, name(prng.below(count + 2)), name(prng.below(count + 2))))
    }
  }

  // A child before its group, a binding before its ends.
  for (let n = entries.length - 1; n > 0; n--) {
    const other = prng.below(n + 1)
    ;[entries[n], entries[other]] = [entries[other]!, entries[n]!]
  }

  return diff_of(...entries)
}

type Related = { parentId?: string; fromId?: string; toId?: string }

// Each record comes once, in the same part as everything of the drawing it names.
function parts_whole(diff: OpenDiff, parts: readonly OpenDiff[], seed: number): void {
  const held = new Set<string>()

  for (const [at, part] of parts.entries()) {
    for (const id of ids(part)) {
      expect(held.has(id), `seed ${seed}: ${id} twice`).toBe(false)
      held.add(id)
    }

    for (const op of Object.values(part)) {
      const record = op[1] as Related
      const names = [record.parentId, record.fromId, record.toId]
      const shapes = names.filter((id): id is string => id?.startsWith('shape:') === true)

      for (const id of shapes.filter((name) => name in diff)) {
        expect(id in part, `seed ${seed}: part ${at} lacks ${id}`).toBe(true)
      }

      // An arrow that is bound never arrives on a board already drawn.
      if (record.fromId !== undefined) expect(at, `seed ${seed}`).toBe(0)
    }
  }

  expect(held.size, `seed ${seed}`).toBe(ids(diff).length)
  expect(parts.every((part) => ids(part).length > 0)).toBe(true)
}

// The view at rest, and the two ends of the page's stack, are in the first part.
function first_shows(diff: OpenDiff, first: OpenDiff, seed: number): void {
  type Kept = { id: string; typeName: string; index?: string; parentId?: string } & Fields
  const records = Object.values(diff).map((op) => op[1] as Kept)
  const shapes = records.filter((record) => record.typeName === 'shape')
  const on_page = shapes.filter((record) => record.parentId === 'page:page')
  const by_index = on_page.map((record) => record.index!).sort()

  for (const record of shapes) {
    if (record.meta !== winter) expect(record.id in first, `seed ${seed}`).toBe(true)
  }

  // Two shapes may share an index: one of them at each end is enough to stack against.
  const first_on_page = on_page.filter((record) => record.id in first)

  for (const end of [by_index[0], by_index.at(-1)]) {
    const there = first_on_page.some((record) => record.index === end)
    expect(there, `seed ${seed}`).toBe(true)
  }
}

// Replay one seed with `SEED=<seed> SEEDS=1 bun test opening_parts`.
test('seeded: the parts are the message, and no part holds half of a group or a binding', () => {
  const seeds_count = Number(process.env.SEEDS ?? 150)
  const seed_first = Number(process.env.SEED ?? 1)
  let batches = 0

  for (let seed = seed_first; seed < seed_first + seeds_count; seed++) {
    const diff = drawing_random(new Prng(seed))
    const split = open_split(diff)

    if (split === null) continue

    batches += split.rest.length
    parts_whole(diff, [split.first, ...split.rest], seed)
    first_shows(diff, split.first, seed)
  }

  if (process.env.SEED === undefined) expect(batches).toBeGreaterThan(seeds_count)

  expect(batch_records).toBeGreaterThan(0)
})
