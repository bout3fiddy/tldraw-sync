// Motion, in a few pieces shared by the whole board, so that what opens, closes, arrives and
// leaves moves in one way: at the timings of styles.css (--quick, --standard, --open), settling
// as it arrives and gathering speed as it goes. Where the reader asks for stillness those are
// 0ms and nothing here moves or waits.
//
// - use_presence keeps a thing put away on screen while it leaves, so it can go as it came;
//   Presence does that for what it wraps.
// - Fold opens a region by growing it to its height and closes it by shrinking it to nothing.
// - Grow glides a region from its old height to its new one when what it holds changes.
// - glide_from moves something that has just arrived from where it stood a moment before.

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { assert } from '../shared/assert'

export type MotionToken = 'quick' | 'standard' | 'open'

// How long a token runs here, in ms.
export function motion_ms(token: MotionToken): number {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(`--${token}`).trim()
  const value = parseFloat(raw)

  if (!Number.isFinite(value) || value <= 0) return 0

  return raw.endsWith('ms') ? value : value * 1000
}

// The curve for what arrives or opens, or for what leaves.
export function motion_ease(away = false): string {
  const name = away ? '--ease-away' : '--ease'
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || 'ease'
}

// Whatever leaves is gone by then, even where its motion never ends.
const leave_ms_max = 1200

// A motion that will end, and takes some time to: what the leaving waits for.
const ends = (motion: Animation) => {
  const end = Number(motion.effect?.getComputedTiming().endTime ?? 0)
  return end > 0 && end !== Infinity
}

// A thing shown while `shown` holds, and for as long after as its leaving motion runs: the
// motion its root takes on with data-leaving, which `leave` may start itself. While it leaves
// it takes no touch or focus.
export function use_presence<T extends HTMLElement>(
  shown: boolean,
  leave?: (node: T) => void,
  subtree = false,
) {
  const ref = useRef<T>(null)
  const [mounted, mounted_set] = useState(shown)

  if (shown && !mounted) mounted_set(true)

  const leaving = mounted && !shown
  useLayoutEffect(() => {
    if (!leaving) return

    const node = ref.current
    let done = false
    const gone = () => {
      if (done) return

      done = true
      mounted_set(false)
    }

    if (node === null) return gone()

    leave?.(node)
    const motions = node.getAnimations({ subtree }).filter(ends)

    if (motions.length === 0) return gone()

    const timer = window.setTimeout(gone, leave_ms_max)
    void Promise.allSettled(motions.map((motion) => motion.finished)).then(gone)
    return () => {
      done = true
      window.clearTimeout(timer)
    }
    // `leave` is read as it is when the thing starts to leave.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaving])
  const props = leaving ? ({ 'data-leaving': true, inert: '' } as object) : {}
  return { ref, mounted, leaving, props }
}

const gliding = (node: HTMLElement) => node.getAnimations().some((motion) => motion.id === 'height')

// Glides `node` from the height `from` to the height `to`, clipped while it moves; from where a
// glide still running has it, when one is. It rests at `to` after only when that is shut.
function height_glide(
  node: HTMLElement,
  from: number,
  to: number,
  token: MotionToken,
  away: boolean,
) {
  if (gliding(node)) from = node.getBoundingClientRect().height

  for (const motion of node.getAnimations()) if (motion.id === 'height') motion.cancel()

  const ms = motion_ms(token)

  if (ms === 0 || Math.abs(from - to) < 1) return

  node.style.overflow = 'hidden'
  const motion = node.animate([{ height: `${from}px` }, { height: `${to}px` }], {
    duration: ms,
    easing: motion_ease(away),
    fill: to === 0 ? 'forwards' : 'none',
  })
  motion.id = 'height'
  // Unclipped once no glide holds it, not when one that another replaced is let go.
  const restore = () => {
    if (!gliding(node)) node.style.overflow = ''
  }
  motion.addEventListener('finish', restore)
  motion.addEventListener('cancel', restore)
}

// The height of what a region holds, whatever height the region itself is shown at.
const held_height = (node: HTMLElement) => {
  const held = node.firstElementChild
  assert(held instanceof HTMLElement, 'a moving region holds one block')
  return held.getBoundingClientRect().height
}

type PresenceProps = { show: boolean; children: ReactNode }

// What `show` puts on screen, kept there while it leaves: it carries data-leaving on a box that
// takes no room of its own, so its styles can say how it goes. For the small panels that open
// from a control. Each showing is a fresh one, as it was before panels left slowly: shown
// again while it leaves, a new one takes its place.
export function Presence({ show, children }: PresenceProps) {
  const presence = use_presence<HTMLDivElement>(show, undefined, true)
  const kept = useRef<ReactNode>(children)
  const [showing, showing_set] = useState({ count: 0, shown: show })

  if (show !== showing.shown) showing_set({ count: showing.count + (show ? 1 : 0), shown: show })

  if (show) kept.current = children

  if (!presence.mounted) return null

  return (
    <div key={showing.count} ref={presence.ref} className="presence" {...presence.props}>
      {show ? children : kept.current}
    </div>
  )
}

type FoldProps = { open: boolean; className?: string; children: ReactNode }

// A region that opens by growing to its height and closes by shrinking to nothing, what was in
// it staying until it has. Shut, it holds nothing. Opened again as it closes, it turns back
// from where it is.
export function Fold({ open, className, children }: FoldProps) {
  const presence = use_presence<HTMLDivElement>(open, (node) => {
    height_glide(node, node.getBoundingClientRect().height, 0, 'standard', true)
  })
  const kept = useRef<ReactNode>(children)
  const was = useRef(open)

  if (open) kept.current = children

  useLayoutEffect(() => {
    const opened = open && !was.current
    was.current = open
    const node = presence.ref.current

    if (!opened || node === null) return

    // Fresh, it starts from nothing; turning back, from where its closing has it.
    height_glide(node, 0, held_height(node), 'open', false)
  }, [open, presence.ref])

  if (!presence.mounted) return null

  return (
    <div
      ref={presence.ref}
      className={className === undefined ? 'fold' : `fold ${className}`}
      data-open={open}
      {...presence.props}
    >
      <div className="fold__in">{open ? children : kept.current}</div>
    </div>
  )
}

type GrowProps = { className?: string; children: ReactNode }

// A region whose height glides to what it holds whenever that changes with what is shown,
// rather than jumping: the tray as work comes and goes, a line that opens into a list. What
// changes its height between showings, such as text wrapping anew, it simply follows.
export function Grow({ className, children }: GrowProps) {
  const ref = useRef<HTMLDivElement>(null)
  const target = useRef<number | null>(null)

  useLayoutEffect(() => {
    const node = ref.current
    assert(node !== null, 'a growing region is on the page')
    const watch = new ResizeObserver(() => {
      target.current = held_height(node)
    })
    watch.observe(node.firstElementChild!)
    return () => watch.disconnect()
  }, [])
  useLayoutEffect(() => {
    const node = ref.current
    assert(node !== null, 'a growing region is on the page')
    const to = held_height(node)
    const from = target.current
    target.current = to

    if (from === null || Math.abs(from - to) < 1) return

    height_glide(node, from, to, 'standard', to < from)
  })
  return (
    <div ref={ref} className={className === undefined ? 'grow' : `grow ${className}`}>
      <div className="grow__in">{children}</div>
    </div>
  )
}

// Moves `node`, which has just arrived where it stands, from where `from` stood, and lets it
// come up out of nothing as it does: one thing turning into another in another place.
export function glide_from(node: HTMLElement, from: DOMRect) {
  const ms = motion_ms('open')

  if (ms === 0) return

  const to = node.getBoundingClientRect()
  const dx = from.left - to.left
  const dy = from.top - to.top

  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return

  node.animate(
    [
      { transform: `translate(${dx}px, ${dy}px)`, opacity: 0.2 },
      { transform: 'none', opacity: 1 },
    ],
    { duration: ms, easing: motion_ease() },
  )
}

// Lets what is shown come in from a little below, as when the chat turns to another one.
export function rise_in(node: HTMLElement) {
  const ms = motion_ms('standard')

  if (ms === 0) return

  node.animate(
    [
      { transform: 'translateY(10px)', opacity: 0 },
      { transform: 'none', opacity: 1 },
    ],
    { duration: ms, easing: motion_ease() },
  )
}
