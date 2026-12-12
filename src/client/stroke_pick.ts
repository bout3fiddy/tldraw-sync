// Pure spatial targeting for ephemeral comment strokes: no hardcoded gesture classifiers.
// A stroke claims the shapes it touches (via tldraw's built-in shape geometry, in touch order)
// union any visible shapes whose centers it wraps by at least 240 degrees, minus enclosing
// backdrop containers whenever smaller shapes inside them also matched.

import { Mat, type Box, type Editor, type TLShape, type TLShapeId } from 'tldraw'
import { assert } from '../shared/assert'
import { selection_count_max } from '../shared/chat_selection'

export type StrokePoint = { readonly x: number; readonly y: number }

export type EphemeralStroke = {
  readonly points: readonly StrokePoint[]
}

export type PickResult = {
  readonly ids: readonly string[]
  readonly ordered: boolean
}

export type Rect = {
  readonly minX: number
  readonly minY: number
  readonly maxX: number
  readonly maxY: number
}

export type Candidate = {
  readonly id: string
  readonly type: string
  readonly box: Rect
  readonly area: number
  readonly first_hit: number
}

// Bounds for recorded ephemeral strokes so memory and SVG rendering stay bounded.
export const stroke_points_max = 512
export const stroke_keep_max = 8
export const finger_margin_px = 16
export const wrap_radians_min = (4 * Math.PI) / 3

const backdrop_area_ratio = 1.15
const backdrop_edge_tol = 4
const center_eps = 1e-6

export function stroke_bounds(points: readonly StrokePoint[], margin = 0): Rect | null {
  if (points.length === 0) return null

  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  for (const point of points) {
    if (point.x < minX) minX = point.x
    if (point.y < minY) minY = point.y
    if (point.x > maxX) maxX = point.x
    if (point.y > maxY) maxY = point.y
  }

  return { minX: minX - margin, minY: minY - margin, maxX: maxX + margin, maxY: maxY + margin }
}

function rects_overlap(a: Rect, b: Rect): boolean {
  return a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY
}

function point_in_rect(point: StrokePoint, rect: Rect): boolean {
  return (
    point.x >= rect.minX && point.x <= rect.maxX && point.y >= rect.minY && point.y <= rect.maxY
  )
}

// Total signed angular travel of `points` around `center`, in radians. A full loop around a
// shape's center is ~2*pi; a sloppy three-quarter circle is ~3*pi/2; an open U-curve stays well
// below 4*pi/3.
export function winding_radians(points: readonly StrokePoint[], center: StrokePoint): number {
  if (points.length < 3) return 0

  let total = 0
  let prev: number | null = null

  for (const point of points) {
    const dx = point.x - center.x
    const dy = point.y - center.y

    if (dx * dx + dy * dy < center_eps) continue

    const angle = Math.atan2(dy, dx)

    if (prev !== null) {
      let delta = angle - prev

      while (delta > Math.PI) delta -= 2 * Math.PI
      while (delta <= -Math.PI) delta += 2 * Math.PI

      total += delta
    }

    prev = angle
  }

  return Math.abs(total)
}

function encloses(outer: Candidate, inner: Candidate): boolean {
  if (outer.id === inner.id || outer.area <= inner.area * backdrop_area_ratio) return false

  return (
    outer.box.minX <= inner.box.minX + backdrop_edge_tol &&
    outer.box.minY <= inner.box.minY + backdrop_edge_tol &&
    outer.box.maxX >= inner.box.maxX - backdrop_edge_tol &&
    outer.box.maxY >= inner.box.maxY - backdrop_edge_tol
  )
}

// When multiple shapes match, drop any container or backdrop whose box encloses another matched
// shape. When nothing smaller inside a backdrop matched (for instance a flat screenshot image),
// keep the backdrop.
export function backdrop_filter(candidates: readonly Candidate[]): Candidate[] {
  if (candidates.length <= 1) return [...candidates]

  const kept = candidates.filter(
    (outer) => !candidates.some((inner) => encloses(outer, inner)),
  )
  assert(kept.length > 0, 'strict area order always keeps at least one smallest match')
  return kept
}

// Projection fraction of `center` along segment `a -> b`, used to preserve touch order when a
// fast single segment crosses more than one shape.
function segment_fraction(a: StrokePoint, b: StrokePoint, center: StrokePoint): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len_sq = dx * dx + dy * dy

  if (len_sq < center_eps) return 0

  const t = ((center.x - a.x) * dx + (center.y - a.y) * dy) / len_sq
  return Math.min(1, Math.max(0, t))
}

function shape_first_hit(
  editor: Editor,
  shape: TLShape,
  points: readonly StrokePoint[],
  margin: number,
): number {
  const geometry = editor.getShapeGeometry(shape)
  const inverse = Mat.Inverse(editor.getShapePageTransform(shape))
  const local = Mat.applyToPoints(inverse, [...points])
  assert(local.length === points.length, 'every stroke point transforms into shape space')

  for (let i = 0; i < local.length; i++) {
    const point = local[i]!

    if (geometry.hitTestPoint(point, margin, true)) return i

    if (i > 0 && geometry.hitTestLineSegment(local[i - 1]!, point, margin)) {
      return i - 1 + segment_fraction(local[i - 1]!, point, geometry.center)
    }
  }

  return Infinity
}

function candidate_from_box(
  id: string,
  type: string,
  box: Box,
  first_hit: number,
): Candidate {
  const rect = { minX: box.minX, minY: box.minY, maxX: box.maxX, maxY: box.maxY }
  return { id, type, box: rect, area: Math.max(0, box.w) * Math.max(0, box.h), first_hit }
}

// Cap to `selection_count_max`, keeping touched shapes in touch order before wrapped shapes.
export function candidates_finalize(candidates: readonly Candidate[]): PickResult {
  if (candidates.length === 0) return { ids: [], ordered: false }

  const kept = backdrop_filter(candidates)
  const touched = kept
    .filter((item) => Number.isFinite(item.first_hit))
    .sort((a, b) => a.first_hit - b.first_hit || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const wrapped = kept
    .filter((item) => !Number.isFinite(item.first_hit))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const ordered = touched.length >= 2
  const combined = [...touched, ...wrapped].slice(0, selection_count_max)
  const ids = ordered
    ? combined.map((item) => item.id)
    : combined.map((item) => item.id).sort()
  assert(ids.length <= selection_count_max, 'picked shapes stay within selection cap')
  return { ids, ordered }
}

// Decimate raw pointer samples so strokes stay smooth yet bounded at `stroke_points_max`.
export function stroke_append(
  points: readonly StrokePoint[],
  next: StrokePoint,
  min_step: number,
): StrokePoint[] {
  if (points.length === 0) return [next]

  const last = points[points.length - 1]!
  const dx = next.x - last.x
  const dy = next.y - last.y

  if (dx * dx + dy * dy < min_step * min_step) return [...points]

  if (points.length < stroke_points_max) return [...points, next]

  // Keep every second point to stay within the cap without losing the full path shape.
  const thinned = points.filter((_, index) => index % 2 === 0)
  thinned.push(next)
  return thinned
}

export function stroke_pick(editor: Editor, points: readonly StrokePoint[]): PickResult {
  if (points.length === 0) return { ids: [], ordered: false }

  const zoom = Math.max(editor.getZoomLevel(), 0.05)
  const margin = finger_margin_px / zoom
  const touch_box = stroke_bounds(points, margin)
  const wrap_box = stroke_bounds(points, 0)

  if (touch_box === null || wrap_box === null) return { ids: [], ordered: false }

  const matched: Candidate[] = []

  for (const id of editor.getCurrentPageShapeIds()) {
    const shape = editor.getShape(id as TLShapeId)

    if (shape === undefined || shape.type === 'group' || editor.isShapeHidden(shape)) continue

    const box = editor.getShapeMaskedPageBounds(id) ?? editor.getShapePageBounds(shape)

    if (box === undefined) continue

    const rect = { minX: box.minX, minY: box.minY, maxX: box.maxX, maxY: box.maxY }

    if (!rects_overlap(touch_box, rect)) continue

    const first_hit = shape_first_hit(editor, shape, points, margin)

    if (Number.isFinite(first_hit)) {
      matched.push(candidate_from_box(id, shape.type, box, first_hit))
      continue
    }

    const center = { x: (box.minX + box.maxX) / 2, y: (box.minY + box.maxY) / 2 }

    if (point_in_rect(center, wrap_box) && winding_radians(points, center) >= wrap_radians_min) {
      matched.push(candidate_from_box(id, shape.type, box, Infinity))
    }
  }

  return candidates_finalize(matched)
}
