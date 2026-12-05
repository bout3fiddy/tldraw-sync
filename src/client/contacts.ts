// Every finger, Pencil tip and mouse button on the page, kept in one place. A browser does not
// always say when a contact ends: a pointer-up is lost when the Pencil lifts over a sheet, when
// the page is hidden mid-stroke, when capture moves. Each part of the board that needed to
// know used to keep its own idea of what was down and its own repair for a lost lift. Now
// there is one list, one set of rules for ending a contact, and everything else is told.
//
//   - A contact ends on its lift, on a cancel, or when capture is lost with nothing pressed.
//   - A new primary contact of a type ends every earlier contact of that type: a second
//     "first finger" proves the first one's lift was lost.
//   - Losing the window (a blur of a page not framed, a hidden or unloading page) ends them all.
//   - Each contact that began is reported ended exactly once, with why.
//
// `contacts_step` is the rule, as a pure function. `contacts_listen` feeds it the window's
// pointer events and tells its listeners.

import { assert } from '../shared/assert'

// A tap: one contact alone on the page, lifted soon, where it went down.
export const tap_slop_px = 8
export const tap_duration_ms_max = 500

// More simultaneous contacts than hands have. Past it the oldest is ended, never kept.
export const contacts_live_max = 16

export type Contact = {
  // Unique for the page's life, unlike a pointer id, which the browser reuses.
  readonly serial: number
  readonly id: number
  readonly type: string
  readonly primary: boolean
  readonly button: number
  readonly x: number
  readonly y: number
  readonly at_ms: number
  readonly target: unknown

  // Nothing else was down when it began, and nothing else has gone down since.
  readonly alone: boolean
  readonly moved: boolean
}

export type ContactsState = { readonly live: readonly Contact[]; readonly serial_next: number }

export type ContactEvent =
  | {
      readonly kind: 'down'
      readonly id: number
      readonly type: string
      readonly primary: boolean
      readonly button: number
      readonly x: number
      readonly y: number
      readonly at_ms: number
      readonly target: unknown
    }
  | { readonly kind: 'move'; readonly id: number; readonly x: number; readonly y: number }
  | {
      readonly kind: 'up'
      readonly id: number
      readonly x: number
      readonly y: number
      readonly at_ms: number
      readonly target: unknown
    }
  | { readonly kind: 'cancel'; readonly id: number }
  | { readonly kind: 'reset' }

export type EndReason = 'up' | 'cancel' | 'superseded' | 'reset' | 'overflow'

export type Ending = {
  readonly contact: Contact
  readonly reason: EndReason

  // Lifted as a tap. Where and on what it lifted, when it lifted at all.
  readonly tap: boolean
  readonly x: number
  readonly y: number
  readonly target: unknown
}

export type ContactsStep = {
  readonly state: ContactsState
  readonly began: Contact | null
  readonly ended: readonly Ending[]
}

export const contacts_none: ContactsState = { live: [], serial_next: 1 }

function ending(contact: Contact, reason: EndReason): Ending {
  assert(reason !== 'up', 'a lift says where it lifted')
  return { contact, reason, tap: false, x: contact.x, y: contact.y, target: null }
}

function far(contact: Contact, x: number, y: number): boolean {
  return Math.hypot(x - contact.x, y - contact.y) > tap_slop_px
}

function down(state: ContactsState, event: ContactEvent & { kind: 'down' }): ContactsStep {
  // The same pointer going down again, or a new first contact of its type, proves a lost lift.
  const stale = (contact: Contact) =>
    contact.id === event.id || (event.primary && contact.type === event.type)
  const ended = state.live.filter(stale).map((contact) => ending(contact, 'superseded'))
  let kept = state.live.filter((contact) => !stale(contact))

  if (kept.length === contacts_live_max) {
    const oldest = kept[0]
    assert(oldest !== undefined, 'a full list has an oldest contact')
    ended.push(ending(oldest, 'overflow'))
    kept = kept.slice(1)
  }

  const { id, type, primary, button, x, y, at_ms, target } = event
  const began: Contact = {
    serial: state.serial_next,
    id, type, primary, button, x, y, at_ms, target,
    alone: kept.length === 0,
    moved: false,
  }
  const live = [...kept.map((contact) => ({ ...contact, alone: false })), began]
  assert(live.length <= contacts_live_max, 'live contacts are bounded')
  return { state: { live, serial_next: state.serial_next + 1 }, began, ended }
}

function up(state: ContactsState, event: ContactEvent & { kind: 'up' }): ContactsStep {
  const contact = state.live.find((candidate) => candidate.id === event.id)

  if (contact === undefined) return { state, began: null, ended: [] }

  const { x, y, target } = event
  const brief = event.at_ms - contact.at_ms <= tap_duration_ms_max
  const tap = contact.alone && !contact.moved && !far(contact, x, y) && brief
  const live = state.live.filter((candidate) => candidate !== contact)
  assert(live.length === state.live.length - 1, 'a lift ends one contact')
  const ended: Ending[] = [{ contact, reason: 'up', tap, x, y, target }]
  return { state: { ...state, live }, began: null, ended }
}

export function contacts_step(state: ContactsState, event: ContactEvent): ContactsStep {
  assert(state.live.length <= contacts_live_max, 'live contacts are bounded')

  if (event.kind === 'down') return down(state, event)

  if (event.kind === 'up') return up(state, event)

  if (event.kind === 'reset') {
    const ended = state.live.map((contact) => ending(contact, 'reset'))
    return { state: { ...state, live: [] }, began: null, ended }
  }

  const contact = state.live.find((candidate) => candidate.id === event.id)

  if (contact === undefined) return { state, began: null, ended: [] }

  if (event.kind === 'cancel') {
    const live = state.live.filter((candidate) => candidate !== contact)
    return { state: { ...state, live }, began: null, ended: [ending(contact, 'cancel')] }
  }

  // Once it has left where it went down it is a drag, even if it comes back.
  if (contact.moved || !far(contact, event.x, event.y)) return { state, began: null, ended: [] }

  const live = state.live.map((candidate) =>
    candidate === contact ? { ...contact, moved: true } : candidate,
  )
  return { state: { ...state, live }, began: null, ended: [] }
}

export type ContactsListener = {
  readonly began?: (contact: Contact) => void
  readonly ended?: (ending: Ending) => void
}

const listeners = new Set<ContactsListener>()
let state = contacts_none
let stop: (() => void) | null = null

function feed(event: ContactEvent): void {
  const step = contacts_step(state, event)
  state = step.state

  // Told in the order it happened: what a new contact ended, then the contact itself.
  for (const ended of step.ended) {
    for (const listener of [...listeners]) listener.ended?.(ended)
  }

  if (step.began !== null) {
    for (const listener of [...listeners]) listener.began?.(step.began)
  }
}

function window_listen(): () => void {
  const events = new AbortController()
  const options = { capture: true, signal: events.signal }
  const on = (name: string, handle: (event: PointerEvent) => void) =>
    window.addEventListener(name, handle as EventListener, options)

  on('pointerdown', (event) => {
    const { pointerId: id, pointerType: type, isPrimary: primary, button, target } = event
    const { clientX: x, clientY: y, timeStamp: at_ms } = event
    feed({ kind: 'down', id, type, primary, button, x, y, at_ms, target })
  })
  on('pointermove', (event) => {
    feed({ kind: 'move', id: event.pointerId, x: event.clientX, y: event.clientY })
  })
  on('pointerup', (event) => {
    const { pointerId: id, clientX: x, clientY: y, timeStamp: at_ms, target } = event
    feed({ kind: 'up', id, x, y, at_ms, target })
  })
  on('pointercancel', (event) => feed({ kind: 'cancel', id: event.pointerId }))

  // Capture can transfer while still down, as when the canvas takes the Pencil from a sheet.
  on('lostpointercapture', (event) => {
    if (event.buttons === 0) feed({ kind: 'cancel', id: event.pointerId })
  })
  const reset = () => feed({ kind: 'reset' })

  // A framed page loses the focus to the page around it while a press goes on, and its pointer
  // events still come: Chrome moves the focus at a mouse move once a script's sandbox, a frame
  // run apart, is in it. A lift lost there is ended by the next contact of its type.
  if (window.parent === window) window.addEventListener('blur', reset, { signal: events.signal })
  window.addEventListener('pagehide', reset, options)
  document.addEventListener('visibilitychange', reset, options)
  return () => events.abort()
}

// Tells `listener` of every contact that begins and ends, until the returned stop is called.
// The window is listened to while anyone is.
export function contacts_listen(listener: ContactsListener): () => void {
  assert(!listeners.has(listener), 'a listener listens once')
  listeners.add(listener)
  stop ??= window_listen()

  return () => {
    listeners.delete(listener)

    if (listeners.size > 0 || stop === null) return

    stop()
    stop = null
    state = contacts_none
  }
}
