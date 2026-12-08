// The stage owns a read-only camera. Following frames the whole board; navigating changes
// only this camera. In either mode the uploader renders all ink, independent of the viewport.

import { react, type Atom, type Editor, type TLEventInfo, type TLPageId } from 'tldraw'
import {
  image_edge_pixels_max,
  image_padding_px,
  image_scale_max,
  path_drawing_png,
} from '../shared/constants'
import { blocks_reach } from './block_reach'
import { page_write } from './page_generation'
import { board_query } from '../shared/board_session'
import { time_real } from '../shared/time'
import { drawing_uploader_create } from './drawing_uploader'
import {
  follow_idle_ms,
  follow_move_ms,
  follow_moves,
  follow_rest_ms,
  grown_past,
  zoom_fitting,
  type Box,
} from './stage_follow'
import { preview_cache } from './stage_preview_cache'
import { render_start } from './stage_render'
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

  const page_stop = page_follow_start(editor, following)
  const navigation_stop = navigation_start(editor, following)
  const fit_stop = fit_start(editor, following)
  const upload_stop = upload_start(editor, session, views, image_hash)

  // A host may ask to see some shapes or one area: rendered here, as the image is.
  const render_stop = render_start(editor, session, views)
  return () => {
    hand_stop()
    page_stop()
    navigation_stop()
    fit_stop()
    upload_stop()
    render_stop()
  }
}

// Each device turns its own page. While it follows, the stage shows the page being drawn on:
// the newest when it opens, then the page of each shape drawn or changed and each page made, so
// its picture of the drawing is of the page in hand. A page turned to by hand lets go of
// following, and following again goes back to the page last drawn on.
function page_follow_start(editor: Editor, following: Atom<boolean>): () => void {
  const newest = editor.getPages().at(-1)

  if (newest !== undefined && newest.id !== editor.getCurrentPageId()) {
    editor.setCurrentPage(newest.id)
  }

  let drawn = editor.getCurrentPageId()
  const show = () => {
    if (drawn !== editor.getCurrentPageId() && editor.getPage(drawn)) editor.setCurrentPage(drawn)
  }

  const listen_stop = editor.store.listen(
    ({ changes }) => {
      const added = Object.values(changes.added)
      const made = [...added, ...Object.values(changes.updated).map(([, to]) => to)]
      let page: TLPageId | null = null

      for (const record of made) {
        if (record.typeName === 'shape') page = editor.getAncestorPageId(record) ?? page
      }

      for (const record of added) {
        if (record.typeName === 'page') page = record.id
      }

      if (page === null) return

      drawn = page

      if (following.get()) show()
    },
    { scope: 'document' },
  )

  // Only a change from let go to following moves the page: the reaction also runs as the page
  // in front changes, and a page just turned to by hand is let go of after it has come.
  let followed = following.get()
  const react_stop = react('stage page follow', () => {
    const follows = following.get()
    const resumed = follows && !followed
    followed = follows

    if (resumed) show()
  })
  return () => {
    listen_stop()
    react_stop()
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

    if (event.type === 'click' && event.phase === 'settle-up') detach()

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

// When someone was last at the Mac: a press, a key or a scroll anywhere on the page.
function touch_watch() {
  let touched_ms = -follow_idle_ms
  const touched = () => (touched_ms = performance.now())
  const names = ['pointerdown', 'keydown', 'wheel'] as const

  for (const name of names) window.addEventListener(name, touched, { capture: true, passive: true })

  const stop = () => {
    for (const name of names) window.removeEventListener(name, touched, { capture: true })
  }
  return { idle_in_ms: () => touched_ms + follow_idle_ms - performance.now(), stop }
}

const fit_limits = { inset: fit_inset_px, min: fit_zoom_min, max: fit_zoom_max }

// Whether a following frame should move, now that the drawing has rested.
function frame_strays(editor: Editor): boolean {
  const bounds = editor.getCurrentPageBounds()

  if (bounds === undefined) return false

  const zoom_fit = zoom_fitting(bounds, editor.getViewportScreenBounds(), fit_limits)
  return follow_moves(bounds, editor.getViewportPageBounds(), editor.getZoomLevel(), zoom_fit)
}

// What the frame answers to: the drawing's bounds, and the window it is shown in.
function stage_seen(editor: Editor, board: HTMLElement | null) {
  const ink = editor.getCurrentPageBounds()
  const viewport = editor.getViewportScreenBounds()
  const ink_key = [ink?.x, ink?.y, ink?.w, ink?.h].join(' ')

  // Follow a resized window, not movements of the chat divider.
  const width = board?.clientWidth ?? viewport.w
  return { ink, ink_key, layout: [width, viewport.h, board?.dataset.chat].join(' ') }
}

// While following, keep the whole drawing framed: at once for a board just opened, a window
// resized or a frame given back, and otherwise once the pen has rested, and only when the
// drawing has left the frame or shrunk well inside it. A frame someone moved is given back
// to following when the drawing grows past it and nobody has been at the Mac for a while.
function fit_start(editor: Editor, following: Atom<boolean>) {
  let layout_fitted = ''
  let ink_seen = ''
  let released: Box | null = null

  // Whether the frame followed when last looked at, and whether a drawing was ever framed.
  let followed: boolean | null = null
  let [fitted, frame, timer] = [false, 0, 0]
  const board = editor.getContainer().closest<HTMLElement>('.board')
  const touch = touch_watch()

  const fit = (moving: boolean): void => {
    const bounds = editor.getCurrentPageBounds()

    if (!following.get() || bounds === undefined) return

    fitted = true
    editor.updateViewportScreenBounds(editor.getContainer())
    const animation = moving ? { duration: follow_move_ms } : undefined
    editor.zoomToBounds(bounds, { inset: fit_inset_px, targetZoom: fit_zoom_max, animation })
  }

  // The drawing has held still for the rest interval.
  const rested = (): void => {
    timer = 0
    const bounds = editor.getCurrentPageBounds()

    if (following.get()) return frame_strays(editor) ? fit(true) : undefined

    if (bounds === undefined || !grown_past(released, bounds, editor.getViewportPageBounds()))
      return

    const wait_ms = touch.idle_in_ms()

    if (wait_ms > 0) timer = window.setTimeout(rested, wait_ms)
    else following.set(true)
  }
  const fit_soon = (moving: boolean) => {
    window.clearTimeout(timer)
    window.cancelAnimationFrame(frame)
    frame = window.requestAnimationFrame(() => fit(moving))
  }

  const react_stop = react('stage fit', () => {
    const follows = following.get()
    const { ink, ink_key, layout } = stage_seen(editor, board)

    // A frame just let go remembers the drawing it was let go on.
    if (!follows && followed !== false) released = ink ?? null

    if (follows && followed === false) fit_soon(true)
    else if (follows && (!fitted || layout !== layout_fitted)) fit_soon(false)
    else if (ink_key !== ink_seen) {
      window.clearTimeout(timer)
      timer = window.setTimeout(rested, follow_rest_ms)
    }

    if (follows) layout_fitted = layout

    followed = follows
    ink_seen = ink_key
  })
  return () => {
    react_stop()
    touch.stop()
    window.cancelAnimationFrame(frame)
    window.clearTimeout(timer)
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
  const uploader = drawing_uploader_create(
    {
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
    },
    image_hash,
  )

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
  const reach = blocks_reach(editor)
  const bounds = reach ?? editor.getCurrentPageBounds()

  if (ids.length === 0 || bounds === undefined) return null

  // Sharp for a drawing of ordinary size, and capped so a sprawling one stays a sane file.
  const edge_px = Math.max(bounds.w, bounds.h) + image_padding_px * 2
  const pixel_ratio = Math.min(image_scale_max, image_edge_pixels_max / edge_px)
  const image = await editor.toImage(ids, {
    format: 'png',
    background: true,
    padding: image_padding_px,
    pixelRatio: pixel_ratio,
    ...(reach && { bounds: reach }),
  })
  return new Uint8Array(await image.blob.arrayBuffer())
}
