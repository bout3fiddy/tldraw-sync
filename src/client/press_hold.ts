// A button that does a second thing when it is held. A press is a tap until it has stood a
// moment: then it is `sure` to be more, which is when the button swells and something slow
// may be got ready, and once it has stood long enough it is `held`. Lifted, taken away or
// slid off before that, it is `let_go`, and a lift is the tap it always was.
//
// A finished hold ends in a click, as every press does, and that click is no tap: the button
// asks `tapped` before it acts on one. Keys and assistive technology click without a press,
// so a button's second thing must also be somewhere it can be chosen, such as a menu.

import { useEffect, useMemo, useRef, type MouseEvent, type PointerEvent } from 'react'
import { assert } from '../shared/assert'

export const hold_sure_ms = 160
export const hold_ms = 340
const stray_px = 14

export type Hold = {
  able: () => boolean
  sure: () => void
  held: () => void
  let_go: () => void
}

type Pressed = { readonly pointer: number; readonly x: number; readonly y: number }

export class PressHold {
  private pressed: Pressed | null = null
  private timers: ReturnType<typeof setTimeout>[] = []
  private sure = false
  private spent = false

  // `hold` is asked for each time, so a button may give its newest.
  constructor(private readonly hold: () => Hold) {}

  down({ pointerId, clientX, clientY, button }: PointerDown): void {
    if (this.pressed !== null) return

    this.spent = false

    if (button !== 0 || !this.hold().able()) return

    assert(this.timers.length === 0 && !this.sure, 'one press is timed at a time')
    this.pressed = { pointer: pointerId, x: clientX, y: clientY }
    const surely = () => {
      this.sure = true
      this.hold().sure()
    }
    this.timers = [setTimeout(surely, hold_sure_ms), setTimeout(() => this.finish(), hold_ms)]
  }

  move({ pointerId, clientX, clientY }: PointerAt): void {
    const from = this.pressed

    if (from === null || from.pointer !== pointerId) return

    if (Math.hypot(clientX - from.x, clientY - from.y) > stray_px) this.end()
  }

  // The press is over, or is no hold any more.
  end = (): void => {
    if (this.pressed === null) return

    const was_sure = this.sure
    this.clear()
    assert(this.pressed === null, 'an ended press is forgotten')

    if (was_sure) this.hold().let_go()
  }

  // Whether a click is a tap: not the end of a hold. One with no pointer behind it always is.
  tapped(event: { detail: number }): boolean {
    const tap = event.detail === 0 || !this.spent
    this.spent = false
    return tap
  }

  private finish(): void {
    assert(this.pressed !== null && this.sure, 'a hold is a press that was sure')
    this.clear()
    this.spent = true
    this.hold().held()
  }

  private clear(): void {
    for (const timer of this.timers) clearTimeout(timer)

    this.timers = []
    this.pressed = null
    this.sure = false
  }
}

type PointerAt = Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY'>
type PointerDown = PointerAt & Pick<PointerEvent, 'button'>

// The handlers of a button that can be held, and the question its click asks.
export function use_press_hold(hold: Hold) {
  const latest = useRef(hold)
  latest.current = hold
  const press = useMemo(() => new PressHold(() => latest.current), [])
  useEffect(() => press.end, [press])
  const events = {
    onPointerDown: (event: PointerEvent) => press.down(event),
    onPointerMove: (event: PointerEvent) => press.move(event),
    onPointerUp: press.end,
    onPointerCancel: press.end,

    // A finger held on a page asks some browsers for a menu, which would take the press away.
    onContextMenu: (event: MouseEvent) => event.preventDefault(),
  }
  return { events, tapped: (event: MouseEvent) => press.tapped(event) }
}
