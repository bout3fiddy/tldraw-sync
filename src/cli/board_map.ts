// A map of a page: its shapes grouped into regions, so an agent learns where things are from a
// few lines and looks closer at one region, where it read the whole scene before. Shapes whose
// boxes lie within a gap of each other are one region, and so are chains of them: a row of a
// hundred boxes side by side is one region, not a hundred. tldraw's own agent kit joins a box
// only when it lies inside another (tldraw/tldraw#10972), which is the failure avoided here.
// A page of many regions is grouped again with a wider gap until few are left, so the map of a
// page of any size stays short.

import { assert } from '../shared/assert'

export type Box = { x: number; y: number; w: number; h: number }

// One shape as the map sees it. A connector, an arrow or a line, joins no regions: it runs
// between them, and is counted with the region it starts nearest.
export type MapItem = { id: string; box: Box; words: string | null; connector: boolean }

export type Region = { box: Box; ids: string[]; words: string[] }

// Page units between two shapes of one region: a little more than the space people leave
// between the parts of one drawing.
export const region_gap = 80
export const regions_max = 12
const widenings_max = 8
// Joining compares shapes pair by pair when they share a column, so a page past this many
// shapes is mapped as one region for each run of them, in the order given.
export const map_items_max = 4000
// The shapes whiteboard-map --find reports at most.
export const map_found_max = 40

export function regions_of(items: readonly MapItem[], max = regions_max): Region[] {
  assert(max >= 1, 'a map has room for a region')

  if (items.length === 0) return []

  const solid = items.filter((item) => !item.connector)
  const joined = solid.length > 0 ? solid : [...items]
  let gap = region_gap
  let groups = groups_of(joined, gap)

  for (let round = 0; round < widenings_max && groups.length > max; round++) {
    gap *= 1.5
    groups = groups_of(joined, gap)
  }

  const regions = folded(groups.map((group) => ({ box: box_around(group), items: [...group] })))

  for (const item of solid.length > 0 ? items.filter((item) => item.connector) : []) {
    region_nearest(regions, item.box).items.push(item)
  }

  return regions
    .sort((a, b) => reading_order(a.box, b.box))
    .map(({ box, items: held }) => {
      const read = [...held].sort((a, b) => reading_order(a.box, b.box))
      return {
        box: box_rounded(box),
        ids: read.map((item) => item.id),
        words: read.flatMap((item) => (item.words === null ? [] : [item.words])),
      }
    })
}

// Top to bottom in rows of forty units, and left to right along a row.
export function reading_order(a: Box, b: Box): number {
  return Math.round(a.y / 40) - Math.round(b.y / 40) || a.x - b.x
}

export function boxes_touch(a: Box, b: Box, gap = 0): boolean {
  return (
    a.x <= b.x + b.w + gap &&
    b.x <= a.x + a.w + gap &&
    a.y <= b.y + b.h + gap &&
    b.y <= a.y + a.h + gap
  )
}

export function box_around(items: readonly { box: Box }[]): Box {
  assert(items.length > 0, 'a box is drawn around something')
  const left = Math.min(...items.map(({ box }) => box.x))
  const top = Math.min(...items.map(({ box }) => box.y))
  const right = Math.max(...items.map(({ box }) => box.x + box.w))
  const bottom = Math.max(...items.map(({ box }) => box.y + box.h))
  return { x: left, y: top, w: right - left, h: bottom - top }
}

// Whole units, grown outward so the rounded box still holds its shapes.
export function box_rounded(box: Box): Box {
  const x = Math.floor(box.x)
  const y = Math.floor(box.y)
  return { x, y, w: Math.ceil(box.x + box.w) - x, h: Math.ceil(box.y + box.h) - y }
}

// The box as whiteboard-render and whiteboard-scene take it: --area=<x,y,w,h>.
export const area_text = (box: Box) =>
  `${box.x},${box.y},${Math.max(1, box.w)},${Math.max(1, box.h)}`

// A region lying wholly within another's box is part of it: a lone label in the middle of a
// wide drawing is not a place of its own.
type Held = { box: Box; items: MapItem[] }
const folds_max = 200

function folded(regions: Held[]): Held[] {
  if (regions.length > folds_max) return regions

  const within = (a: Box, b: Box) =>
    a.x >= b.x && a.y >= b.y && a.x + a.w <= b.x + b.w && a.y + a.h <= b.y + b.h
  const kept: Held[] = []

  for (const region of [...regions].sort((a, b) => b.box.w * b.box.h - a.box.w * a.box.h)) {
    const holder = kept.find((other) => within(region.box, other.box))

    if (holder === undefined) kept.push(region)
    else holder.items.push(...region.items)
  }

  return kept
}

// The connected groups of shapes no further apart than the gap: every pair that close is
// joined, and a shape between two groups joins them into one.
function groups_of(items: readonly MapItem[], gap: number): MapItem[][] {
  const sorted = [...items].sort((a, b) => a.box.x - b.box.x)
  const parent = sorted.map((_, index) => index)
  const root = (index: number): number => {
    let at = index

    while (parent[at] !== at) {
      parent[at] = parent[parent[at]!]!
      at = parent[at]!
    }

    return at
  }
  const paired = sorted.length <= map_items_max

  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i]!.box
    const last = paired ? sorted.length : Math.min(sorted.length, i + 2)

    for (let j = i + 1; j < last; j++) {
      const b = sorted[j]!.box

      // Sorted by their left edges: nothing further on begins near enough.
      if (b.x > a.x + a.w + gap) break

      if (boxes_touch(a, b, gap)) parent[root(i)] = root(j)
    }
  }

  const groups = new Map<number, MapItem[]>()

  for (let i = 0; i < sorted.length; i++) {
    const key = root(i)
    groups.set(key, [...(groups.get(key) ?? []), sorted[i]!])
  }

  return [...groups.values()]
}

function region_nearest<T extends { box: Box }>(regions: readonly T[], box: Box): T {
  assert(regions.length > 0, 'a connector has a region to belong to')
  const x = box.x + box.w / 2
  const y = box.y + box.h / 2
  let best = regions[0]!
  let best_far = Infinity

  for (const region of regions) {
    const far_x = Math.max(region.box.x - x, 0, x - region.box.x - region.box.w)
    const far_y = Math.max(region.box.y - y, 0, y - region.box.y - region.box.h)
    const far = Math.hypot(far_x, far_y)

    if (far < best_far) [best, best_far] = [region, far]
  }

  return best
}
