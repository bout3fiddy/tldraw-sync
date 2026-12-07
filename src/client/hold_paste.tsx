// Paste a picture where a finger is held on the canvas. A page on a secure link may ask for
// the clipboard itself, so lifting a finger held still asks, and the iPad shows its own Paste:
// tapped, the picture lands where the finger was. The iPad shows that Paste for whatever another
// app copied, and no page can answer it for the person, so it is the only Paste there is. The
// hold shows nothing of the board's: the person found the ring once shown round the finger
// weird and did not want it. Sliding the finger away instead of lifting it asks for nothing. On
// a plain http link the page may not ask, and nothing here happens.
//
// When to ask. WebKit counts a request made up to a second after the lift as the person's own
// asking, but turns any request away the moment a menu of the iPad's closes, and the end of a
// long press closes one just after the lift: asked inside the lift, or at once after it, the
// iPad refused, and asked 90 ms after, it sometimes did. So it is asked 0.4 s after the lift,
// once that has passed; a touch before then asks nothing. WebKit holds the page still while its
// own Paste is up, so nothing of the board's may be in sight as it asks.
//
// Not a place to paste laid under the finger for the iPad's own long-press menu: tried, the iPad
// showed its text magnifier there, an empty bubble, and its menu only sometimes.
//
// Where the iPad still refuses, the board's Paste stays to be tapped, and the tap asks. That
// Paste steps out of sight as the finger touches it, before the tap asks: taken away in the tap
// itself, it stayed drawn beside the iPad's own, and the person saw two.

import { useEffect, useRef, useState, type RefObject } from 'react'
import type { Editor } from 'tldraw'
import { picture_add } from './canvas_pictures'

const hold_ms = 500
const hold_slop_px = 8

// A hand resting beside a Pencil at work is not a held finger.
const pencil_quiet_ms = 1500

// Past the iPad's own end of a long press, well inside the second a lift counts as asking.
const lift_wait_ms = 400

// A browser that does not take a lifted finger as the person's asking refuses at once, long
// before a person could turn the iPad's Paste away. There Paste stays, to be tapped.
const refusal_at_once_ms = 150
const offer_ms = 5000

// `tap` is false while the finger that is offered Paste is still down.
type Offer = { left: number; top: number; page: { x: number; y: number }; tap: boolean }
type Props = { editor: Editor; session: string; notice_show: (text: string) => void }

export function paste_asked(): boolean {
  return window.isSecureContext && typeof navigator.clipboard?.read === 'function'
}

export function HoldPaste({ editor, session, notice_show }: Props) {
  const [offer, offer_set] = useState<Offer | null>(null)
  const button = useRef<HTMLButtonElement>(null)

  // Asks for the clipboard: a moment after a held finger lifts, or as Paste is tapped.
  const paste = useRef((_: Offer, _lifted: boolean) => {})
  paste.current = (asked, lifted) => {
    const began = performance.now()
    offer_set(null)
    void clipboard_picture().then((picture) => {
      const at_once = performance.now() - began < refusal_at_once_ms

      if (picture === 'refused') {
        return lifted && at_once ? offer_set({ ...asked, tap: true }) : undefined
      }

      if (picture === null) return notice_show('There is no picture to paste. Copy one first.')

      void picture_add(editor, session, picture, notice_show, asked.page)
    })
  }
  useEffect(() => {
    const lifted = (asked: Offer) => paste.current(asked, true)
    return hold_listen(editor, offer_set, lifted)
  }, [editor])
  use_offer_away(offer, button, offer_set)

  if (offer === null) return null

  const style = { left: offer.left, top: offer.top }

  // Held, nothing is drawn: lifting brings the iPad's own Paste. Only a reader hears it offered.
  if (!offer.tap) {
    return (
      <span className="visually-hidden" role="status">
        Paste
      </span>
    )
  }

  return (
    <button
      ref={button}
      type="button"
      className="hold-paste hold-paste--tap"
      style={style}
      onPointerDown={(event) => (event.currentTarget.dataset.touched = 'true')}
      onPointerCancel={(event) => delete event.currentTarget.dataset.touched}
      onClick={() => paste.current(offer, false)}
    >
      Paste
    </button>
  )
}

// The board's Paste, left to be tapped, goes at the next touch or key elsewhere, or in a while.
function use_offer_away(
  offer: Offer | null,
  button: RefObject<HTMLButtonElement | null>,
  offer_set: (offer: Offer | null) => void,
) {
  useEffect(() => {
    if (!offer?.tap) return

    const away = (event: Event) => {
      if (event.target !== button.current) offer_set(null)
    }
    const timer = window.setTimeout(() => offer_set(null), offer_ms)
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('keydown', away, true)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('keydown', away, true)
    }
  }, [offer, button, offer_set])
}

// The first picture on the clipboard, or none. Refused when the person turns the iPad's own
// Paste away: that is an answer, not a fault to report.
async function clipboard_picture(): Promise<Blob | null | 'refused'> {
  try {
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((candidate) => candidate.startsWith('image/'))

      if (type !== undefined) return await item.getType(type)
    }
  } catch {
    return 'refused'
  }

  return null
}

type Press = { pointer: number; x: number; y: number; timer: number; offer: Offer | null }

// One finger, alone and still on the canvas for a moment, is offered Paste where it rests,
// and asks for it by lifting.
function hold_listen(
  editor: Editor,
  offer_set: (offer: Offer | null) => void,
  lifted: (offer: Offer) => void,
): () => void {
  const container = editor.getContainer()
  let press: Press | null = null
  let pencil_at = -Infinity
  let asking = 0
  const drop = () => {
    if (press !== null) window.clearTimeout(press.timer)

    if (press?.offer) offer_set(null)

    press = null
  }
  const take = (held: Press) => {
    const board = container.closest<HTMLElement>('.board')?.getBoundingClientRect()
    const resting = performance.now() - pencil_at < pencil_quiet_ms

    if (press !== held || resting || board === undefined) return drop()

    // Where touch draws, the held finger began a dot: it is taken back.
    if (editor.isIn('draw.drawing')) editor.cancel()

    const { x, y } = editor.screenToPage({ x: held.x, y: held.y })
    const place = { left: held.x - board.left, top: held.y - board.top }
    held.offer = { ...place, page: { x, y }, tap: false }
    offer_set(held.offer)
  }
  const down = (event: PointerEvent) => {
    if (event.pointerType === 'pen') pencil_at = performance.now()

    // A touch before the iPad is asked is the person going on: nothing is asked.
    window.clearTimeout(asking)
    const canvas = event.target instanceof Element && event.target.closest('.tl-canvas')
    const alone = press === null && event.pointerType === 'touch' && event.isPrimary
    drop()

    if (!alone || !canvas) return

    const { pointerId: pointer, clientX: x, clientY: y } = event
    const held: Press = { pointer, x, y, timer: 0, offer: null }
    held.timer = window.setTimeout(() => take(held), hold_ms)
    press = held
  }
  const move = (event: PointerEvent) => {
    if (event.pointerType === 'pen') pencil_at = performance.now()

    if (press === null || event.pointerId !== press.pointer) return

    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > hold_slop_px) drop()
  }
  const up = (event: PointerEvent) => {
    const asked = press !== null && event.pointerId === press.pointer ? press.offer : null
    drop()

    if (asked !== null) asking = window.setTimeout(() => lifted(asked), lift_wait_ms)
  }
  const unheard = pointers_heard(container, { down, move, up, cancel: drop })
  return () => {
    window.clearTimeout(asking)
    drop()
    unheard()
  }
}

// Every pointer on the canvas, heard before the canvas itself hears it.
function pointers_heard(
  container: HTMLElement,
  on: Record<'down' | 'move' | 'up' | 'cancel', (event: PointerEvent) => void>,
): () => void {
  const heard = Object.entries(on).map(([name, listener]) => [`pointer${name}`, listener] as const)

  for (const [type, listener] of heard) {
    container.addEventListener(type, listener as EventListener, true)
  }

  return () => {
    for (const [type, listener] of heard) {
      container.removeEventListener(type, listener as EventListener, true)
    }
  }
}
