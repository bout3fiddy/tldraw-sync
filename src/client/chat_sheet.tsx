// On a narrow screen, as a phone's held upright, the chat is a sheet from the bottom, the long
// side, as it comes from the right of a wide screen (`styles.css`). It rests halfway, the canvas
// in sight above it, or pulled up, the whole screen. Its grip along the top follows a finger up
// or down. Let go, the sheet goes to the nearer rest, or the way it was flung; pulled far or fast
// enough below halfway, the chat is put away, as a pull on the wide chat's edge does (`pull.ts`).
// Pressed, the grip takes the sheet to its other rest.

import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react'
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

// A finger down on the grip: where the sheet and the finger were, to follow it from there.
function drag_begin(event: PointerEvent<HTMLDivElement>): Drag {
  event.currentTarget.focus({ preventScroll: true })
  event.currentTarget.setPointerCapture(event.pointerId)
  const drawer = drawer_of(event.currentTarget)
  const board = board_of(drawer).getBoundingClientRect()
  assert(board.height > 0, 'the board the sheet is on has a height')
  return {
    id: event.pointerId,
    y: event.clientY,
    top: drawer.getBoundingClientRect().top - board.top,
    height: board.height,
    pull: pull_start(event.clientY, event.timeStamp),
    moved: false,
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
function use_grip_drag(rest: SheetRest, go: (after: SheetRest | 'away') => void) {
  const drag = useRef<Drag | null>(null)

  const track = (event: PointerEvent<HTMLDivElement>, end: boolean) => {
    const start = drag.current

    if (start?.id !== event.pointerId) return

    event.stopPropagation()
    const drawer = drawer_of(event.currentTarget)
    const top = Math.max(0, Math.min(start.height, start.top + event.clientY - start.y))

    if (!end) {
      if (!start.moved && Math.abs(event.clientY - start.y) < press_slop_px) return

      start.moved = true
      start.pull = pull_move(start.pull, event.clientY, event.timeStamp)
      drawer.setAttribute('data-pulling', 'true')
      drawer.style.top = `${top}px`
      return
    }

    drag.current = null

    if (!start.moved) return go(rest === 'half' ? 'full' : 'half')

    const still = event.timeStamp - start.pull.at_ms > rest_ms
    const after = sheet_after(top, start.height, still ? 0 : start.pull.speed)

    // Put away, it slides off downward from where the finger left it.
    if (after !== 'away') settle(drawer)

    go(after)
  }

  return {
    dragging: () => drag.current !== null,
    handlers: {
      onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
        if (!event.isPrimary || event.button !== 0 || drag.current) return

        event.preventDefault()
        event.stopPropagation()
        drag.current = drag_begin(event)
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

export function SheetEdge({ rest, rest_set, controls, close }: Props) {
  const grip = useRef<HTMLDivElement>(null)
  const go = (after: SheetRest | 'away') => (after === 'away' ? close() : rest_set(after))
  const { dragging, handlers } = use_grip_drag(rest, go)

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
