// Paste a picture where a finger is held on the canvas, with the iPad's own Paste and nothing
// of the board's. A finger kept still lays an unseen place to paste under it, and the iPad's own
// long press finds a place there that takes a paste: lifting, its menu offers Paste, and that
// tap lands the picture where the finger was. One long press, one Paste, one tap.
//
// Why not ask for the clipboard. A page that asks shows the iPad's other Paste, and the iPad
// shows that one only straight after a tap: asked in the lift of a long press, just after it, or
// 90 ms after, the iPad refused, so the board offered a Paste of its own to tap, and that tap
// brought up the iPad's. The person filmed the two taps. So the board never asks: the iPad's
// menu pastes into the place, and the page reads the picture from that paste.
//
// The place is there only while a finger is held still and a moment after, or while the iPad's
// menu is open on it. The next touch anywhere takes it away, so the Pencil draws as ever.
import { useEffect, useRef, useState, type ClipboardEvent, type RefObject } from 'react'
import type { Editor } from 'tldraw'
import { picture_add } from './canvas_pictures'
import { picture_among } from './picture_attach'

// Laid before the iPad's own long press, near half a second, looks for a place under the finger.
const lay_ms = 250
const hold_slop_px = 8

// A hand resting beside a Pencil at work is not a held finger.
const pencil_quiet_ms = 1500

// A place the iPad has not taken up by a moment after the finger lifts is not wanted. The
// moment is for the iPad, whose own long press may finish just after the page hears the lift.
const untaken_ms = 1000

type Spot = { left: number; top: number; page: { x: number; y: number } }
type Props = { editor: Editor; session: string; notice_show: (text: string) => void }

export function HoldPaste({ editor, session, notice_show }: Props) {
  const [spot, spot_set] = useState<Spot | null>(null)
  const place = useRef<HTMLDivElement>(null)
  useEffect(() => hold_listen(editor, place, spot_set), [editor])

  if (spot === null) return null

  const pasted = (event: ClipboardEvent) => {
    event.preventDefault()
    const picture = clipboard_picture(event.clipboardData)
    spot_set(null)

    if (picture === null) return notice_show('There is no picture to paste. Copy one first.')

    void picture_add(editor, session, picture, notice_show, spot.page)
  }
  // Taken up by the iPad's long press: where a finger draws, it began a dot, which is taken back.
  const taken = () => {
    if (editor.isIn('draw.drawing')) editor.cancel()
  }
  return (
    <div
      ref={place}
      className="hold-place"
      style={{ left: spot.left, top: spot.top }}
      contentEditable
      suppressContentEditableWarning
      inputMode="none"
      role="textbox"
      aria-label="Paste a picture here"
      spellCheck={false}
      autoCorrect="off"
      autoCapitalize="off"
      onFocus={taken}
      onBlur={() => spot_set(null)}
      onPaste={pasted}
      onInput={(event) => (event.currentTarget.textContent = '')}
    />
  )
}

// The first picture in what was pasted, or none.
function clipboard_picture(data: DataTransfer): File | null {
  const among = picture_among(data.files)

  if (among !== null) return among

  for (const item of Array.from(data.items)) {
    if (item.kind === 'file' && item.type.startsWith('image/')) return item.getAsFile()
  }

  return null
}

type Press = { pointer: number; x: number; y: number; timer: number; laid: boolean }

// One finger, alone and still on the canvas for a moment, has a place to paste laid under it.
function hold_listen(
  editor: Editor,
  place: RefObject<HTMLDivElement | null>,
  spot_set: (spot: Spot | null) => void,
): () => void {
  const container = editor.getContainer()
  let press: Press | null = null
  let pencil_at = -Infinity
  let untaken = 0
  const taken = () => place.current !== null && document.activeElement === place.current
  const away = () => {
    window.clearTimeout(untaken)
    spot_set(null)
  }
  // Lifted or slid away: the place stays only if the iPad has taken it up, or may yet.
  const drop = (lifted: boolean) => {
    if (press === null) return

    window.clearTimeout(press.timer)
    window.clearTimeout(untaken)
    const wait = lifted ? untaken_ms : 0

    if (press.laid) untaken = window.setTimeout(() => taken() || spot_set(null), wait)

    press = null
  }
  const lay = (held: Press) => {
    const board = container.closest<HTMLElement>('.board')?.getBoundingClientRect()
    const resting = performance.now() - pencil_at < pencil_quiet_ms

    if (press !== held || resting || board === undefined) return drop(false)

    const { x, y } = editor.screenToPage({ x: held.x, y: held.y })
    held.laid = true
    spot_set({ left: held.x - board.left, top: held.y - board.top, page: { x, y } })
  }
  const down = (event: PointerEvent) => {
    if (event.pointerType === 'pen') pencil_at = performance.now()

    // Any touch takes away a place laid before it, the iPad's menu on it with it.
    const alone = press === null && finger_on_canvas(container, event)
    drop(false)
    away()

    if (!alone) return

    const { pointerId: pointer, clientX: x, clientY: y } = event
    const held: Press = { pointer, x, y, timer: 0, laid: false }
    held.timer = window.setTimeout(() => lay(held), lay_ms)
    press = held
  }
  const move = (event: PointerEvent) => {
    if (event.pointerType === 'pen') pencil_at = performance.now()

    if (press === null || event.pointerId !== press.pointer) return

    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > hold_slop_px) drop(false)
  }
  const end = (event: PointerEvent) => {
    if (press !== null && event.pointerId === press.pointer) drop(true)
  }
  const unheard = pointers_heard({ down, move, up: end, cancel: end })
  return () => {
    drop(false)
    away()
    unheard()
  }
}

// One finger, the first one down, on this board's canvas.
function finger_on_canvas(container: HTMLElement, event: PointerEvent): boolean {
  const target = event.target instanceof Element ? event.target : null
  const canvas = target !== null && container.contains(target) && target.closest('.tl-canvas')
  return event.pointerType === 'touch' && event.isPrimary && Boolean(canvas)
}

// Every pointer on the page, heard before anything on it hears it.
function pointers_heard(
  on: Record<'down' | 'move' | 'up' | 'cancel', (event: PointerEvent) => void>,
): () => void {
  const heard = Object.entries(on).map(([name, listener]) => [`pointer${name}`, listener] as const)

  for (const [type, listener] of heard) {
    window.addEventListener(type, listener as EventListener, true)
  }

  return () => {
    for (const [type, listener] of heard) {
      window.removeEventListener(type, listener as EventListener, true)
    }
  }
}
