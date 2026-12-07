// A pull: a finger takes something along one way, and let go far enough or fast enough, puts it
// away; else it goes back to its place. The chat's edge pulls the chat away to the right, and
// the list of boards is pulled away to the left. What is pulled is moved by --pull on it, in
// px along the way it goes, with data-pulling while the finger holds it; its styles send it
// back, and take it away from there.

export const pull_far_px = 96
// How far a finger goes before it is taken to be pulling.
const pull_slop_px = 10
export const pull_fast_px_per_ms = 0.5

export type Pull = { at: number; at_ms: number; speed: number }

export const pull_start = (at: number, at_ms: number): Pull => ({ at, at_ms, speed: 0 })

// The finger at `at`, `at_ms`: the speed is eased so one jittery move does not decide it.
export function pull_move(pull: Pull, at: number, at_ms: number): Pull {
  const ms = Math.max(1, at_ms - pull.at_ms)
  const speed = (at - pull.at) / ms
  return { at, at_ms, speed: pull.speed * 0.4 + speed * 0.6 }
}

// Whether a pull let go `away` px along its way, at `speed` px/ms that way, puts its thing away.
export const pull_away = (away: number, speed: number) =>
  away >= pull_far_px || (away > 12 && speed >= pull_fast_px_per_ms)

// Shows `node` moved `away` px along `way` (1 right, -1 left), or back in its place for null.
export function pull_show(node: HTMLElement, away: number | null, way: 1 | -1 = 1) {
  if (away === null) {
    node.removeAttribute('data-pulling')
    node.style.removeProperty('--pull')
    return
  }

  node.setAttribute('data-pulling', 'true')
  node.style.setProperty('--pull', `${way * Math.max(0, away)}px`)
}

// Listens on `node` for a finger drawn along `way` across it, more than up or down: from then
// the node follows the finger, and let go it is put away by `away` or goes back. A press that
// `held` says belongs to something else, such as a board lifted to be moved, is left alone,
// and a pull never ends in a click on what it started on. Returns how to stop listening.
export function pull_listen(
  node: HTMLElement,
  way: 1 | -1,
  away: () => void,
  held: () => boolean,
): () => void {
  const finger = new Finger(node, way, away, held)
  const heard: [string, EventListener, AddEventListenerOptions?][] = [
    ['pointerdown', (event) => finger.down(event as PointerEvent)],
    ['pointermove', (event) => finger.move(event as PointerEvent)],
    ['pointerup', (event) => finger.up(event as PointerEvent)],
    ['pointercancel', (event) => finger.cancel(event as PointerEvent)],
    ['click', (event) => finger.click(event), { capture: true }],
  ]

  for (const [type, listener, options] of heard) node.addEventListener(type, listener, options)

  return () => {
    for (const [type, listener, options] of heard) node.removeEventListener(type, listener, options)
  }
}

// One finger on a node that can be pulled away: pressed, then pulling or let go.
class Finger {
  private press: { id: number; x: number; y: number; pull: Pull | null } | null = null
  private pulled = false

  constructor(
    private readonly node: HTMLElement,
    private readonly way: 1 | -1,
    private readonly away: () => void,
    private readonly held: () => boolean,
  ) {}

  private along(event: PointerEvent, press: { x: number }) {
    return this.way * (event.clientX - press.x)
  }

  down(event: PointerEvent) {
    if (this.press !== null || !event.isPrimary || event.pointerType === 'mouse') return

    this.press = { id: event.pointerId, x: event.clientX, y: event.clientY, pull: null }
    this.pulled = false
  }

  move(event: PointerEvent) {
    const press = this.press

    if (press?.id !== event.pointerId) return

    if (press.pull === null) {
      const side = this.along(event, press)
      const up = Math.abs(event.clientY - press.y)

      if (this.held() || side < -pull_slop_px || up > pull_slop_px * 2) {
        this.press = null
        return
      }

      if (side < pull_slop_px || side < up * 1.2) return

      press.pull = pull_start(this.way * event.clientX, event.timeStamp)
      this.pulled = true
      this.hold(event.pointerId)
    }

    press.pull = pull_move(press.pull, this.way * event.clientX, event.timeStamp)
    pull_show(this.node, this.along(event, press) - pull_slop_px, this.way)
  }

  up(event: PointerEvent) {
    const press = this.press

    if (press?.id !== event.pointerId) return

    this.press = null

    if (press.pull === null) return

    if (pull_away(this.along(event, press) - pull_slop_px, press.pull.speed)) return this.away()

    pull_show(this.node, null)
  }

  cancel(event: PointerEvent) {
    if (this.press?.id !== event.pointerId) return

    this.press = null
    pull_show(this.node, null)
  }

  // A pull ends in no click on what it started on.
  click(event: Event) {
    if (!this.pulled) return

    this.pulled = false
    event.preventDefault()
    event.stopPropagation()
  }

  // A pointer the browser no longer tracks cannot be held; the pull goes on without.
  private hold(id: number) {
    try {
      this.node.setPointerCapture(id)
    } catch {
      // Nothing to hold.
    }
  }
}
