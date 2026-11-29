import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'

export type Rect = { left: number; top: number; width: number; height: number }
type Drag = {
  id: number
  origin: DOMRect
  x: number
  y: number
  fixed_x: boolean
  fixed_y: boolean
  before: Rect | null
}
const clamp = (n: number, max: number) => Math.max(0, Math.min(Math.floor(max), Math.round(n)))

// One layout read per gesture. Pointer samples replace one pending rectangle; paint at most
// once per animation frame. Up flushes the final sample and Cancel restores the previous box.
export function use_rectangle() {
  const [rect, set] = useState<Rect | null>(null)
  const drag = useRef<Drag | null>(null)
  const frame = useRef(0)
  const pending = useRef<Rect | null>(null)
  useEffect(() => () => cancelAnimationFrame(frame.current), [])

  const start = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current || e.button !== 0 || !e.isPrimary) return

    drag.current = drag_begin(e, rect)
    e.currentTarget.setPointerCapture(e.pointerId)
    e.preventDefault()
  }
  const paint = () => {
    frame.current = 0
    set(pending.current)
  }
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current

    if (d?.id !== e.pointerId) return

    const x = clamp(e.clientX - d.origin.x, d.origin.width)
    const y = clamp(e.clientY - d.origin.y, d.origin.height)
    pending.current = {
      left: d.fixed_x ? d.before!.left : Math.min(x, d.x),
      top: d.fixed_y ? d.before!.top : Math.min(y, d.y),
      width: d.fixed_x ? d.before!.width : Math.abs(x - d.x),
      height: d.fixed_y ? d.before!.height : Math.abs(y - d.y),
    }

    if (!frame.current) frame.current = requestAnimationFrame(paint)
  }
  const end = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current?.id !== e.pointerId) return

    if (e.type === 'pointerup') move(e)
    else pending.current = drag.current.before

    cancelAnimationFrame(frame.current)
    paint()
    drag.current = null
  }
  const events = {
    onPointerDown: start,
    onPointerMove: move,
    onPointerUp: end,
    onPointerCancel: end,
    onLostPointerCapture: end,
    onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => keyboard_rect(e, rect, set),
  }
  return { rect, events }
}

function drag_begin(e: PointerEvent<HTMLDivElement>, rect: Rect | null): Drag {
  const origin = e.currentTarget.getBoundingClientRect()
  const handle = (e.target as HTMLElement).closest<HTMLElement>('[data-handle]')?.dataset.handle
  const x =
    rect && handle
      ? rect.left + (handle.includes('w') ? rect.width : 0)
      : clamp(e.clientX - origin.x, origin.width)
  const y =
    rect && handle
      ? rect.top + (handle.includes('n') ? rect.height : 0)
      : clamp(e.clientY - origin.y, origin.height)
  return {
    id: e.pointerId,
    origin,
    x,
    y,
    before: rect,
    fixed_x: handle === 'n' || handle === 's',
    fixed_y: handle === 'e' || handle === 'w',
  }
}

function keyboard_rect(
  e: KeyboardEvent<HTMLDivElement>,
  rect: Rect | null,
  set: (r: Rect) => void,
) {
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return

  e.preventDefault()
  const box = e.currentTarget.getBoundingClientRect()
  const w = Math.min(Math.floor(box.width), 120),
    h = Math.min(Math.floor(box.height), 96)
  const next = rect
    ? { ...rect }
    : {
        left: clamp((box.width - w) / 2, box.width),
        top: clamp((box.height - h) / 2, box.height),
        width: w,
        height: h,
      }
  const dx = e.key === 'ArrowLeft' ? -8 : e.key === 'ArrowRight' ? 8 : 0
  const dy = e.key === 'ArrowUp' ? -8 : e.key === 'ArrowDown' ? 8 : 0

  if (e.shiftKey) {
    next.width = Math.max(2, clamp(next.width + dx, box.width - next.left))
    next.height = Math.max(2, clamp(next.height + dy, box.height - next.top))
  } else {
    next.left = clamp(next.left + dx, box.width - next.width)
    next.top = clamp(next.top + dy, box.height - next.height)
  }

  set(next)
}
