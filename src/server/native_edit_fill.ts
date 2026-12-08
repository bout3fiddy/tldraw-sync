// What an agent's edit leaves out, filled in as tldraw makes a record: the base fields from the
// schema's own record types, a shape's or binding's props from its util's default props, the
// page as a shape's parent when the scene has one page, a place above everything on that parent,
// a line's points keyed by fractional index, and a new page's place above every page and the
// time it was started, as the board's own New page gives it. An update names only what it
// changes: the rest is kept from the record it names, and its props merge one level deep. Its
// meta is replaced whole when given, so a key can be taken out of it.
//
// The planner fills a request after hashing it, so a retry is matched against what was sent,
// not against defaults a later tldraw might change. A record still incomplete is refused by the
// room, which names the field.

import { createTLSchema } from '@tldraw/tlschema'
import { assert } from '../shared/assert'
import type { RoomView, SceneRecord } from './native_room_view'
import { scene_operations_max, type SceneRequest, type SceneUpdate } from './native_scene_request'

type Json = Record<string, unknown>

export type EditDefaults = {
  // Fresh default props for a shape or binding type, or null for a type tldraw does not make.
  readonly props: (type_name: string, type: string) => Json | null
  // `count` fractional index keys above `below`, in order.
  readonly indices_above: (below: string | null, count: number) => readonly string[]
  readonly now_ms: () => number
}

export type EditFilled = {
  readonly adds: readonly SceneRecord[]
  readonly updates: readonly SceneUpdate[]
}

const schema = createTLSchema()
let defaults_loading: Promise<EditDefaults> | null = null

// tldraw's shape utils come with its editor, a module the CLI never needs and that takes a few
// hundred milliseconds to load: the board loads it when the first edit arrives.
export const edit_defaults_load = (): Promise<EditDefaults> =>
  (defaults_loading ??= import('tldraw').then(edit_defaults_of))

function edit_defaults_of(tldraw: typeof import('tldraw')): EditDefaults {
  // Default props read nothing from the editor. A util that tried would throw here, rather
  // than fill a record from a stand-in.
  const editor = new Proxy({}, {
    get: () => {
      throw new Error('default props read no editor')
    },
  }) as never
  const utils = new Map<string, { getDefaultProps(): object }>()

  // A group is the editor's own shape; the rest are tldraw's.
  const shapes = [...tldraw.coreShapes, ...tldraw.defaultShapeUtils]

  for (const Util of shapes) utils.set(`shape:${Util.type}`, new Util(editor))

  for (const Util of tldraw.defaultBindingUtils) utils.set(`binding:${Util.type}`, new Util(editor))

  assert(utils.has('shape:group') && utils.has('binding:arrow'), 'tldraw makes its own shapes')
  assert(
    utils.size === shapes.length + tldraw.defaultBindingUtils.length,
    'one util makes each type',
  )
  return {
    props: (type_name, type) => {
      const made = utils.get(`${type_name}:${type}`)?.getDefaultProps() as Json | undefined
      return made ?? null
    },
    indices_above: (below, count) => tldraw.getIndicesAbove(below as never, count),
    now_ms: () => Date.now(),
  }
}

// Without defaults, as for a caller that sends whole records, only what the schema itself
// gives is filled: props and places left out stay out.
export function edit_filled(
  view: RoomView,
  request: SceneRequest,
  defaults: EditDefaults | null,
): EditFilled {
  assert(request.adds.length <= scene_operations_max, 'adds are bounded')

  const unplaced = ({ typeName, index, parentId }: SceneRecord) =>
    (typeName === 'shape' && (index === undefined || parentId === undefined)) ||
    (typeName === 'page' && index === undefined)
  const room = request.adds.some(unplaced)
    ? room_places(view)
    : { page: null, tops: new Map<string, string>() }
  const adds = request.adds.map((record) => {
    const based = add_based(record, defaults)

    if (based.typeName === 'page') return page_placed(based, room, defaults)

    return based.typeName === 'shape' ? shape_placed(based, room, defaults) : based
  })
  const updates = request.updates.map((update) => ({
    record: points_keyed(update_merged(view, update.record), defaults),
    base_hash: update.base_hash,
  }))
  assert(adds.length === request.adds.length, 'every add is filled')
  assert(updates.length === request.updates.length, 'every update is filled')
  return { adds, updates }
}

type RoomPlaces = {
  // The scene's page, when it has exactly one.
  readonly page: string | null
  // The highest index on each parent: the room's, then each add's in the order given. Pages,
  // which have no parent, are under `pages_top`.
  readonly tops: Map<string, string>
}

const pages_top = 'pages'

function room_places(view: RoomView): RoomPlaces {
  const pages: string[] = []
  const tops = new Map<string, string>()

  for (const { state } of view.documents.values()) {
    const { parentId, index } = state as { parentId?: unknown; index?: unknown }

    if (state.typeName === 'page') pages.push(state.id)

    const parent = state.typeName === 'page' ? pages_top : parentId

    if (state.typeName !== 'shape' && state.typeName !== 'page') continue

    if (typeof parent !== 'string' || typeof index !== 'string') continue

    const top = tops.get(parent)

    if (top === undefined || index > top) tops.set(parent, index)
  }

  assert(tops.size <= view.documents.size, 'one top for each parent')
  assert(pages.length <= view.documents.size, 'pages are records')
  return { page: pages.length === 1 ? pages[0]! : null, tops }
}

// The schema's base fields and the util's props, under what the agent gave.
function add_based(record: SceneRecord, defaults: EditDefaults | null): SceneRecord {
  assert(['shape', 'binding', 'page'].includes(record.typeName), 'a scene record')

  if (record.typeName === 'page') {
    const base = schema.types.page.createDefaultProperties() as Json
    const started = defaults === null ? {} : { meta: { started_ms: defaults.now_ms() } }
    return { ...base, ...started, ...record }
  }

  const type = record['type']
  assert(typeof type === 'string', 'a parsed record has a type')
  const base = (
    record.typeName === 'shape'
      ? schema.types.shape.createDefaultProperties()
      : schema.types.binding.createDefaultProperties()
  ) as Json
  const given = record['props']
  const made = defaults?.props(record.typeName, type) ?? null
  const props = made === null ? given : given === undefined ? made : merged(made, given)
  return points_keyed({ ...base, ...record, ...(props !== undefined && { props }) }, defaults)
}

// The page when the scene has one, and a place above everything already on the parent.
function shape_placed(
  record: SceneRecord,
  room: RoomPlaces,
  defaults: EditDefaults | null,
): SceneRecord {
  assert(record.typeName === 'shape', 'only shapes have a parent and a place')

  const parent = record['parentId'] ?? room.page

  if (typeof parent !== 'string') return record

  const top = room.tops.get(parent) ?? null
  const index = record['index'] ?? defaults?.indices_above(top, 1)[0]

  if (typeof index === 'string' && (top === null || index > top)) room.tops.set(parent, index)

  const highest = room.tops.get(parent)
  assert(typeof index !== 'string' || highest! >= index, 'the top is at or above each place')
  return { ...record, parentId: parent, ...(index !== undefined && { index }) }
}

// A new page goes above every page, as the board's own New page puts it: the newest.
function page_placed(
  record: SceneRecord,
  room: RoomPlaces,
  defaults: EditDefaults | null,
): SceneRecord {
  assert(record.typeName === 'page', 'a page is placed among the pages')

  const top = room.tops.get(pages_top) ?? null
  const index = record['index'] ?? defaults?.indices_above(top, 1)[0]

  if (typeof index === 'string' && (top === null || index > top)) room.tops.set(pages_top, index)

  return { ...record, ...(index !== undefined && { index }) }
}

// What an update leaves out is kept from the record it names. When that record is gone the
// update stays as given, and the planner refuses it as missing.
function update_merged(view: RoomView, record: SceneRecord): SceneRecord {
  assert(['shape', 'binding', 'page'].includes(record.typeName), 'a scene record')

  const base = view.documents.get(record.id)?.state

  if (base === undefined) return record

  assert(base.id === record.id, 'the room names each record by its id')

  // A page has no props: only its name changes.
  if (record.typeName === 'page') return { ...base, ...record }

  const given = record['props']
  const props = given === undefined ? base['props'] : merged(base['props'], given)
  return { ...base, ...record, props }
}

// A line's points given as a list of {x, y}, keyed by index as tldraw keeps them.
function points_keyed(record: SceneRecord, defaults: EditDefaults | null): SceneRecord {
  assert(typeof record.id === 'string', 'a record is named')

  const props = record['props']

  if (record['type'] !== 'line' || defaults === null || !plain(props)) return record

  const points = props['points']

  if (!Array.isArray(points) || points.length === 0 || !points.every(point_plain)) return record

  const indices = defaults.indices_above(null, points.length)
  assert(indices.length === points.length, 'every point has its index')
  const keyed = Object.fromEntries(
    points.map(({ x, y }, n) => [indices[n]!, { id: indices[n]!, index: indices[n]!, x, y }]),
  )
  return { ...record, props: { ...props, points: keyed } }
}

// Props given over props kept, one level deep. Props that are not an object are left as given,
// for the schema to refuse.
const merged = (kept: unknown, given: unknown) =>
  plain(kept) && plain(given) ? { ...kept, ...given } : given

const plain = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const point_plain = (value: unknown): value is { x: number; y: number } =>
  plain(value) && typeof value['x'] === 'number' && typeof value['y'] === 'number'
