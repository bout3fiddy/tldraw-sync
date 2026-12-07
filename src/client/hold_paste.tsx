// Paste a picture where a finger is held on the canvas. A page on a secure link may ask for
// the clipboard itself, so a finger held still is shown a ring round it, and lifting the finger
// asks: the picture lands where the finger was. The iPad still shows its own Paste for what
// another app copied; no page can answer that for the person, so that one is the only Paste
// there is, and the board shows none of its own beside it. Sliding the finger away instead of
// lifting it asks for nothing. On a plain http link the page may not ask, and nothing here is
// shown: the board's menu keeps its field for that.
//
// The ring is never a menu: it takes no touch, and is gone when the finger lifts or moves.
//
// WebKit holds the page still while its own Paste is up, so what the page showed as it asked
// stays on screen: a Paste of the board's stood beside the iPad's, and the person saw two. The
// clipboard must be asked for in the lift itself, which is what makes it the person's asking;
// asked a moment later, the iPad sometimes refused it. So the ring fades away on its own, by a
// CSS animation the iPad runs while the page is held still, rather than being taken away.
//
// Where the iPad refuses the lift, the board's Paste stays to be tapped, and the tap asks. That
// Paste steps out of sight as the finger touches it, before the tap asks: taken away in the tap
// itself, it stayed drawn beside the iPad's own, and the person saw two again.

import { useEffect, useRef, useState } from 'react'
import type { Editor } from 'tldraw'
import { picture_add } from './canvas_pictures'

const hold_ms = 500
const hold_slop_px = 8

// A hand resting beside a Pencil at work is not a held finger.
const pencil_quiet_ms = 1500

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

  // Asks for the clipboard. Called as the finger lifts or taps, which is what lets a page ask.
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
  }, [offer])

  if (offer === null) return null

  const style = { left: offer.left, top: offer.top }

  if (!offer.tap) {
    return (
      <span className="hold-ring" role="status" style={style}>
        <span className="visually-hidden">Paste</span>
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

    if (asked !== null) lifted(asked)
  }
  const unheard = pointers_heard(container, { down, move, up, cancel: drop })
  return () => {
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
