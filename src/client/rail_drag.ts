// Moving boards and projects about the list of boards by hand. Press a board, or a project's
// name, and hold: it lifts where it is. Slid up or down, it latches into one place after
// another, the rest of the list making room, and never leaves the list: a finger that strays
// sideways moves nothing. Over a project's name it goes in at the top, and a folded project
// opens when held over a moment. Near the list's top or bottom the list scrolls; standing in a
// project, above the list is the level up, and held there a moment, the list rises to it.
// Letting go keeps the place; a press cancelled changes nothing. A hold let go without moving
// brings the row's menu instead, as a right-click does, and Shift+F10 or the menu key on the
// focused row. Alt with an arrow key moves the focused board or project one place the same way.
// Rows glide from place to place rather than jump, and so does the held one as it latches.

import { useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { assert } from '../shared/assert'
import type { Filing } from '../shared/board_project'
import { laid_top, reflow } from './motion'
import {
  filing_with,
  place_last,
  place_of,
  place_over,
  places_same,
  type Held,
  type Over,
  type Place,
} from './rail_place'

// How long a press is held before it takes hold.
export const drag_hold_ms = 350

// A press that travels this far first is a scroll or a stray touch, not a hold.
const drag_slop_px = 8

// How long the held one waits over a folded project, or above the list, before it opens.
const drag_spring_ms = 600

// Within this of the list's top or bottom edge, the list scrolls, faster nearer the edge.
const drag_edge_px = 44
const drag_scroll_px_max = 12

// What the list shows while something is held: the filing as if let go now, the project whose
// name it is over, and whether it is above the list, to go up a level.
export type Drag = {
  readonly held: Held
  readonly filing: Filing
  readonly target: string | null
  readonly rising: boolean
}

export type DragWiring = {
  // The filing as it is listed now, and where the list stands.
  filing: Filing
  stand: string | null
  folded(project: string): boolean
  unfold(project: string): void

  // Stands the list one level up from where it stands.
  rise(): void

  // Keeps a move: `held` from `from` to `to`, which files everything as `next` has it.
  place(held: Held, from: Place, to: Place, next: Filing): void

  // Opens the menu of a row, or with null closes whichever is open.
  menu(held: Held | null): void
}

type Wired = { readonly current: DragWiring }

type Show = (drag: Drag | null, also?: () => void) => void

// Wires the list `nav`, once it is on the page, and gives what is held, if anything.
export function use_rail_drag(nav: HTMLElement | null, wiring: DragWiring): Drag | null {
  const [drag, drag_set] = useState<Drag | null>(null)
  const wired = useRef(wiring)
  wired.current = wiring
  useEffect(() => {
    if (nav === null) return

    // Shown at once, so that the next look at the list sees the held one where it latched,
    // with anything that changes with it, such as the move kept as it is let go.
    const show: Show = (next, also) => {
      const change = () => {
        also?.()
        drag_set(next)
      }
      relist(nav, change)
    }
    return drag_listen(nav, wired, show)
  }, [nav])
  return drag
}

// Listeners are the element's own because a held touch must stop the list scrolling under it,
// which a passive listener cannot do.
function drag_listen(nav: HTMLElement, wired: Wired, show: Show) {
  const slide = new Slide(nav, wired, show)
  const heard: [string, (event: never) => void, AddEventListenerOptions?][] = [
    ['pointerdown', (event: PointerEvent) => slide.down(event)],
    ['pointermove', (event: PointerEvent) => slide.move(event)],
    ['pointerup', (event: PointerEvent) => slide.up(event)],
    ['pointercancel', () => slide.end(false)],
    ['click', (event: Event) => slide.still(event), { capture: true }],
    ['touchmove', (event: Event) => slide.still(event), { passive: false }],
    ['contextmenu', (event: Event) => slide.context(event)],
    ['dragstart', (event: Event) => slide.still(event)],
    ['keydown', (event: KeyboardEvent) => row_keys(event, nav, wired.current)],
  ]

  for (const [type, listener, options] of heard) {
    nav.addEventListener(type, listener as EventListener, options)
  }

  return () => {
    slide.end(false, true)

    for (const [type, listener, options] of heard) {
      nav.removeEventListener(type, listener as EventListener, options)
    }
  }
}

// A press, and once it has taken hold, whether the finger has moved from where it pressed.
type Press = {
  held: Held
  pointer: number
  x: number
  y: number
  timer: number
  taken: boolean
  moved: boolean
}

// One press on the list: waiting to take hold, holding, or neither.
class Slide {
  private press: Press | null = null

  // While held: the filing it was lifted from, where it was and where it is now, and what the
  // list shows.
  private lifted: Filing | null = null
  private from: Place = { to: null, index: 0 }
  private at: Place = { to: null, index: 0 }
  private shown: Drag | null = null
  private y = 0
  private frame = 0

  // A folded project, or the level up, waiting to open while the held one stays over it.
  private spring: { key: string; timer: number } | null = null

  // Letting go of a held one ends in a click on its link: that is not a choice of board.
  private dropped = false

  constructor(
    private readonly nav: HTMLElement,
    private readonly wired: Wired,
    private readonly show: Show,
  ) {}

  down(event: PointerEvent): void {
    const held = held_at(event.target as Element)

    if (this.press !== null || held === null || event.button !== 0 || !event.isPrimary) return

    const pointer = event.pointerId
    const timer = window.setTimeout(() => this.take(pointer), drag_hold_ms)
    const { clientX: x, clientY: y } = event
    this.press = { held, pointer, x, y, timer, taken: false, moved: false }
  }

  // The press has been held long enough: the held one lifts where it is, and any open menu
  // closes, so the row lifts alone.
  private take(pointer: number): void {
    const press = this.press

    if (press === null || press.pointer !== pointer) return

    press.taken = true
    const { filing } = this.wired.current
    this.lifted = filing
    this.from = place_of(filing, press.held)
    this.at = this.from
    this.y = press.y
    this.nav.setPointerCapture(pointer)
    this.shown = { held: press.held, filing, target: null, rising: false }
    this.show(this.shown, () => this.wired.current.menu(null))
    this.frame = window.requestAnimationFrame(() => this.step())
  }

  move(event: PointerEvent): void {
    const press = this.press

    if (press === null || event.pointerId !== press.pointer) return

    const strayed = Math.hypot(event.clientX - press.x, event.clientY - press.y) > drag_slop_px

    if (press.taken) {
      this.y = event.clientY
      press.moved ||= strayed
      return
    }

    if (strayed) this.end(false)
  }

  // Once a frame while held: the list scrolls near an edge, and the held one latches to where
  // the finger is. Only a finger that has moved scrolls it: a row held still at the list's foot,
  // for its menu, slid away under the finger, and the list moved as the menu opened.
  private step(): void {
    const press = this.press

    if (press?.taken !== true) return

    const { stand } = this.wired.current
    const rising = stand !== null && this.y < this.nav.getBoundingClientRect().top

    if (!rising && press.moved) this.scroll()

    this.latch(rising)
    this.frame = window.requestAnimationFrame(() => this.step())
  }

  private scroll(): void {
    const box = this.nav.getBoundingClientRect()
    const above = box.top + drag_edge_px - this.y
    const below = this.y - (box.bottom - drag_edge_px)
    const near = Math.max(above, below)

    if (near <= 0) return

    const speed = Math.ceil((Math.min(near, drag_edge_px) / drag_edge_px) * drag_scroll_px_max)
    this.nav.scrollTop += above > 0 ? -speed : speed
  }

  private latch(rising: boolean): void {
    const press = this.press
    const lifted = this.lifted
    assert(press !== null && press.taken && lifted !== null, 'only a held one latches')
    const { stand } = this.wired.current

    if (rising) {
      this.spring_to('rise', () => this.wired.current.rise())
      this.reveal(press.held, lifted, null, true)
      return
    }

    const hit = row_hit(this.nav, this.y)

    // Over itself it stays where it latched, and a folded project it is in keeps opening.
    if (hit === null) {
      this.reveal(press.held, lifted, this.shown?.target ?? null, false)
      return
    }

    const place = place_over(lifted, press.held, hit.over, hit.lower, stand)

    if (place !== null) this.at = place

    const target =
      hit.over.kind === 'project' && place !== null && place.to === hit.over.id && place.index === 0
        ? hit.over.id
        : null

    if (target !== null && this.wired.current.folded(target)) {
      this.spring_to(target, () => this.wired.current.unfold(target))
    } else {
      this.spring_to(null, () => {})
    }

    this.reveal(press.held, lifted, target, false)
  }

  // Shows the held one at `this.at`, when that, the target or rising has changed.
  private reveal(held: Held, lifted: Filing, target: string | null, rising: boolean): void {
    const shown = this.shown
    const same =
      shown !== null &&
      shown.target === target &&
      shown.rising === rising &&
      places_same(place_of(shown.filing, held), this.at)

    if (same) return

    this.shown = { held, filing: filing_with(lifted, held, this.at), target, rising }
    this.show(this.shown)
  }

  // Waits over `key` before running `open`, once; another key, or null, stops the wait.
  private spring_to(key: string | null, open: () => void): void {
    if (this.spring?.key === key) return

    if (this.spring !== null) window.clearTimeout(this.spring.timer)

    this.spring = null

    if (key === null) return

    // Once open, a wait over the same place starts again: above the list, it rises level by level.
    const timer = window.setTimeout(() => {
      this.spring = null
      open()
    }, drag_spring_ms)
    this.spring = { key, timer }
  }

  up(event: PointerEvent): void {
    if (this.press === null || event.pointerId !== this.press.pointer) return

    this.dropped = this.press.taken
    window.setTimeout(() => (this.dropped = false), 0)
    this.end(true)
  }

  // Lets go. The place is kept only when the press was let go where it was held; one let go
  // where it lifted, never moved, opens its row's menu. Quietly, as the list leaves the page,
  // nothing is shown.
  end(commit: boolean, quiet = false): void {
    const press = this.press

    if (press === null) return

    window.clearTimeout(press.timer)
    window.cancelAnimationFrame(this.frame)
    this.spring_to(null, () => {})
    this.press = null

    if (!press.taken) return

    if (this.nav.hasPointerCapture(press.pointer)) this.nav.releasePointerCapture(press.pointer)

    const shown = this.shown
    const { from, at } = this
    this.shown = null
    this.lifted = null

    if (quiet) return

    // Kept where it latched in the same showing as it is set down, so it never shows where it
    // was in between.
    const kept = commit && shown !== null && !places_same(from, at) ? shown : null
    const asked = commit && kept === null && !press.moved

    this.show(null, () => {
      if (kept !== null) this.keep(press.held, from, at, kept.filing)

      if (asked) this.wired.current.menu(press.held)
    })
  }

  // A project counts boards, not projects: one let go in a folded project opens it, so the
  // project put there can be seen.
  private keep(held: Held, from: Place, at: Place, filing: Filing): void {
    const wiring = this.wired.current

    if (held.kind === 'project' && at.to !== null && wiring.folded(at.to)) wiring.unfold(at.to)

    wiring.place(held, from, at, filing)
  }

  // A right-click, or a Mac's Control-click, brings a row's menu at once, in place of the
  // browser's own; a press that was waiting to take hold is no hold. While something is held,
  // or over an open menu, the browser's menu stays away.
  context(event: Event): void {
    if (this.press?.taken === true) return event.preventDefault()

    const target = event.target as Element

    if (target.closest('.rail__menu') !== null) return event.preventDefault()

    const held = held_at(target)

    if (held === null) return

    event.preventDefault()
    this.end(false)
    this.wired.current.menu(held)
  }

  // While something is held the list does not scroll under the finger, open a link's menu or
  // drag the link.
  still(event: Event): void {
    const click = this.dropped && event.type === 'click'

    if (this.press?.taken === true || click) event.preventDefault()

    if (click) event.stopPropagation()
  }
}

// The board or project a press on `target` takes hold of: a board by its link, a project by
// its name.
function held_at(target: Element): Held | null {
  const board = target.closest('.rail__link')?.closest<HTMLElement>('[data-board]')?.dataset.board

  if (board !== undefined) return { kind: 'board', id: board }

  const head = target.closest('.rail__project-open')?.closest<HTMLElement>('[data-project]')
  const project = head?.dataset.project
  return project === undefined ? null : { kind: 'project', id: project }
}

type Row = { element: HTMLElement; over: Over; held: boolean }

// The rows of the list a held one can latch beside, top first: boards, project names and the
// heading over the boards in no project. Rows folded away are not among them.
function rows_of(nav: HTMLElement): Row[] {
  const found = nav.querySelectorAll<HTMLElement>('[data-board], [data-project], [data-loose]')
  return [...found].flatMap((element): Row[] => {
    if (element.closest('.fold[data-open="false"]') !== null) return []

    const { board, project } = element.dataset
    const over: Over =
      board !== undefined
        ? { kind: 'board', id: board }
        : project !== undefined
          ? { kind: 'project', id: project }
          : { kind: 'loose' }
    const held = element.closest('[data-held]') !== null
    return [{ element, over, held }]
  })
}

// Changes the list at once, its rows gliding to where the change puts them.
function relist(nav: HTMLElement, change: () => void): void {
  const rows = () => glides_of(nav)
  reflow(nav, rows, () => flushSync(change))
}

// What glides as the list changes, by key: its rows, and the words of an empty project.
function glides_of(nav: HTMLElement): Map<string, HTMLElement> {
  const glides = new Map<string, HTMLElement>()

  for (const { element, over } of rows_of(nav)) {
    const row = over.kind === 'board' || over.kind === 'project' ? over.id : ''
    glides.set(`${over.kind}:${row}`, element)
  }

  for (const element of nav.querySelectorAll<HTMLElement>('[data-glide]')) {
    if (element.closest('.fold[data-open="false"]') === null) {
      glides.set(`glide:${element.dataset.glide}`, element)
    }
  }

  return glides
}

// What the finger at `y` is over, and whether in its lower half; null over the held one itself.
// Between two rows, it is over the one above; below them all, over the end of the list. Rows
// count where they stand, not where they are seen gliding there.
function row_hit(nav: HTMLElement, y: number): { over: Over; lower: boolean } | null {
  const rows = rows_of(nav)
  let hit: { row: Row; box: Box } | null = null

  for (const row of rows) {
    const box = box_standing(row.element, nav)

    if (box.height === 0) continue

    if (box.top > y) {
      hit ??= { row, box }
      break
    }

    hit = { row, box }
  }

  if (hit === null) return { over: { kind: 'end' }, lower: true }

  const { row, box } = hit

  if (row.held) return null

  if (y >= box.bottom && row === rows.at(-1)) return { over: { kind: 'end' }, lower: true }

  return { over: row.over, lower: y > box.top + box.height / 2 }
}

type Box = { top: number; bottom: number; height: number }

function box_standing(element: HTMLElement, nav: HTMLElement): Box {
  const top = laid_top(element, nav)
  const height = element.offsetHeight
  return { top, bottom: top + height, height }
}

// Shift+F10 or the menu key opens the focused row's menu; Alt with an arrow moves it.
function row_keys(event: KeyboardEvent, nav: HTMLElement, wiring: DragWiring): void {
  const asked = event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')

  if (!asked) return drag_keys(event, nav, wiring)

  const held = held_at(event.target as Element)

  if (held === null) return

  event.preventDefault()
  wiring.menu(held)
}

// Alt with an arrow moves the focused board or project to the next place up or down the list,
// and keeps the focus on it.
function drag_keys(event: KeyboardEvent, nav: HTMLElement, wiring: DragWiring): void {
  const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
  const held = step === 0 || !event.altKey ? null : held_at(event.target as Element)

  if (held === null) return

  event.preventDefault()
  const own = (event.target as Element).closest<HTMLElement>('[data-board], [data-project]')
  const section = held.kind === 'project' ? own?.closest('section') : null
  const rows = rows_of(nav).filter(
    (row) => row.element === own || !(section?.contains(row.element) ?? false),
  )
  const from = place_of(wiring.filing, held)
  const at = rows.findIndex((row) => row.element === own)
  assert(at >= 0, 'the focused one is a row of the list')

  // Each row past it offers the place on its near side first, then the one on its far side.
  // Going up into a folded project, the near side is its end.
  for (let index = at + step; index >= 0 && index < rows.length; index += step) {
    for (const lower of step < 0 ? [true, false] : [false, true]) {
      const over = rows[index]!.over
      const near = over.kind === 'project' && step < 0 && wiring.folded(over.id)
      const found = place_over(wiring.filing, held, over, lower, wiring.stand)
      const place =
        near && found?.to === over.id ? place_last(wiring.filing, held, over.id) : found

      if (place === null || places_same(place, from)) continue

      const change = () => {
        if (place.to !== null && wiring.folded(place.to)) wiring.unfold(place.to)

        wiring.place(held, from, place, filing_with(wiring.filing, held, place))
      }
      relist(nav, change)
      focus_held(nav, held)
      return
    }
  }
}

function focus_held(nav: HTMLElement, held: Held): void {
  const selector =
    held.kind === 'board'
      ? `[data-board="${held.id}"] .rail__link`
      : `[data-project="${held.id}"] .rail__project-open`
  nav.querySelector<HTMLElement>(selector)?.focus()
}
