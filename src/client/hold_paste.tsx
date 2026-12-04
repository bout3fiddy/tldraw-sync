// Paste a picture where a finger is held on the canvas. A page on a secure link may ask for
// the clipboard itself, so a held finger lets out one small Paste beside it, and the picture
// lands under the finger. The iPad still shows its own Paste for what another app copied; no
// page can answer that for the person. On a plain http link the page may not ask, and nothing
// here is shown: the board's menu keeps its field for that.
//
// It is one small button and never a menu: it takes no touch but its own, and the next touch
// anywhere, or a few seconds, puts it away.

import { useEffect, useRef, useState } from 'react'
import type { Editor } from 'tldraw'
import { picture_add } from './canvas_pictures'

const hold_ms = 500
const hold_slop_px = 8

// A hand resting beside a Pencil at work is not a held finger.
const pencil_quiet_ms = 1500
const offer_ms = 5000

type Offer = { left: number; top: number; page: { x: number; y: number } }
type Props = { editor: Editor; session: string; notice_show: (text: string) => void }

export function paste_asked(): boolean {
  return window.isSecureContext && typeof navigator.clipboard?.read === 'function'
}

export function HoldPaste({ editor, session, notice_show }: Props) {
  const [offer, offer_set] = useState<Offer | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => hold_listen(editor, offer_set), [editor])
  useEffect(() => {
    if (offer === null) return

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

  const paste = () => {
    offer_set(null)
    void clipboard_picture().then((picture) => {
      if (picture === 'refused') return

      if (picture === null) return notice_show('There is no picture to paste. Copy one first.')

      void picture_add(editor, session, picture, notice_show, offer.page)
    })
  }
  return (
    <button
      ref={button}
      type="button"
      className="hold-paste"
      style={{ left: offer.left, top: offer.top }}
      onClick={paste}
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

type Press = { pointer: number; x: number; y: number; timer: number }

// One finger, alone and still on the canvas for a moment, is offered Paste where it rests.
function hold_listen(editor: Editor, offer_set: (offer: Offer | null) => void): () => void {
  const container = editor.getContainer()
  let press: Press | null = null
  let pencil_at = -Infinity
  const drop = () => {
    if (press !== null) window.clearTimeout(press.timer)

    press = null
  }
  const take = (held: Press) => {
    if (press !== held || performance.now() - pencil_at < pencil_quiet_ms) return drop()

    const board = container.closest<HTMLElement>('.board')?.getBoundingClientRect()
    press = null

    if (board === undefined) return

    // Where touch draws, the held finger began a dot: it is taken back.
    if (editor.isIn('draw.drawing')) editor.cancel()

    const { x, y } = editor.screenToPage({ x: held.x, y: held.y })
    offer_set({ left: held.x - board.left, top: held.y - board.top, page: { x, y } })
  }
  const down = (event: PointerEvent) => {
    if (event.pointerType === 'pen') pencil_at = performance.now()

    const canvas = event.target instanceof Element && event.target.closest('.tl-canvas')
    const alone = press === null && event.pointerType === 'touch' && event.isPrimary
    drop()

    if (!alone || !canvas) return

    const held: Press = { pointer: event.pointerId, x: event.clientX, y: event.clientY, timer: 0 }
    held.timer = window.setTimeout(() => take(held), hold_ms)
    press = held
  }
  const move = (event: PointerEvent) => {
    if (event.pointerType === 'pen') pencil_at = performance.now()

    if (press === null || event.pointerId !== press.pointer) return

    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > hold_slop_px) drop()
  }
  const heard: [string, (event: PointerEvent) => void][] = [
    ['pointerdown', down],
    ['pointermove', move],
    ['pointerup', drop],
    ['pointercancel', drop],
  ]

  for (const [type, listener] of heard) {
    container.addEventListener(type, listener as EventListener, true)
  }

  return () => {
    drop()

    for (const [type, listener] of heard) {
      container.removeEventListener(type, listener as EventListener, true)
    }
  }
}
