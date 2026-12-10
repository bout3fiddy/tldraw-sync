// A sheet that rises from the foot of the chat, as wide as the chat, over a flat tint, for one
// choice made there: on a phone held upright, which agent to start; anywhere, which agent
// carries an earlier chat on. A tap on the tint, Escape, or the sheet pulled down by its head
// puts it away, and it slides back down as it goes. It rises in the nearest positioned box
// round it, the chat.

import { useEffect, useRef, type PointerEvent, type ReactNode } from 'react'
import { assert } from '../shared/assert'
import { Presence } from './motion'
import { pull_away, pull_move, pull_show, pull_start, type Pull } from './pull'
import './bottom_sheet.css'

// A finger that moves less than this is pressing the head, not pulling it.
const press_slop_px = 10

// A finger still this long before it lifts has stopped: it flings nothing.
const rest_ms = 50

type Props = {
  open: boolean

  // The sheet's heading, which names it, and the line under it; above it, whose it is.
  title: string
  line: ReactNode
  lead?: ReactNode
  close: () => void
  children: ReactNode

  // What stays at the sheet's foot however far its body is scrolled: its buttons.
  foot?: ReactNode

  // Whether a finger on its head pulls it down: not when it stands at the side, the whole height.
  pull?: boolean
}

export function BottomSheet(props: Props) {
  const { open, title, line, lead, close, children, foot, pull = true } = props
  use_escape(open, close)
  const pulling = use_pull_down(close)

  return (
    <Presence show={open}>
      <div className="bottom-sheet__tint" aria-hidden="true" onClick={close} />
      <div className="bottom-sheet" role="group" aria-label={title}>
        <div className="bottom-sheet__head" {...(pull ? pulling : {})}>
          <span className="bottom-sheet__grabber" aria-hidden="true" />
          {lead}
          <p className="bottom-sheet__title">{title}</p>
          <p className="bottom-sheet__line">{line}</p>
        </div>
        <div className="bottom-sheet__body">{children}</div>
        {foot !== undefined && <div className="bottom-sheet__foot">{foot}</div>}
      </div>
    </Presence>
  )
}

// Escape puts the sheet away, and only it, wherever the focus is: the chat stays open.
function use_escape(open: boolean, close: () => void) {
  const closing = useRef(close)
  closing.current = close
  useEffect(() => {
    if (!open) return

    const key_down = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return

      event.preventDefault()
      event.stopPropagation()
      closing.current()
    }
    window.addEventListener('keydown', key_down, true)
    return () => window.removeEventListener('keydown', key_down, true)
  }, [open])
}

type Press = { id: number; y: number; pull: Pull | null }

const sheet_of = (head: HTMLElement) => {
  const sheet = head.parentElement
  assert(sheet?.classList.contains('bottom-sheet') === true, 'a sheet is pulled by its head')
  return sheet
}

// A pointer the browser no longer tracks cannot be held; the pull goes on without.
function hold(head: HTMLElement, id: number) {
  try {
    head.setPointerCapture(id)
  } catch {
    // Nothing to hold.
  }
}

// How far a finger has drawn the sheet down, past the slop that a press is allowed.
const down_px = (event: PointerEvent, press: Press) => event.clientY - press.y - press_slop_px

// A finger on the head draws the sheet down after it; let go far or fast enough, the sheet is
// put away, and else it goes back up.
function use_pull_down(close: () => void) {
  const press = useRef<Press | null>(null)

  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (press.current !== null || !event.isPrimary || event.button !== 0) return

      press.current = { id: event.pointerId, y: event.clientY, pull: null }
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      const at = press.current

      if (at?.id !== event.pointerId) return

      if (at.pull === null) {
        if (event.clientY - at.y < press_slop_px) return

        at.pull = pull_start(event.clientY, event.timeStamp)
        hold(event.currentTarget, event.pointerId)
      }

      at.pull = pull_move(at.pull, event.clientY, event.timeStamp)
      pull_show(sheet_of(event.currentTarget), down_px(event, at))
    },
    onPointerUp: (event: PointerEvent<HTMLElement>) => {
      const at = press.current

      if (at?.id !== event.pointerId) return

      press.current = null

      if (at.pull === null) return

      const still = event.timeStamp - at.pull.at_ms > rest_ms

      // Put away, it slides on down from where the finger left it.
      if (pull_away(down_px(event, at), still ? 0 : at.pull.speed)) return close()

      pull_show(sheet_of(event.currentTarget), null)
    },
    onPointerCancel: (event: PointerEvent<HTMLElement>) => {
      if (press.current?.id !== event.pointerId) return

      press.current = null
      pull_show(sheet_of(event.currentTarget), null)
    },
  }
}
