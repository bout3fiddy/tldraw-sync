// A picture of some shapes, or of one area of a board, with the box each shape is drawn in:
// what an agent looks at to judge the layout of what it drew. The host asks the board, the
// board asks the Mac's stage over its sync connection, and the stage renders with the canvas
// itself and measures each shape as the canvas draws it, its words wrapped. Here is what all
// three agree on: what may be asked, what an answer holds, and the bounds of both.

import { assert } from './assert'
import type { SketchBounds } from './canvas_types'
import { page_id_pattern } from './take'
import {
  document_hash_pattern,
  image_bounds_units_max,
  image_edge_pixels_max,
  image_scale_max,
  proposal_coordinate_units_max,
  proposal_extent_units_max,
} from './constants'

// The host's action on a linked board, and where a stage sends back what it rendered.
export const render_route = 'render'
export const path_render = '/api/render'

export const render_ids_count_max = 100
export const render_coordinate_units_max = proposal_coordinate_units_max
export const render_extent_units_max = proposal_extent_units_max

// Boxes told in one answer. A crowded area says how many more it holds.
export const render_shapes_listed_max = 500
export const render_png_bytes_max = 16 * 1024 * 1024
export const render_ask_bytes_max = 16 * 1024

// The picture as base64, with the boxes beside it.
export const render_answer_bytes_max = Math.ceil(render_png_bytes_max / 3) * 4 + 256 * 1024

// The board waits this long for a stage to answer. A stage first waits up to its own bound for
// the drawing the board asked about to reach it: an edit just written may still be on its way.
export const render_wait_ms_max = 5000
export const render_settle_ms_max = 1500
export const render_requests_count_max = 8

// A stage that a command opened to take a picture says so in its address, and closes itself
// once no picture has been asked of it for this long (`client/stage_lent.ts`). Long enough that
// an agent drawing and looking by turns keeps one stage, and Chrome is not brought forward again
// for each picture.
export const stage_lent_mark = { name: 'for', value: 'agent' } as const
export const stage_lent_idle_ms = 2 * 60 * 1000

export function stage_lent_url(stage_url: string): string {
  assert(stage_url.startsWith('http://'), 'a stage is opened on this Mac')
  assert(!stage_url.includes('?') && !stage_url.includes('#'), 'a stage address is a plain path')
  return `${stage_url}?${stage_lent_mark.name}=${stage_lent_mark.value}`
}

// Room left around named shapes, in page units, so their edges show.
export const render_margin_units = 32

// An area is of one page: the one named, or else the page the stage shows.
export type RenderAsk =
  { readonly shapes: readonly string[] } | { readonly area: SketchBounds; readonly page?: string }

// What a stage is sent. It renders the board as it is once its records hash to document_hash,
// or as it is when its wait is over.
export type RenderRequest = RenderAsk & {
  readonly type: 'render'
  readonly id: string
  readonly document_hash: string
}

export type RenderShape = {
  readonly id: string
  readonly type: string
  readonly x: number
  readonly y: number
  readonly w: number
  readonly h: number
}

export type RenderPicture = {
  readonly document_hash: string
  readonly bounds: SketchBounds
  readonly scale: number
  readonly shapes: readonly RenderShape[]
  readonly shapes_count: number

  // The PNG, as base64.
  readonly png: string
}

// Nothing lies in the area; the named shapes lie too far apart for one picture; or the canvas
// could not draw it.
export type RenderFailure =
  | { readonly error: 'nothing_there' | 'too_large' | 'render_failed' }
  | { readonly error: 'unknown_shapes'; readonly missing: readonly string[] }

export type RenderAnswer = RenderPicture | RenderFailure

const shape_id_pattern = /^shape:[\w.-]{1,128}$/
const shape_type_pattern = /^[a-z][\w-]{0,63}$/
export const render_id_pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

// Pixels per page unit for a picture of `box`: sharp for a box of ordinary size, and capped
// so a large one stays a sane file.
export function render_scale(box: SketchBounds): number {
  assert(box.w > 0 && box.h > 0, 'a picture is of a box with room in it')
  const scale = Math.min(image_scale_max, image_edge_pixels_max / Math.max(box.w, box.h))
  assert(scale > 0 && scale <= image_scale_max, 'a scale is bounded')
  return scale
}

// `x,y,w,h` in page units, or null for anything else.
export function area_parse(flag: string): SketchBounds | null {
  assert(typeof flag === 'string', 'an area is read from text')
  const parts = flag.length <= 128 ? flag.split(',') : []
  const numbers = parts.map((part) => (/^\s*-?\d+(\.\d+)?\s*$/.test(part) ? Number(part) : NaN))
  const [x, y, w, h] = numbers
  const area = { x: x!, y: y!, w: w!, h: h! }
  assert(numbers.length <= flag.length + 1, 'a flag splits into no more parts than it has commas')
  return numbers.length === 4 && area_valid(area) ? area : null
}

// `shape:a,shape:b`: each id once, at most `render_ids_count_max`, or null.
export function shape_ids_parse(flag: string): string[] | null {
  assert(typeof flag === 'string', 'ids are read from text')
  const ids = flag.split(',').map((id) => id.trim())
  const valid = shape_ids_valid(ids)
  assert(!valid || ids.length >= 1, 'a valid list names a shape')
  return valid ? ids : null
}

// What a host asked to see, read from its untrusted body, or null.
export function render_ask_read(value: unknown): RenderAsk | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null

  const { shapes, area, page, ...rest } = value as Record<string, unknown>
  assert(typeof rest === 'object', 'the rest of a body is an object')

  if (Object.keys(rest).length > 0 || (shapes === undefined) === (area === undefined)) return null

  if (shapes !== undefined) {
    return shape_ids_valid(shapes) && page === undefined ? { shapes: [...shapes] } : null
  }

  if (page !== undefined && (typeof page !== 'string' || !page_id_pattern.test(page))) return null

  const box = area as Record<string, unknown> | null
  const read = box && { x: box.x, y: box.y, w: box.w, h: box.h }
  const valid = read !== null && Object.keys(box!).length === 4 && area_valid(read)
  assert(!valid || typeof read!.w === 'number', 'a valid area is numbers')
  return valid ? { area: read as SketchBounds, ...(page !== undefined && { page }) } : null
}

// A stage's answer, read from its untrusted body, or null. The picture itself is checked by
// the board, which decodes it.
export function render_answer_read(value: unknown): RenderAnswer | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null

  const body = value as Record<string, unknown>
  const { error, missing } = body
  assert(typeof body === 'object', 'an answer is an object')

  if (error === 'nothing_there' || error === 'too_large' || error === 'render_failed') {
    return { error }
  }

  if (error === 'unknown_shapes') {
    return shape_ids_valid(missing) ? { error, missing: [...missing] } : null
  }

  const { document_hash, bounds, scale, shapes, shapes_count, png } = body
  const listed = Array.isArray(shapes) && shapes.length <= render_shapes_listed_max
  const boxes = listed ? (shapes as unknown[]).map(shape_read) : [null]
  const picture =
    error === undefined &&
    typeof document_hash === 'string' &&
    document_hash_pattern.test(document_hash) &&
    area_valid(bounds) &&
    typeof scale === 'number' &&
    scale > 0 &&
    scale <= image_scale_max &&
    boxes.every((box) => box !== null) &&
    Number.isSafeInteger(shapes_count) &&
    (shapes_count as number) >= boxes.length &&
    typeof png === 'string' &&
    png.length > 0 &&
    png.length <= render_answer_bytes_max
  assert(!picture || boxes.length <= render_shapes_listed_max, 'an answer lists a bounded few')
  return picture
    ? { document_hash, bounds, scale, shapes: boxes as RenderShape[], shapes_count, png } as
      RenderPicture
    : null
}

function shape_read(value: unknown): RenderShape | null {
  if (typeof value !== 'object' || value === null) return null

  const { id, type, x, y, w, h } = value as Record<string, unknown>
  const numbers = [x, y, w, h]
  const finite = numbers.every(
    (n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= image_bounds_units_max,
  )
  const shape = { id, type, x, y, w, h } as RenderShape
  assert(numbers.length === 4, 'a box is four numbers')
  assert(!finite || typeof shape.w === 'number', 'a finite box is numbers')
  return typeof id === 'string' &&
    shape_id_pattern.test(id) &&
    typeof type === 'string' &&
    shape_type_pattern.test(type) &&
    finite &&
    shape.w >= 0 &&
    shape.h >= 0
    ? shape
    : null
}

function shape_ids_valid(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false

  const valid =
    value.length >= 1 &&
    value.length <= render_ids_count_max &&
    value.every((id) => typeof id === 'string' && shape_id_pattern.test(id)) &&
    new Set(value).size === value.length
  assert(!valid || value.length <= render_ids_count_max, 'a list of ids is bounded')
  assert(!valid || typeof value[0] === 'string', 'a valid list is of ids')
  return valid
}

// An area of the page with room in it, near enough to the page's middle to be drawn on.
export function area_valid(value: unknown): value is SketchBounds {
  if (typeof value !== 'object' || value === null) return false

  const { x, y, w, h } = value as Record<string, unknown>
  const numbers = [x, y, w, h]
  assert(numbers.length === 4, 'an area is four numbers')

  if (!numbers.every((n) => typeof n === 'number' && Number.isFinite(n))) return false

  const [a, b, c, d] = numbers as number[]
  assert(Number.isFinite(c!) && Number.isFinite(d!), 'an area has a size')
  return (
    Math.abs(a!) <= render_coordinate_units_max &&
    Math.abs(b!) <= render_coordinate_units_max &&
    c! > 0 &&
    d! > 0 &&
    c! <= render_extent_units_max &&
    d! <= render_extent_units_max
  )
}
