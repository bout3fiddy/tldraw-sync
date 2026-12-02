import { expect, test } from 'bun:test'
import { box_inside, follow_moves, grown_past, zoom_fitting } from './stage_follow'

const limits = { inset: 160, min: 0.005, max: 2 }
const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h })

test('a following frame holds while the drawing is in view and fills it fairly', () => {
  const view = box(0, 0, 1000, 800)
  expect(follow_moves(box(100, 100, 600, 500), view, 1, 1.2)).toBe(false)
  expect(follow_moves(box(100, 100, 950, 500), view, 1, 0.9)).toBe(true)
  expect(follow_moves(box(-5, 100, 300, 300), view, 1, 2)).toBe(true)

  // Shrunk well inside the frame: it closes in. A little spare room moves nothing.
  expect(follow_moves(box(400, 300, 100, 100), view, 1, 2)).toBe(true)
  expect(follow_moves(box(100, 100, 600, 500), view, 1, 1.4)).toBe(false)
  expect(box_inside(box(0, 0, 1000.3, 800), view)).toBe(true)
})

test('a frame let go returns only for a drawing grown past what it shows', () => {
  const view = box(0, 0, 500, 500)
  const before = box(-2000, -2000, 4000, 4000)

  // Drawn inside the old bounds, or grown where the frame can see it: the frame stays.
  expect(grown_past(before, before, view)).toBe(false)
  expect(grown_past(box(100, 100, 100, 100), box(100, 100, 300, 300), view)).toBe(false)
  expect(grown_past(before, box(-2000, -2000, 4600, 4000), view)).toBe(true)
  expect(grown_past(before, box(-2600, -2000, 4600, 4000), view)).toBe(true)
  expect(grown_past(null, box(0, 0, 100, 100), view)).toBe(false)
  expect(grown_past(null, box(0, 0, 900, 100), view)).toBe(true)
})

test('the fitting zoom leaves the margin and stays within the stage limits', () => {
  expect(zoom_fitting(box(0, 0, 840, 100), { w: 1000, h: 800 }, limits)).toBe(1)
  expect(zoom_fitting(box(0, 0, 10, 10), { w: 1000, h: 800 }, limits)).toBe(2)
  expect(zoom_fitting(box(0, 0, 1e7, 10), { w: 1000, h: 800 }, limits)).toBe(0.005)
})
