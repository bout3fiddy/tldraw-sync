// The stage owns a read-only camera. Following frames the whole board; navigating changes
// only this camera. In either mode the uploader renders all ink, independent of the viewport.

import { react, type Atom, type Editor, type TLEventInfo } from 'tldraw'
import {
  image_edge_pixels_max,
  image_padding_px,
  image_scale_max,
  path_drawing_png,
} from '../shared/constants'
import { page_write } from './page_generation'
import { board_query } from '../shared/board_session'
import { time_real } from '../shared/time'
import { drawing_uploader_create } from './drawing_uploader'
import { preview_cache } from './stage_preview_cache'
import type { NativeViewChoice } from './native_view_choice'

// Total space kept clear around the drawing, across both sides of each axis.
const fit_inset_px = 160

// A small sketch is not blown up to fill a monitor: past this it only looks coarse.
const fit_zoom_max = 2

// A board written zoomed far out is far larger than a window. tldraw stops zooming out at a
// twentieth, which would crop such a board, so the stage's own floor is ten times lower.
const fit_zoom_min = 0.005
const zoom_steps = [fit_zoom_min, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2, 4, 8]

export function stage_mount(
  editor: Editor,
  session: string,
  following: Atom<boolean>,
  views: NativeViewChoice,
  image_hash?: string,
): () => void {
  editor.user.updateUserPreferences({ colorScheme: 'light' })
  editor.updateInstanceState({ isReadonly: true, isGridMode: true })
  editor.setCameraOptions({ wheelBehavior: 'pan', zoomSteps: zoom_steps })

  // Escape in the SDK's idle hand switches to select. The stage has no selection tool.
  const hand_stop = react('stage hand', () => {
    if (editor.getCurrentToolId() !== 'hand') editor.setCurrentTool('hand')
  })
  following.set(true)

  const navigation_stop = navigation_start(editor, following)
  const fit_stop = fit_start(editor, following)
  const upload_stop = upload_start(editor, session, views, image_hash)
  return () => {
    hand_stop()
    navigation_stop()
    fit_stop()
    upload_stop()
  }
}

// Observe navigation at its source, not camera record changes: a fit is a camera change too.
function navigation_start(editor: Editor, following: Atom<boolean>) {
  const detach = () => {
    if (following.get() && editor.getCurrentPageShapeIds().size > 0) {
      following.set(false)
    }
  }

  // In 4.2.3 wheel, pinch and middle-button pan return before the SDK's post-event hook.
  const before = (event: TLEventInfo) => {
    if (event.type === 'wheel') {
      if (event.ctrlKey ? event.delta.z : event.delta.x || event.delta.y) detach()
    }

    if (event.name === 'pinch' && editor.inputs.isPinching) {
      const zoom = event.point.z ?? editor.getZoomLevel()

      if (event.delta.x || event.delta.y || zoom !== editor.getZoomLevel()) detach()
    }

    if (event.type === 'click' && event.phase === 'settle') detach()

    if (
      event.name === 'pointer_move' &&
      event.pointerId >= 0 &&
      editor.inputs.isPanning &&
      editor.inputs.isPointing
    ) {
      detach()
    }
  }

  // The hand tool has already passed its drag threshold. Ignore synthetic moves emitted by
  // the SDK during a camera update (negative pointer IDs), hover, and a simple press.
  const after = (event: TLEventInfo) => {
    if (event.name === 'pointer_move' && event.pointerId >= 0 && editor.isIn('hand.dragging')) {
      detach()
    }
  }

  editor.on('before-event', before)
  editor.on('event', after)
  return () => {
    editor.off('before-event', before)
    editor.off('event', after)
  }
}

// While following, frame the shared drawing. At most one fit waits for the next paint.
function fit_start(editor: Editor, following: Atom<boolean>) {
  let key_fitted = ''
  let frame = 0
  const board = editor.getContainer().closest<HTMLElement>('.board')

  const fit = (): void => {
    frame = 0

    if (!following.get()) return

    const bounds = editor.getCurrentPageBounds()

    if (bounds === undefined) return

    editor.updateViewportScreenBounds(editor.getContainer())
    editor.zoomToBounds(bounds, { inset: fit_inset_px, targetZoom: fit_zoom_max })
  }

  const react_stop = react('stage fit', () => {
    if (!following.get()) {
      key_fitted = ''
      return
    }

    const ink = editor.getCurrentPageBounds()
    const viewport = editor.getViewportScreenBounds()

    // Follow drawing bounds or a resized window, not movements of the chat divider.
    const width = board?.clientWidth ?? viewport.w
    const key = [ink?.x, ink?.y, ink?.w, ink?.h, width, viewport.h, board?.dataset.chat].join(' ')

    if (key !== key_fitted) {
      if (frame === 0) frame = window.requestAnimationFrame(fit)

      key_fitted = key
    }
  })
  return () => {
    react_stop()
    window.cancelAnimationFrame(frame)
  }
}

// The image is of the drawing at rest, whichever view this Mac shows: it is identified by the
// records alone, so it never depends on a choice made on one screen.
function upload_start(
  editor: Editor,
  session: string,
  views: NativeViewChoice,
  image_hash?: string,
): () => void {
  const uploader = drawing_uploader_create({
    time: time_real,
    records: () => {
      const types = editor.store.scopedTypes.document
      return editor.store.allRecords().filter((record) => types.has(record.typeName))
    },
    render: () => views.at_rest(() => canvas_image(editor)),

    // Called straight after the uploader has checked that the records still hash to `hash`,
    // so these bounds are the bounds of the drawing in the image.
    upload: async (hash, bytes) => {
      const bounds = editor.getCurrentPageBounds()
      const bounds_query =
        bounds === undefined
          ? ''
          : `&bounds=${[bounds.x, bounds.y, bounds.w, bounds.h].map(rounded).join(',')}`
      const query = `document_hash=${hash}&${board_query(session)}${bounds_query}`
      const png = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' })
      preview_cache.remember(session, hash, png)
      const response = await page_write(`${path_drawing_png}?${query}`, {
        method: 'PUT',
        headers: { 'content-type': 'image/png' },
        body: png,
      })
      return response.ok
    },
  }, image_hash)

  const listen_stop = editor.store.listen(() => uploader.change_notify(), { scope: 'document' })

  // Let the fitted canvas paint before starting the first export's rest interval. On a dense
  // page layout can otherwise consume the entire interval before the first user input.
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => uploader.change_notify())
  })
  return () => {
    cancelAnimationFrame(frame)
    listen_stop()
    uploader.stop()
  }
}

// Bounds to a thousandth of a page unit keep the query short.
function rounded(value: number): number {
  return Math.round(value * 1000) / 1000
}

// Everything on the canvas as one PNG, or null when there is nothing on it.
export async function canvas_image(editor: Editor): Promise<Uint8Array | null> {
  const ids = [...editor.getCurrentPageShapeIds()]
  const bounds = editor.getCurrentPageBounds()

  if (ids.length === 0 || bounds === undefined) return null

  // Sharp for a drawing of ordinary size, and capped so a sprawling one stays a sane file.
  const edge_px = Math.max(bounds.w, bounds.h) + image_padding_px * 2
  const pixel_ratio = Math.min(image_scale_max, image_edge_pixels_max / edge_px)
  const image = await editor.toImage(ids, {
    format: 'png',
    background: true,
    padding: image_padding_px,
    pixelRatio: pixel_ratio,
  })
  return new Uint8Array(await image.blob.arrayBuffer())
}
