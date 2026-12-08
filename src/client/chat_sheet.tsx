// On a narrow screen, as a phone's held upright, the chat is a sheet from the bottom, the long
// side, as it comes from the right of a wide screen (`styles.css`). It rests halfway, the canvas
// in sight above it, or pulled up, the whole screen. Its grip along the top follows a finger up
// or down. Let go, the sheet goes to the nearer rest, or the way it was flung; pulled far or fast
// enough below halfway, the chat is put away, as a pull on the wide chat's edge does (`pull.ts`).
// Pressed, the grip takes the sheet to its other rest. Resting halfway, the sheet also rises
// after a finger drawn up anywhere on it, as a sheet on the phone itself does: the messages
// scroll once it is up, and a finger drawn down scrolls them at once.

import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react'
import { assert } from '../shared/assert'
import { pull_away, pull_fast_px_per_ms, pull_move, pull_start, type Pull } from './pull'

// Narrow, and tall enough for a sheet, as `styles.css` has it.
export const sheet_query = '(max-width: 720px) and (min-height: 481px)'

// Where the sheet's top rests halfway, as a share of the board's height: `top: 46%` in
// `styles.css`.
export const sheet_half_top = 0.46

export type SheetRest = 'half' | 'full'

// A finger that moves less than this is pressing the grip, not pulling it.
const press_slop_px = 10

// A finger still this long before it lifts has stopped: it flings nothing.
const rest_ms = 50

// Where a sheet goes, let go with its top `top` px down a board `height` px tall, at `speed`
// px/ms (downward positive): to a rest, or away.
export function sheet_after(top: number, height: number, speed: number): SheetRest | 'away' {
  assert(height > 0, 'a board has a height')
  assert(Number.isFinite(top) && Number.isFinite(speed), 'a pull is measured')
  const half = height * sheet_half_top

  if (pull_away(top - half, speed)) return 'away'

  if (speed <= -pull_fast_px_per_ms) return 'full'

  if (speed >= pull_fast_px_per_ms) return 'half'

  return top < half / 2 ? 'full' : 'half'
}

type Props = {
  rest: SheetRest
  rest_set: (rest: SheetRest) => void
  controls: string
  close: () => void
}

type Drag = { id: number; y: number; top: number; height: number; pull: Pull; moved: boolean }

type Go = (after: SheetRest | 'away') => void

const drawer_of = (grip: HTMLElement) => {
  const found = grip.closest<HTMLElement>('.drawer')
  assert(found !== null, 'the grip belongs to the drawer')
  return found
}

const board_of = (node: HTMLElement) => {
  const found = node.closest<HTMLElement>('.board')
  assert(found !== null, 'the sheet belongs to a board')
  return found
}

// The sheet back where its rest puts it, gliding there from wherever the finger left it.
function settle(drawer: HTMLElement) {
  drawer.removeAttribute('data-pulling')
  drawer.style.removeProperty('top')
}

// A finger down at `y`: where the sheet and the finger were, to follow it from there.
function drag_begin(drawer: HTMLElement, id: number, y: number, at_ms: number): Drag {
  const board = board_of(drawer).getBoundingClientRect()
  assert(board.height > 0, 'the board the sheet is on has a height')
  return {
    id,
    y,
    top: drawer.getBoundingClientRect().top - board.top,
    height: board.height,
    pull: pull_start(y, at_ms),
    moved: false,
  }
}

// Where the sheet's top is under a finger at `y`, on the board.
const drag_top = (drag: Drag, y: number) =>
  Math.max(0, Math.min(drag.height, drag.top + y - drag.y))

// The sheet under a finger at `y`, following it.
function drag_follow(drawer: HTMLElement, drag: Drag, y: number, at_ms: number) {
  drag.moved = true
  drag.pull = pull_move(drag.pull, y, at_ms)
  drawer.setAttribute('data-pulling', 'true')
  drawer.style.top = `${drag_top(drag, y)}px`
}

// The finger lifted at `y`: where the sheet goes. Put away, it slides off downward from where
// the finger left it; else it glides to its rest.
function drag_end(drawer: HTMLElement, drag: Drag, y: number, at_ms: number) {
  assert(drag.moved, 'a sheet is let go once it has followed a finger')
  const still = at_ms - drag.pull.at_ms > rest_ms
  const after = sheet_after(drag_top(drag, y), drag.height, still ? 0 : drag.pull.speed)

  if (after !== 'away') settle(drawer)

  return after
}

// A pointer the browser no longer tracks cannot be held; the drag goes on without.
function hold(node: HTMLElement, id: number) {
  try {
    node.setPointerCapture(id)
  } catch {
    // Nothing to hold.
  }
}

// Where a key on the grip takes the sheet, or null for a key that is not the grip's.
function key_after(key: string, rest: SheetRest): SheetRest | 'away' | null {
  if (key === 'ArrowUp' || key === 'Home') return 'full'

  if (key === 'ArrowDown') return rest === 'full' ? 'half' : 'away'

  if (key === 'End') return 'away'

  if (key === 'Enter' || key === ' ') return rest === 'half' ? 'full' : 'half'

  return null
}

// A finger on the grip: the sheet follows it, and goes to a rest or away when it lifts.
function use_grip_drag(rest: SheetRest, go: Go) {
  const drag = useRef<Drag | null>(null)

  const track = (event: PointerEvent<HTMLDivElement>, end: boolean) => {
    const start = drag.current

    if (start?.id !== event.pointerId) return

    event.stopPropagation()
    const drawer = drawer_of(event.currentTarget)

    if (!end) {
      if (!start.moved && Math.abs(event.clientY - start.y) < press_slop_px) return

      return drag_follow(drawer, start, event.clientY, event.timeStamp)
    }

    drag.current = null

    if (!start.moved) return go(rest === 'half' ? 'full' : 'half')

    go(drag_end(drawer, start, event.clientY, event.timeStamp))
  }

  return {
    dragging: () => drag.current !== null,
    handlers: {
      onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
        if (!event.isPrimary || event.button !== 0 || drag.current) return

        event.preventDefault()
        event.stopPropagation()
        event.currentTarget.focus({ preventScroll: true })
        event.currentTarget.setPointerCapture(event.pointerId)
        const drawer = drawer_of(event.currentTarget)
        drag.current = drag_begin(drawer, event.pointerId, event.clientY, event.timeStamp)
      },
      onPointerMove: (event: PointerEvent<HTMLDivElement>) => track(event, false),
      onPointerUp: (event: PointerEvent<HTMLDivElement>) => track(event, true),
      onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => {
        if (drag.current?.id !== event.pointerId) return

        drag.current = null
        settle(drawer_of(event.currentTarget))
      },
    },
  }
}

// Whether a finger `dx`, `dy` px from where it came down on the sheet raises it: drawn up more
// than sideways. Null while it has not moved, to be told by its first move. Told at once, as
// the browser starts to scroll under a finger whose first move it is not told to keep.
export function sheet_raised_by(dx: number, dy: number): boolean | null {
  assert(Number.isFinite(dx) && Number.isFinite(dy), 'a finger is measured')

  if (dx === 0 && dy === 0) return null

  return dy < 0 && -dy > Math.abs(dx)
}

// What a finger on the sheet's body leaves alone: the grip, which has its own; a sheet risen
// over the chat, which has its own pull and scroll; and words being typed, which scroll and are
// chosen under a finger.
function body_owns(target: EventTarget | null) {
  if (!(target instanceof Element)) return false

  if (target.closest('.sheet-edge, .bottom-sheet, .bottom-sheet__tint') !== null) return false

  const typing = target.closest('input, textarea, [contenteditable]:not([contenteditable="false"])')
  return typing === null || !typing.contains(document.activeElement)
}

type BodyPress = { id: number; x: number; y: number; at_ms: number; drag: Drag | null }

// What the body's finger reads as the sheet is used: where it rests, whether the grip has a
// finger already, and what to do with the sheet once it is let go.
type Sheet = { rest: () => SheetRest; grip_held: () => boolean; go: () => Go }

// A finger on the body of a sheet resting halfway, anywhere but where `body_owns` says: drawn
// up first, the sheet follows it from then as it follows the grip, and the browser is kept from
// scrolling the messages under it. Drawn down or sideways first, it is the browser's. A raise
// ends in no click on what it started on.
class BodyFinger {
  private press: BodyPress | null = null
  private raised = false

  constructor(
    private readonly drawer: HTMLElement,
    private readonly sheet: Sheet,
  ) {}

  down(event: globalThis.PointerEvent) {
    this.raised = false
    const free = this.press === null && event.isPrimary && event.pointerType !== 'mouse'
    const { rest, grip_held } = this.sheet

    if (!free || rest() !== 'half' || grip_held() || !body_owns(event.target)) return

    const { pointerId: id, clientX: x, clientY: y, timeStamp: at_ms } = event
    this.press = { id, x, y, at_ms, drag: null }
  }

  move(event: globalThis.PointerEvent) {
    const drag = this.decide(event.pointerId, event.clientX, event.clientY)

    if (drag !== null) drag_follow(this.drawer, drag, event.clientY, event.timeStamp)
  }

  up(event: globalThis.PointerEvent) {
    const press = this.press

    if (press?.id !== event.pointerId) return

    this.press = null

    if (press.drag === null) return

    const { clientY: y, timeStamp: at_ms } = event

    if (!press.drag.moved) drag_follow(this.drawer, press.drag, y, at_ms)

    this.sheet.go()(drag_end(this.drawer, press.drag, y, at_ms))
  }

  cancel(event: globalThis.PointerEvent) {
    if (this.press?.id !== event.pointerId) return

    this.end()
  }

  // The browser scrolls under a finger whose first move it is not told to keep.
  touch_move(event: TouchEvent) {
    const touch = event.changedTouches[0]

    if (this.press === null || touch === undefined || !event.cancelable) return

    if (this.decide(this.press.id, touch.clientX, touch.clientY) !== null) event.preventDefault()
  }

  click(event: Event) {
    if (!this.raised) return

    this.raised = false
    event.preventDefault()
    event.stopPropagation()
  }

  // No finger: a sheet it held settles at its rest.
  end() {
    const drag = this.press?.drag ?? null
    this.press = null

    if (drag !== null) settle(this.drawer)
  }

  // The drag of finger `id` at `x`, `y`, once its first move says it raises the sheet, or null.
  private decide(id: number, x: number, y: number): Drag | null {
    const press = this.press

    if (press?.id !== id) return null

    if (press.drag !== null) return press.drag

    const raises = sheet_raised_by(x - press.x, y - press.y)

    if (raises !== true) {
      if (raises === false) this.press = null

      return null
    }

    press.drag = drag_begin(this.drawer, id, press.y, press.at_ms)
    this.raised = true
    hold(this.drawer, id)
    return press.drag
  }
}

// Listens for a finger on the body of the sheet `drawer`. Returns how to stop listening.
function body_listen(drawer: HTMLElement, sheet: Sheet): () => void {
  const finger = new BodyFinger(drawer, sheet)
  const heard: [string, (event: never) => void, AddEventListenerOptions?][] = [
    ['pointerdown', (event: globalThis.PointerEvent) => finger.down(event)],
    ['pointermove', (event: globalThis.PointerEvent) => finger.move(event)],
    ['pointerup', (event: globalThis.PointerEvent) => finger.up(event)],
    ['pointercancel', (event: globalThis.PointerEvent) => finger.cancel(event)],
    ['touchmove', (event: TouchEvent) => finger.touch_move(event), { passive: false }],
    ['click', (event: Event) => finger.click(event), { capture: true }],
  ]

  for (const [type, listener, options] of heard) {
    drawer.addEventListener(type, listener as EventListener, options)
  }

  return () => {
    finger.end()

    for (const [type, listener, options] of heard) {
      drawer.removeEventListener(type, listener as EventListener, options)
    }
  }
}

export function SheetEdge({ rest, rest_set, controls, close }: Props) {
  const grip = useRef<HTMLDivElement>(null)
  const go: Go = (after) => (after === 'away' ? close() : rest_set(after))
  const { dragging, handlers } = use_grip_drag(rest, go)

  // What the body's listener reads as the sheet is used, the listener itself staying put.
  const now = useRef({ rest, dragging, go })
  now.current = { rest, dragging, go }
  useEffect(() => {
    assert(grip.current !== null, 'the grip is on screen')
    return body_listen(drawer_of(grip.current), {
      rest: () => now.current.rest,
      grip_held: () => now.current.dragging(),
      go: () => now.current.go,
    })
  }, [])

  // The board says where the sheet rests, for the canvas above it to give up only that much.
  useLayoutEffect(() => {
    assert(grip.current !== null, 'the grip is on screen')
    const board = board_of(grip.current)
    board.dataset.sheet = rest
    return () => {
      delete board.dataset.sheet
    }
  }, [rest])

  const key_down = (event: KeyboardEvent<HTMLDivElement>) => {
    const after = key_after(event.key, rest)

    if (after === null || dragging()) return

    event.preventDefault()
    event.stopPropagation()
    go(after)
  }

  return (
    <div
      ref={grip}
      className="sheet-edge"
      role="separator"
      tabIndex={0}
      aria-label="Chat height"
      aria-orientation="horizontal"
      aria-controls={controls}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={rest === 'full' ? 100 : Math.round((1 - sheet_half_top) * 100)}
      aria-valuetext={rest === 'full' ? 'The whole screen' : 'Half the screen'}
      {...handlers}
      onKeyDown={key_down}
    />
  )
}
