// One list of boards that a person can rearrange: press a board and hold, then drag it up or
// down the list. The rows change places under the finger; letting go keeps the order, and a
// press that never moves, or one cancelled, changes nothing. Alt with an arrow key moves the
// focused board one place. A list holds one project's boards, or the boards in none, and a
// board is dragged only within its own list: filing it elsewhere is the menu's Move.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { assert } from '../shared/assert'
import type { BoardSession } from '../shared/board_session'

// How long a press is held before it takes hold of the board.
export const reorder_hold_ms = 350

// A press that travels this far first is a scroll or a stray touch, not a hold.
const reorder_slop_px = 8

type Props = {
  boards: readonly BoardSession[]

  // Under a heading of its own, so set in from the rail's edge like a project's boards.
  headed?: boolean
  onOrder(boards: string[]): void
  row(session: BoardSession): ReactNode
}

type Drag = { id: string; pointer: number; x: number; y: number; timer: number; held: boolean }

export function BoardList({ boards, headed, onOrder, row }: Props) {
  const list = useRef<HTMLUListElement>(null)

  // The order under the finger while a board is held, and the board that is held.
  const [live, live_set] = useState<readonly string[] | null>(null)
  const [held, held_set] = useState<string | null>(null)
  const state = useRef({ boards, onOrder })
  state.current = { boards, onOrder }

  useEffect(() => {
    const element = list.current
    assert(element !== null, 'a list of boards is on the page')
    return reorder_listen(element, state, (order, id) => {
      live_set(order)
      held_set(id)
    })
  }, [])

  const ids = live ?? boards.map((board) => board.id)
  const shown = ids.flatMap((id) => boards.filter((board) => board.id === id))
  return (
    <ul className="rail__list" ref={list} data-headed={headed} data-holding={held ?? undefined}>
      {shown.map(row)}
    </ul>
  )
}

// Shows the order under the finger and the board that is held, or neither.
type Show = (order: readonly string[] | null, held: string | null) => void

type State = {
  current: {
    boards: readonly BoardSession[]
    onOrder(boards: string[]): void
  }
}

// Wires one list. Listeners are the element's own because a held touch must stop the page
// scrolling under it, which a passive listener cannot do.
function reorder_listen(list: HTMLUListElement, state: State, show: Show): () => void {
  const hold = new Hold(list, state, show)
  const heard: [string, (event: never) => void, AddEventListenerOptions?][] = [
    ['pointerdown', (event: PointerEvent) => hold.down(event)],
    ['pointermove', (event: PointerEvent) => hold.move(event)],
    ['pointerup', (event: PointerEvent) => hold.up(event)],
    ['pointercancel', () => hold.end(false)],
    ['click', (event: Event) => hold.still(event), { capture: true }],
    ['touchmove', (event: Event) => hold.still(event), { passive: false }],
    ['contextmenu', (event: Event) => hold.still(event)],
    ['dragstart', (event: Event) => hold.still(event)],
    ['keydown', (event: KeyboardEvent) => reorder_keys(event, list, state)],
  ]

  for (const [type, listener, options] of heard) {
    list.addEventListener(type, listener as EventListener, options)
  }

  return () => {
    hold.end(false)

    for (const [type, listener, options] of heard) {
      list.removeEventListener(type, listener as EventListener, options)
    }
  }
}

// One press on one list: waiting to take hold, holding, or neither.
class Hold {
  private drag: Drag | null = null
  private order: string[] = []

  // Letting go of a held board ends in a click on its row: that is not a choice of board.
  private dropped = false

  constructor(
    private readonly list: HTMLUListElement,
    private readonly state: State,
    private readonly show: Show,
  ) {}

  private rows(): HTMLElement[] {
    return [...this.list.querySelectorAll<HTMLElement>(':scope > [data-board]')]
  }

  private row(id: string): HTMLElement | undefined {
    return this.rows().find((candidate) => candidate.dataset.board === id)
  }

  down(event: PointerEvent): void {
    const link = (event.target as Element).closest('.rail__link')
    const id = link?.closest<HTMLElement>('[data-board]')?.dataset.board

    if (this.drag !== null || id === undefined || event.button !== 0 || !event.isPrimary) return

    const pointer = event.pointerId
    const timer = window.setTimeout(() => this.take(pointer), reorder_hold_ms)
    this.drag = { id, pointer, x: event.clientX, y: event.clientY, timer, held: false }
  }

  // The press has been held long enough: the board is lifted, and now follows the pointer.
  private take(pointer: number): void {
    const drag = this.drag

    if (drag === null || drag.pointer !== pointer) return

    drag.held = true
    this.order = this.state.current.boards.map((board) => board.id)
    assert(this.order.includes(drag.id), 'the held board is in its list')
    this.list.setPointerCapture(pointer)
    this.row(drag.id)?.setAttribute('data-held', 'true')
    this.show(this.order, drag.id)
  }

  move(event: PointerEvent): void {
    const drag = this.drag

    if (drag === null || event.pointerId !== drag.pointer) return

    if (!drag.held) {
      const far = Math.hypot(event.clientX - drag.x, event.clientY - drag.y) > reorder_slop_px

      if (far) this.end(false)

      return
    }

    const next = reorder_at(this.order, drag.id, event.clientY, this.rows())

    if (next === null) return

    this.order = next
    this.show(next, drag.id)
  }

  up(event: PointerEvent): void {
    if (this.drag === null || event.pointerId !== this.drag.pointer) return

    this.dropped = this.drag.held
    window.setTimeout(() => (this.dropped = false), 0)
    this.end(true)
  }

  // Lets go. The order is kept only when the press was let go where it was held.
  end(commit: boolean): void {
    const drag = this.drag

    if (drag === null) return

    window.clearTimeout(drag.timer)
    this.drag = null

    if (!drag.held) return

    if (this.list.hasPointerCapture(drag.pointer)) this.list.releasePointerCapture(drag.pointer)

    const before = this.state.current.boards.map((board) => board.id)
    this.row(drag.id)?.removeAttribute('data-held')
    this.show(null, null)

    if (commit && this.order.join() !== before.join()) this.state.current.onOrder(this.order)
  }

  // While a board is held the page does not scroll, open a link's menu or drag the link.
  still(event: Event): void {
    const click = this.dropped && event.type === 'click'

    if (this.drag?.held || click) event.preventDefault()

    if (click) event.stopPropagation()
  }
}

// The order with `id` moved to where the pointer is: past each row whose middle it has
// crossed. Null when the held board stays where it is.
export function reorder_at(
  order: readonly string[],
  id: string,
  y: number,
  rows: readonly HTMLElement[],
): string[] | null {
  const from = order.indexOf(id)
  assert(from >= 0, 'the held board is in the order')
  let to = from

  for (const row of rows) {
    const index = order.indexOf(row.dataset.board ?? '')
    const box = row.getBoundingClientRect()
    const middle = box.top + box.height / 2

    if (index > to && y > middle) to = index

    if (index >= 0 && index < to && y < middle) to = Math.min(to, index)
  }

  if (to === from) return null

  const next = order.filter((other) => other !== id)
  next.splice(to, 0, id)
  assert(next.length === order.length, 'a drag adds and removes no board')
  return next
}

// Alt with an arrow moves the focused board one place, and keeps the focus on it.
function reorder_keys(event: KeyboardEvent, list: HTMLUListElement, state: State): void {
  const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
  const row = (event.target as Element).closest<HTMLElement>('.rail__link')?.closest('li')
  const id = row?.dataset.board

  if (step === 0 || !event.altKey || id === undefined) return

  const order = state.current.boards.map((board) => board.id)
  const from = order.indexOf(id)
  const to = from + step
  event.preventDefault()

  if (from < 0 || to < 0 || to >= order.length) return

  order.splice(from, 1)
  order.splice(to, 0, id)
  state.current.onOrder(order)
  window.requestAnimationFrame(() => {
    list.querySelector<HTMLElement>(`[data-board="${id}"] .rail__link`)?.focus()
  })
}
