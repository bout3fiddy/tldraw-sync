// Scrolling a block that is seen through a window (`src/shared/block_window.ts`). Where each
// window is belongs to this screen, as its camera does: it is kept here by shape id and never
// written to the board.
//
// What moves a window: one finger dragged from the block, the wheel over it, or its keys when
// it has the focus. A Pencil is never read here, so it draws on a block as it does anywhere,
// and a finger laid down while it writes is a resting hand and moves nothing. Two fingers are
// the canvas's pinch, as everywhere. The listeners sit on the canvas's container in the
// capture phase and decide by where the contact is on the page, so no element of a block
// takes a pointer and every other path of an event is as it was.

import {
  atom,
  getDisplayValues,
  resolveLineHeightPx,
  type Editor,
  type TextShapeUtil,
  type TLShape,
  type TLShapeId,
} from 'tldraw'
import { block_read } from '../shared/board_block'
import {
  glide_speed_px_ms_min,
  glide_step,
  window_clamp,
  window_rows,
  window_top_max_px,
  type Window,
} from '../shared/block_window'
import { block_card_box } from './block_reach'
import { finger_holds_tool, finger_uses_board } from './finger'
import { rich_lines } from './code_lines'

// Windows remembered on one screen. Past it the one moved longest ago starts from its top.
export const block_tops_count_max = 256

// A finger within this long of the Pencil is the hand that holds it.
export const pencil_quiet_ms = 1500

// Wheel events closer than this are one gesture, and stay with what it began on: a block
// scrolled to its end does not hand the rest of a swipe to the canvas, nor the canvas a pan
// to a block that passes under the pointer.
const wheel_gesture_ms = 180
const wheel_line_px = 16

// A lift later than this after the last move is a finger that stopped, not a flick.
const flick_rest_ms = 80

const tops = atom<ReadonlyMap<TLShapeId, number>>('block tops', new Map())
const lines_counts = new WeakMap<object, number | null>()

function lines_count(rich_text: object): number | null {
  const known = lines_counts.get(rich_text)

  if (known !== undefined) return known

  const count = rich_lines(rich_text)?.length ?? null
  lines_counts.set(rich_text, count)
  return count
}

// The window a shape is seen through, or null when all of it is shown: it is no block, it
// has no window or fits in it, its lines are not plain lines, or it is being edited.
export function block_window_of(editor: Editor, shape: TLShape): Window | null {
  if (!editor.isShapeOfType(shape, 'text') || !shape.props.autoSize) return null

  const rows_kept = block_read(shape.meta)?.rows ?? null
  const count = rows_kept === null ? null : lines_count(shape.props.richText)
  const rows = count === null ? null : window_rows(rows_kept, count)

  if (rows === null || count === null || editor.getEditingShapeId() === shape.id) return null

  const values = getDisplayValues(editor.getShapeUtil(shape) as TextShapeUtil, shape)
  return {
    rows,
    lines_count: count,
    line_px: resolveLineHeightPx(values.fontSize, values.lineHeight),
  }
}

// Where a window is, in the text's own pixels from its first line. Read by what draws it.
export function block_top_px(id: TLShapeId, shown: Window): number {
  return window_clamp(tops.get().get(id) ?? 0, shown)
}

// Moves a window to `top_px`, kept within its text. Says whether it moved.
export function block_scroll_to(id: TLShapeId, top_px: number, shown: Window): boolean {
  const before_px = block_top_px(id, shown)
  const after_px = window_clamp(top_px, shown)

  if (after_px === before_px) return false

  const next = new Map(tops.get())
  next.delete(id)
  next.set(id, after_px)

  for (const oldest of next.keys()) {
    if (next.size <= block_tops_count_max) break

    next.delete(oldest)
  }

  tops.set(next)
  return true
}

type Under = { id: TLShapeId; shown: Window; unit_px: number }

// The windowed block whose card is under a point of the screen, the one in front first.
// `unit_px` is how many screen pixels one of its text's pixels takes.
const chosen_under_finger = (editor: Editor, id: TLShapeId) =>
  finger_uses_board(editor) && editor.getSelectedShapeIds().includes(id)

function block_under(editor: Editor, x: number, y: number): Under | null {
  const point = editor.screenToPage({ x, y })
  const shapes = editor.getCurrentPageShapesSorted()

  for (let index = shapes.length - 1; index >= 0; index -= 1) {
    const shape = shapes[index]!

    if (shape.type !== 'text' || editor.isShapeHidden(shape)) continue

    const shown = block_window_of(editor, shape)

    if (shown === null || block_card_box(editor, shape)?.containsPoint(point) !== true) continue

    const scale = (shape.props as { scale: number }).scale
    return { id: shape.id, shown, unit_px: scale * editor.getZoomLevel() }
  }

  return null
}

type Drag = {
  readonly pointer: number
  readonly block: Under
  readonly taken: boolean
  y: number
  at_ms: number
  speed_px_ms: number
}

class BlockScroll {
  private drag: Drag | null = null
  private pen_at_ms = Number.NEGATIVE_INFINITY
  private wheel: { block: Under | null; at_ms: number } | null = null
  private glide_frame = 0

  constructor(private readonly editor: Editor) {}

  listen(): () => void {
    const events = new AbortController()
    const container = this.editor.getContainer()
    const options = { capture: true, signal: events.signal }
    const on = (name: string, handle: (event: PointerEvent) => void) =>
      container.addEventListener(name, handle as EventListener, options)
    on('pointerdown', this.down)
    on('pointermove', this.move)
    on('pointerup', (event) => this.lift(event, true))
    on('pointercancel', (event) => this.lift(event, false))
    container.addEventListener('wheel', this.wheeled, { ...options, passive: false })
    return () => {
      events.abort()
      this.rest()
    }
  }

  // Ends a drag and a glide where they are.
  private rest() {
    this.drag = null
    cancelAnimationFrame(this.glide_frame)
    this.glide_frame = 0
  }

  private down = (event: PointerEvent) => {
    // Any new contact stops a window that is still gliding, and ends a drag: a second finger
    // makes it the canvas's pinch, and a Pencil makes the first finger a resting hand.
    this.rest()

    if (event.pointerType === 'pen') this.pen_at_ms = event.timeStamp

    if (event.pointerType !== 'touch' || !event.isPrimary) return

    const on_canvas = event.target instanceof Element && event.target.closest('.tl-canvas')
    const resting = event.timeStamp - this.pen_at_ms < pencil_quiet_ms

    // A finger holding the pen where it is the pen draws over a block as anywhere else.
    if (!on_canvas || resting || finger_holds_tool(this.editor)) return

    const block = block_under(this.editor, event.clientX, event.clientY)

    // A chosen block moves under a finger that is the pen, as what else is chosen does.
    if (block === null || chosen_under_finger(this.editor, block.id)) return

    // Beside a Pencil the canvas already ignores a finger. Where it does not, the finger
    // would pan or draw as well, so there the canvas is not told of this one.
    const taken = !this.editor.getInstanceState().isPenMode
    const { pointerId: pointer, clientY: y, timeStamp: at_ms } = event
    this.drag = { pointer, block, taken, y, at_ms, speed_px_ms: 0 }

    if (taken) event.stopPropagation()
  }

  private move = (event: PointerEvent) => {
    // A Pencil that only hovers is being held, not written with: the hand may scroll.
    if (event.pointerType === 'pen' && event.buttons !== 0) this.pen_at_ms = event.timeStamp

    const drag = this.drag

    if (drag === null || event.pointerId !== drag.pointer) return

    // The lines follow the finger: its travel on the screen, in the text's own pixels.
    const { id, shown, unit_px } = drag.block
    const by_px = (drag.y - event.clientY) / unit_px
    const elapsed_ms = Math.max(1, event.timeStamp - drag.at_ms)
    block_scroll_to(id, block_top_px(id, shown) + by_px, shown)
    drag.speed_px_ms = drag.speed_px_ms * 0.4 + (by_px / elapsed_ms) * 0.6
    drag.y = event.clientY
    drag.at_ms = event.timeStamp

    if (drag.taken) event.stopPropagation()
  }

  private lift(event: PointerEvent, flick: boolean) {
    const drag = this.drag

    if (drag === null || event.pointerId !== drag.pointer) return

    this.drag = null

    if (drag.taken) event.stopPropagation()

    const moving = event.timeStamp - drag.at_ms < flick_rest_ms

    if (flick && moving && Math.abs(drag.speed_px_ms) >= glide_speed_px_ms_min) {
      this.glide(drag.block.id, drag.speed_px_ms, performance.now())
    }
  }

  // Carries a flicked window on, a frame at a time, until it slows to rest or meets an end.
  // The shape is read again each frame: it may have been edited or taken away since.
  private glide(id: TLShapeId, speed_px_ms: number, at_ms: number) {
    this.glide_frame = requestAnimationFrame((now_ms) => {
      const shape = this.editor.getShape(id)
      const shown = shape === undefined ? null : block_window_of(this.editor, shape)
      this.glide_frame = 0

      if (shown === null) return

      const from = { top_px: block_top_px(id, shown), speed_px_ms }
      const next = glide_step(from, Math.max(0, now_ms - at_ms), shown)
      block_scroll_to(id, next.top_px, shown)

      if (next.speed_px_ms !== 0) this.glide(id, next.speed_px_ms, now_ms)
    })
  }

  private wheeled = (event: WheelEvent) => {
    const on_canvas = event.target instanceof Element && event.target.closest('.tl-canvas')

    // With a modifier the wheel zooms the canvas, over a block as anywhere.
    if (!on_canvas || event.ctrlKey || event.metaKey) return

    const same = this.wheel !== null && event.timeStamp - this.wheel.at_ms < wheel_gesture_ms
    const block = same ? this.wheel!.block : this.wheel_begin(event)
    this.wheel = { block, at_ms: event.timeStamp }

    if (block === null) return

    const { id, shown, unit_px } = block
    const page_px = shown.rows * shown.line_px * unit_px
    const delta_px = event.deltaY * [1, wheel_line_px, page_px][event.deltaMode]!
    this.rest()
    block_scroll_to(id, block_top_px(id, shown) + delta_px / unit_px, shown)
    event.preventDefault()
    event.stopPropagation()
  }

  // What a new wheel gesture is for: the block under it, when it scrolls mostly up or down
  // and the block has lines left that way. Otherwise the canvas, as before.
  private wheel_begin(event: WheelEvent): Under | null {
    const block = block_under(this.editor, event.clientX, event.clientY)

    if (block === null || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return null

    const top_px = block_top_px(block.id, block.shown)
    const room = event.deltaY < 0 ? top_px > 0 : top_px < window_top_max_px(block.shown)
    return room ? block : null
  }
}

// Scrolls the windowed blocks of `editor` by finger and wheel until the returned stop is called.
export function block_scroll_install(editor: Editor): () => void {
  return new BlockScroll(editor).listen()
}
