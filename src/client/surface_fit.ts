// Bringing something into view on the one canvas, in one glide (`view_glide.ts`). Only a
// person's explicit action moves the draw page's camera: a new revision never does. The stage
// keeps the whole board in view by itself (`stage_mount.ts`).

import { Box, Vec, type Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { camera_glide } from './view_glide'

// Total space kept clear around what is brought into view, across both sides of an axis: room
// for the instruments at the edges.
export const fit_inset_px = 160

// Something small is not blown up past its own size, unless it is to fill the screen.
const fit_zoom_max = 1

// tldraw's own furthest zoom. A board can hold shapes far further apart than a screen shows
// at that zoom, so a fit may go further out, never further than the fit itself needs.
const zoom_floor_tldraw = 0.05

// tldraw reads the canvas's size up to 200 ms after it changes, as when the chat closes or the
// window turns. A fit planned for the old size, then carried out at the new one, scales the
// box by the change in width and cuts it. So the size is read now, before anything is planned.
export function camera_fit(editor: Editor, box: Box, filled = false): void {
  assert(box.w >= 0 && box.h >= 0, 'a box has a size')
  editor.updateViewportScreenBounds(editor.getContainer())
  const viewport = editor.getViewportScreenBounds()
  const container = editor.getContainer().getBoundingClientRect()
  assert(Math.abs(viewport.w - Math.max(1, container.width)) <= 1, 'the fit sees the canvas size')
  const room_w = Math.max(1, viewport.w - fit_inset_px)
  const room_h = Math.max(1, viewport.h - fit_inset_px)
  const zoom_needed = Math.min(room_w / Math.max(1, box.w), room_h / Math.max(1, box.h))
  const steps = editor.getCameraOptions().zoomSteps.filter((step) => step >= zoom_floor_tldraw)
  assert(steps.length > 0, 'the camera has zoom steps')

  if (zoom_needed < steps[0]!) editor.setCameraOptions({ zoomSteps: [zoom_needed, ...steps] })

  // The camera tldraw's own fit would give, centred on the box: within the zoom steps, which
  // now reach as far out as the fit needs, and no nearer than the box's own size unless filled.
  const zooms = editor.getCameraOptions().zoomSteps
  const base = editor.getBaseZoom()
  const zoom = Math.min(
    filled ? Number.POSITIVE_INFINITY : fit_zoom_max,
    Math.max(zooms[0]! * base, Math.min(zooms.at(-1)! * base, zoom_needed)),
  )
  assert(zoom > 0, 'a fit sees something')
  const x = -box.x + (viewport.w - box.w * zoom) / 2 / zoom
  const y = -box.y + (viewport.h - box.h * zoom) / 2 / zoom
  camera_glide(editor, new Vec(x, y, zoom))
}
