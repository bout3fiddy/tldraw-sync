// Motion, in a few pieces shared by the whole board, so that what opens, closes, arrives and
// leaves moves in one way: at the timings of styles.css (--quick, --standard, --open), settling
// as it arrives and gathering speed as it goes. Where the reader asks for stillness those are
// 0ms and nothing here moves or waits.
//
// - use_presence keeps a thing put away on screen while it leaves, so it can go as it came;
//   Presence does that for what it wraps.
// - Fold opens a region as a drawer: what it holds slides out whole from under the edge above it,
//   and slides back under it as it closes.
// - Grow glides a region from its old height to its new one when what it holds changes.
// - glide_from moves something that has just arrived from where it stood a moment before.
// - reflow glides the rows of a list from where they stood to where a change puts them.
//
// A region moving in height cuts off what it holds only along the line it passes under, never
// at its sides or its other edge: a card's corners and shadow stay whole while it moves, and
// nothing of it comes back with a jump when it stops. What it holds is never faded.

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

const glides = (node: Element, id: string) =>
  node.getAnimations().filter((motion) => motion.id === id)
const gliding = (node: HTMLElement) => glides(node, 'height').length > 0
const riding = (node: HTMLElement) => glides(held_of(node), 'ride').length > 0

// How a region's height glides. `up` when its top edge moves and its foot stays, as what stands
// on the composer; else its foot moves. Riding, what it holds is carried whole by the edge that
// moves, out from under the one that stays, as a drawer; else it lies still and the moving edge
// shows or hides it.
type Way = { readonly up: boolean; readonly ride: boolean }

// Far enough beyond a region for any shadow: the sides and edge it does not pass under.
const clear = '-100vmax'

// Glides `node` from the height `from` to the height `to`, from where a glide still running has
// it, when one is, and the way that glide went. It rests at `to` after only when that is shut.
// While it moves, what it holds is cut off only along the edge it passes under.
function height_glide(
  node: HTMLElement,
  from: number,
  to: number,
  token: MotionToken,
  away: boolean,
  way: Way,
) {
  const held = held_of(node)

  if (gliding(node)) from = node.getBoundingClientRect().height

  if (riding(node)) way = { ...way, ride: true }

  for (const motion of [...glides(node, 'height'), ...glides(held, 'ride')]) motion.cancel()

  const ms = motion_ms(token)

  if (ms === 0 || Math.abs(from - to) < 1) return

  // What rides passes under the edge that stays; what lies still, under the edge that moves.
  const under_top = way.up !== way.ride
  node.style.clipPath = under_top ? `inset(0 ${clear} ${clear})` : `inset(${clear} ${clear} 0)`
  const timing: KeyframeAnimationOptions = {
    duration: ms,
    easing: motion_ease(away),
    fill: to === 0 ? 'forwards' : 'none',
  }
  const motion = node.animate([{ height: `${from}px` }, { height: `${to}px` }], timing)
  motion.id = 'height'

  if (way.ride) {
    // Held by the moving edge: its foot at the region's foot, or its top at the region's top.
    const tall = held.getBoundingClientRect().height
    const at = (height: number) => `0 ${way.up ? tall - height : height - tall}px`
    const ride = held.animate([{ translate: at(from) }, { translate: at(to) }], timing)
    ride.id = 'ride'
  }

  // Unclipped once no glide holds it, not when one that another replaced is let go.
  const restore = () => {
    if (!gliding(node)) node.style.clipPath = ''
  }
  motion.addEventListener('finish', restore)
  motion.addEventListener('cancel', restore)
}

// What a moving region holds: one block.
function held_of(node: HTMLElement): HTMLElement {
  const held = node.firstElementChild
  assert(held instanceof HTMLElement, 'a moving region holds one block')
  return held
}

// The height of what a region holds, whatever height the region itself is shown at.
const held_height = (node: HTMLElement) => held_of(node).getBoundingClientRect().height

const drawer: Way = { up: false, ride: true }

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

// A region that opens as a drawer, what it holds sliding down whole from under the edge above
// it as the region grows to its height and moves what is below aside, and closes the same way
// back, what was in it staying until it has. Shut, it holds nothing. Opened again as it closes,
// it turns back from where it is.
export function Fold({ open, className, children }: FoldProps) {
  const presence = use_presence<HTMLDivElement>(open, (node) => {
    height_glide(node, node.getBoundingClientRect().height, 0, 'standard', true, drawer)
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
    height_glide(node, 0, held_height(node), 'open', false, drawer)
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

type GrowProps = {
  className?: string

  // It stands on what is below it, as the tray on the composer: its top moves, and what is
  // added to it rises whole from its foot, so what was there stays where it was.
  stands?: boolean
  children: ReactNode
}

// A region whose height glides to what it holds whenever that changes with what is shown,
// rather than jumping: the tray as work comes and goes, a line that opens into a list. What
// changes its height between showings, such as text wrapping anew, it simply follows. Its
// moving edge shows or hides what it holds, but for a standing region as it grows.
export function Grow({ className, stands = false, children }: GrowProps) {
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

    height_glide(node, from, to, 'standard', to < from, { up: stands, ride: stands && to > from })
  })
  const classes = ['grow', stands && 'grow--from-foot', className].filter(Boolean).join(' ')
  return (
    <div ref={ref} className={classes}>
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

// A row of a list gliding to where it stands: the motion moving it there, from `dy` below.
const reflowing = new WeakMap<HTMLElement, { motion: Animation; dy: number }>()

// Lays the list `within` out anew with `change`, which must render at once, and glides each of
// its rows, by key, from where it was seen before to where it stands now, instead of jumping
// there. A row already gliding goes on from where it is seen; one that has not moved keeps its
// glide; one that was not there before comes up out of nothing.
export function reflow(
  within: HTMLElement,
  rows: () => ReadonlyMap<string, HTMLElement>,
  change: () => void,
) {
  const ms = motion_ms('open')

  if (ms === 0) return change()

  const before = new Map<string, { node: HTMLElement; seen: number; stands: number }>()

  for (const [key, node] of rows()) {
    const stands = laid_top(node, within)
    before.set(key, { node, seen: stands + reflow_offset(node), stands })
  }

  change()

  // Read every place before moving anything, so the list is laid out once.
  const after = [...rows()].map(([key, node]) => {
    return { was: before.get(key), node, stands: laid_top(node, within) }
  })

  for (const { was, node, stands } of after) {
    if (was === undefined) {
      if (before.size > 0) node.animate([{ opacity: 0 }, { opacity: 1 }], ms)

      continue
    }

    if (was.node === node && Math.abs(was.stands - stands) < 1) continue

    reflowing.get(node)?.motion.cancel()
    reflowing.delete(node)
    const dy = was.seen - stands

    if (Math.abs(dy) < 1) continue

    const keyframes = [{ translate: `0 ${dy}px` }, { translate: '0 0' }]
    const motion = node.animate(keyframes, { duration: ms, easing: motion_ease() })
    reflowing.set(node, { motion, dy })
    motion.onfinish = () => reflowing.get(node)?.motion === motion && reflowing.delete(node)
  }
}

// How far a reflow shows `node` from where it stands, down the page, from the motion's own
// clock: WebKit reports a gliding box late.
export function reflow_offset(node: HTMLElement): number {
  const glide = reflowing.get(node)
  const progress = glide?.motion.effect?.getComputedTiming().progress
  return glide === undefined || progress === null || progress === undefined
    ? 0
    : glide.dy * (1 - progress)
}

// Where `node` stands on the page as laid out in the list `within`, which must be the offset
// parent of its rows, or of what holds them: offsets, unlike boxes, leave glides out.
export function laid_top(node: HTMLElement, within: HTMLElement): number {
  let top = 0

  for (let at: Element | null = node; at !== within; at = (at as HTMLElement).offsetParent) {
    assert(at instanceof HTMLElement && within.contains(at), 'a row is laid out within its list')
    top += at.offsetTop
  }

  return within.getBoundingClientRect().top + within.clientTop - within.scrollTop + top
}

// Keeps what opens in sight: while it grows, what scrolls it follows its foot into view, never so
// far that its head goes out at the top. A project opened at the foot of the list of boards
// opened its boards below the edge, and the person scrolled for them and folded it by mistake.
export function open_into_view(node: HTMLElement): void {
  const scroller = scroller_of(node)

  // Bounded: a glide ends within its token's time, and the follow with it, or at most a second on.
  const until = performance.now() + motion_ms('open') + 1000
  const follow = () => {
    if (!node.isConnected) return

    const room = scroller?.getBoundingClientRect() ?? { top: 0, bottom: window.innerHeight }
    const box = node.getBoundingClientRect()
    const by = Math.min(box.bottom - room.bottom, box.top - room.top)

    if (by > 0) {
      if (scroller === null) window.scrollBy(0, by)
      else scroller.scrollTop += by
    }

    const growing = node.getAnimations({ subtree: true }).some((one) => one.id === 'height')

    if (growing && performance.now() < until) requestAnimationFrame(follow)
  }

  // After the frame that lays it out open and starts its glide.
  requestAnimationFrame(follow)
}

// The nearest box that scrolls `node`, or null for the page itself.
function scroller_of(node: HTMLElement): HTMLElement | null {
  for (let at = node.parentElement; at !== null; at = at.parentElement) {
    if (at === document.body || at === document.documentElement) return null

    if (/^(auto|scroll)$/.test(getComputedStyle(at).overflowY)) return at
  }

  return null
}
