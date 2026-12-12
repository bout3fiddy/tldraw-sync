import { expect, test } from 'bun:test'
import { Box, Mat, Rectangle2d, type Editor, type TLShape, type TLShapeId } from 'tldraw'
import { selection_count_max } from '../shared/chat_selection'
import {
  backdrop_filter,
  stroke_append,
  stroke_pick,
  stroke_points_max,
  winding_radians,
  wrap_radians_min,
  type Candidate,
  type StrokePoint,
} from './stroke_pick'

type FakeShape = {
  id: string
  type: string
  x: number
  y: number
  w: number
  h: number
  rotation?: number
  hidden?: boolean
}

function fake_editor(shapes: readonly FakeShape[], zoom = 1): Editor {
  const by_id = new Map(shapes.map((shape) => [shape.id, shape]))
  const geom_of = (shape: FakeShape) =>
    new Rectangle2d({ width: shape.w, height: shape.h, isFilled: true })
  const mat_of = (shape: FakeShape) =>
    Mat.Compose(Mat.Translate(shape.x, shape.y), Mat.Rotate(shape.rotation ?? 0))
  const bounds_of = (shape: FakeShape) => {
    const corners = Mat.applyToPoints(mat_of(shape), geom_of(shape).vertices)
    return Box.FromPoints(corners)
  }

  return {
    getZoomLevel: () => zoom,
    getCurrentPageShapeIds: () => new Set(shapes.map((shape) => shape.id as TLShapeId)),
    getShape: (id: TLShapeId) => {
      const shape = by_id.get(id)
      return shape === undefined ? undefined : ({ id: shape.id, type: shape.type } as TLShape)
    },
    isShapeHidden: (shape: TLShape) => by_id.get(shape.id)?.hidden === true,
    getShapeMaskedPageBounds: (id: TLShapeId) => {
      const shape = by_id.get(id)
      return shape === undefined ? undefined : bounds_of(shape)
    },
    getShapePageBounds: (shape: TLShape) => {
      const found = by_id.get(shape.id)
      return found === undefined ? undefined : bounds_of(found)
    },
    getShapeGeometry: (shape: TLShape) => geom_of(by_id.get(shape.id)!),
    getShapePageTransform: (shape: TLShape) => mat_of(by_id.get(shape.id)!),
  } as unknown as Editor
}

function arc_points(
  cx: number,
  cy: number,
  radius: number,
  start_rad: number,
  sweep_rad: number,
  steps = 36,
): StrokePoint[] {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const angle = start_rad + (sweep_rad * i) / steps
    return { x: cx + Math.cos(angle) * radius, y: cy + Math.sin(angle) * radius }
  })
}

test('winding angle separates loops from open curves and outside circles', () => {
  const center = { x: 100, y: 100 }
  expect(winding_radians(arc_points(100, 100, 80, 0, Math.PI * 2), center)).toBeCloseTo(
    Math.PI * 2,
    2,
  )
  expect(winding_radians(arc_points(100, 100, 80, 0, -Math.PI * 1.5), center)).toBeGreaterThan(
    wrap_radians_min,
  )
  expect(winding_radians(arc_points(100, 100, 80, 0, Math.PI * 0.9), center)).toBeLessThan(
    wrap_radians_min,
  )
  expect(winding_radians(arc_points(300, 100, 50, 0, Math.PI * 2), center)).toBeLessThan(0.05)
})

test('tap hits a shape within finger margin and skips hidden or far shapes', () => {
  const editor = fake_editor([
    { id: 'shape:a', type: 'geo', x: 100, y: 100, w: 80, h: 60 },
    { id: 'shape:hidden', type: 'geo', x: 100, y: 100, w: 80, h: 60, hidden: true },
    { id: 'shape:far', type: 'geo', x: 400, y: 100, w: 80, h: 60 },
  ])
  expect(stroke_pick(editor, [{ x: 140, y: 130 }])).toEqual({ ids: ['shape:a'], ordered: false })
  // Within 16px finger margin outside edge.
  expect(stroke_pick(editor, [{ x: 90, y: 130 }])).toEqual({ ids: ['shape:a'], ordered: false })
  // Beyond finger margin.
  expect(stroke_pick(editor, [{ x: 60, y: 130 }])).toEqual({ ids: [], ordered: false })
})

test('multi-shape stroke keeps touch order in both directions, even in one segment', () => {
  const editor = fake_editor([
    { id: 'shape:a', type: 'geo', x: 50, y: 80, w: 60, h: 40 },
    { id: 'shape:b', type: 'geo', x: 250, y: 80, w: 60, h: 40 },
    { id: 'shape:c', type: 'geo', x: 450, y: 80, w: 60, h: 40 },
  ])
  expect(
    stroke_pick(editor, [
      { x: 20, y: 100 },
      { x: 520, y: 100 },
    ]),
  ).toEqual({ ids: ['shape:a', 'shape:b', 'shape:c'], ordered: true })
  expect(
    stroke_pick(editor, [
      { x: 520, y: 100 },
      { x: 20, y: 100 },
    ]),
  ).toEqual({ ids: ['shape:c', 'shape:b', 'shape:a'], ordered: true })
})

test('circling wraps shapes without touching them, while an open U-curve ignores them', () => {
  const editor = fake_editor([
    { id: 'shape:a', type: 'geo', x: 80, y: 80, w: 40, h: 40 },
    { id: 'shape:b', type: 'geo', x: 130, y: 80, w: 40, h: 40 },
    { id: 'shape:out', type: 'geo', x: 350, y: 80, w: 40, h: 40 },
  ])
  // Large 270-degree sloppy loop around a and b, never touching either box.
  const loop = arc_points(125, 100, 120, 0, Math.PI * 1.55)
  expect(stroke_pick(editor, loop)).toEqual({ ids: ['shape:a', 'shape:b'], ordered: false })
  // Open 160-degree U-curve around the same shapes should not capture them.
  const u_curve = arc_points(125, 100, 120, 0, Math.PI * 0.88)
  expect(stroke_pick(editor, u_curve)).toEqual({ ids: [], ordered: false })
})

test('rotated shapes use local geometry instead of axis-aligned bounding box corners', () => {
  // Long thin bar rotated 45 degrees from (100, 100).
  const editor = fake_editor([
    { id: 'shape:bar', type: 'geo', x: 100, y: 100, w: 200, h: 20, rotation: Math.PI / 4 },
  ])
  // Point along the diagonal bar hits.
  expect(stroke_pick(editor, [{ x: 170, y: 170 }])).toEqual({ ids: ['shape:bar'], ordered: false })
  // Point in the empty top-right corner of the axis-aligned bbox misses.
  expect(stroke_pick(editor, [{ x: 230, y: 110 }])).toEqual({ ids: [], ordered: false })
})

test('backdrop filter drops enclosing containers, keeps solo images and equal pairs', () => {
  const editor = fake_editor([
    { id: 'shape:screen', type: 'image', x: 0, y: 0, w: 800, h: 600 },
    { id: 'shape:btn', type: 'geo', x: 100, y: 100, w: 120, h: 48 },
  ])
  // Circling the button inside the backdrop touches the backdrop and wraps the button:
  // backdrop drops, leaving only the button.
  const around_btn = arc_points(160, 124, 95, 0, Math.PI * 2)
  expect(stroke_pick(editor, around_btn)).toEqual({ ids: ['shape:btn'], ordered: false })

  // Circling an empty region on the flat image matches only the image: keep the image!
  const on_image = arc_points(550, 420, 60, 0, Math.PI * 2)
  expect(stroke_pick(editor, on_image)).toEqual({ ids: ['shape:screen'], ordered: false })

  // Two equal-size overlapping candidates never drop each other.
  const twin: Candidate[] = [
    {
      id: 'shape:x',
      type: 'geo',
      box: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
      area: 10_000,
      first_hit: 0,
    },
    {
      id: 'shape:y',
      type: 'geo',
      box: { minX: 0, minY: 0, maxX: 100, maxY: 100 },
      area: 10_000,
      first_hit: 1,
    },
  ]
  expect(backdrop_filter(twin).map((item) => item.id)).toEqual(['shape:x', 'shape:y'])
})

test('selection cap limits results to selection_count_max, touched before wrapped', () => {
  const shapes: FakeShape[] = Array.from({ length: 22 }, (_, i) => ({
    id: `shape:s${String(i).padStart(2, '0')}`,
    type: 'geo',
    x: 100 + (i % 5) * 35,
    y: 100 + Math.floor(i / 5) * 35,
    w: 20,
    h: 20,
  }))
  const editor = fake_editor(shapes)
  const big_loop = arc_points(180, 180, 220, 0, Math.PI * 2)
  const picked = stroke_pick(editor, big_loop)
  expect(picked.ids.length).toBe(selection_count_max)
})

test('stroke_append skips tiny jitter and stays within stroke_points_max', () => {
  let pts: StrokePoint[] = []

  for (let i = 0; i < stroke_points_max * 2; i++) {
    pts = stroke_append(pts, { x: i * 5, y: 0 }, 2)
  }

  expect(pts.length).toBeLessThanOrEqual(stroke_points_max)
  expect(stroke_append([{ x: 0, y: 0 }], { x: 0.5, y: 0.5 }, 2)).toEqual([{ x: 0, y: 0 }])
})
