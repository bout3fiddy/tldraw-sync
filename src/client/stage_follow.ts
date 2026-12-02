// When the Mac's frame moves. While it follows the board it holds still as long as the whole
// drawing is in view and fills a fair part of it, and moves once, after the pen has rested,
// when the drawing has left the view or shrunk well inside it. A frame someone at the Mac
// moved is theirs: it goes back to following by itself only when the drawing has grown past
// what it shows and nobody has touched the Mac for a while.

import { assert } from '../shared/assert'

export type Box = { readonly x: number; readonly y: number; readonly w: number; readonly h: number }

// The pen has rested when the drawing's bounds have held this long.
export const follow_rest_ms = 600

// Nobody is at the Mac when it has gone this long without a press, key or scroll.
export const follow_idle_ms = 12_000
export const follow_move_ms = 280

// The frame closes in only when the drawing could be shown this much larger.
const loose_ratio = 1.5

// A hair of slack: a drawing fitted exactly is inside its frame despite rounding.
const slack = 0.5

export function box_inside(inner: Box, outer: Box): boolean {
  assert(outer.w >= 0 && outer.h >= 0, 'a frame has a size')
  return (
    inner.x >= outer.x - slack &&
    inner.y >= outer.y - slack &&
    inner.x + inner.w <= outer.x + outer.w + slack &&
    inner.y + inner.h <= outer.y + outer.h + slack
  )
}

// The zoom at which the drawing fills the screen less its margin, within the stage's limits.
export function zoom_fitting(
  drawing: Box,
  screen: { w: number; h: number },
  limits: { inset: number; min: number; max: number },
): number {
  assert(limits.min > 0 && limits.min <= limits.max, 'the zoom limits are ordered')
  const room_w = Math.max(1, screen.w - limits.inset)
  const room_h = Math.max(1, screen.h - limits.inset)
  const zoom = Math.min(room_w / Math.max(drawing.w, 1), room_h / Math.max(drawing.h, 1))
  return Math.min(limits.max, Math.max(limits.min, zoom))
}

// Whether a following frame should move now that the drawing is at rest.
export function follow_moves(drawing: Box, view: Box, zoom: number, zoom_fit: number): boolean {
  assert(zoom > 0 && zoom_fit > 0, 'zoom is positive')
  return !box_inside(drawing, view) || zoom_fit > zoom * loose_ratio
}

// Whether the drawing has grown, since the frame was let go, past what the frame shows.
export function grown_past(before: Box | null, drawing: Box, view: Box): boolean {
  assert(drawing.w >= 0 && drawing.h >= 0, 'a drawing has a size')

  if (before === null) return !box_inside(drawing, view)

  const left = drawing.x < before.x - slack && drawing.x < view.x
  const top = drawing.y < before.y - slack && drawing.y < view.y
  const right_edge = drawing.x + drawing.w
  const right = right_edge > before.x + before.w + slack && right_edge > view.x + view.w
  const bottom_edge = drawing.y + drawing.h
  const bottom = bottom_edge > before.y + before.h + slack && bottom_edge > view.y + view.h
  return left || top || right || bottom
}
