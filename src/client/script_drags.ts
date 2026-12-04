// A finger dragged from a shape that a running script grabs (`board.grab`), or the Mac's hand.
// It is the canvas's own list of contacts that says what began and how it ended, so a drag and
// a tap agree on every contact.
//
// The Pencil always writes, and a finger laid down with it is a resting hand. A second finger
// is the canvas's pinch. Either of them cancels a drag, and a drag is told only once the finger
// has gone a little way or has lifted, so that the first finger of a pinch moves nothing.
//
// A finger dragged from a drawing whose script is not running starts it, as a tap does, and the
// script hears of that drag once it has said what it grabs. The Mac's hand only taps one awake:
// dragged from a drawing that is still, it pans, as it does from any other.

import type { Editor, VecLike } from 'tldraw'
import { pencil_quiet_ms } from './block_scroll'
import { contacts_listen, type Contact, type Ending } from './contacts'
import type { Drag } from '../shared/board_script'

const begin_px = 4

// The second finger of a pinch lands this soon after the first, which may already have moved: a
// drawing is not started before then.
const pinch_ms = 100

// How long a script just started has to say what it grabs.
const wake_max_ms = 1000

// What can be taken hold of at a point of the page: a shape a script grabs, or a drawing whose
// script is not running, by the shape that carries it.
export type Grips = {
  under(point: VecLike): string | null
  asleep(point: VecLike): string | null
  start(script: string): void
  stop(script: string): void
}

// `id` is the shape held, and null while the script that may grab it is not running or has only
// been started: `asleep` is that script before this drag starts it, and `woken` after. `lifted`
// is a drag over before then.
type Held = {
  readonly contact: Contact
  id: string | null
  asleep: string | null
  woken: string | null
  begun: boolean
  lifted: boolean
  woken_ms: number
  at: VecLike
}

// Whether a finger or the mouse is free for the drawing's own controls, as a tap on one is: the
// Mac's hand, or a finger while the Pencil holds the tools.
export function contact_free(editor: Editor, contact: Contact): boolean {
  const { target, primary, alone, button, type } = contact
  const on_canvas = target instanceof Element && target.closest('.tl-canvas') !== null
  const hand = editor.getCurrentToolId() === 'hand'
  const beside_pen = editor.getInstanceState().isPenMode && type !== 'pen'
  return on_canvas && primary && alone && button === 0 && (hand || beside_pen)
}

class Drags {
  private held: Held | null = null

  // A pointer the canvas would pan under, and is not told of until it lifts.
  private taken: number | null = null
  private pen_at_ms = Number.NEGATIVE_INFINITY
  private frame = 0

  constructor(
    private readonly editor: Editor,
    private readonly grips: Grips,
    private readonly told: (drag: Drag) => void,
  ) {}

  listen(): () => void {
    const events = new AbortController()
    const options = { capture: true, signal: events.signal }
    const container = this.editor.getContainer()
    const uncontact = contacts_listen({ began: this.began, ended: this.ended })
    window.addEventListener('pointermove', this.move, options)

    // After the window's listeners have said whose the contact is, before the canvas's own.
    for (const name of ['pointerdown', 'pointermove', 'pointerup'] as const) {
      container.addEventListener(name, this.keep, options)
    }

    return () => {
      uncontact()
      events.abort()
      this.drop()
    }
  }

  private tell(held: Held, phase: Drag['phase'], at: VecLike): void {
    if (held.id === null) return

    const { x, y } = this.editor.screenToPage(at)
    this.told({ id: held.id, phase, x, y })
  }

  private began = (contact: Contact) => {
    if (contact.type === 'pen') this.pen_at_ms = contact.at_ms

    // A drag let go off the canvas, over the chat: its pointer is the canvas's own again.
    if (contact.id === this.taken) this.taken = null

    // Another contact: the canvas has a use for both, or the Pencil writes.
    if (this.held !== null) return this.drop()

    const resting = contact.at_ms - this.pen_at_ms < pencil_quiet_ms

    if (!contact_free(this.editor, contact) || (contact.type === 'touch' && resting)) return

    const { isPenMode } = this.editor.getInstanceState()
    const point = this.editor.screenToPage(contact)
    const id = this.grips.under(point)
    const asleep = id === null && isPenMode ? this.grips.asleep(point) : null

    if (id === null && asleep === null) return

    const fresh = { woken: null, woken_ms: 0, begun: false, lifted: false }
    this.held = { contact, id, asleep, at: contact, ...fresh }
    this.taken = isPenMode ? null : contact.id
  }

  private keep = (event: PointerEvent) => {
    if (event.pointerId !== this.taken) return

    event.stopPropagation()

    if (event.type === 'pointerup') this.taken = null
  }

  private begin(held: Held): void {
    if (held.begun) return

    held.begun = true
    this.tell(held, 'start', held.contact)
  }

  // Starts the script of a drawing dragged while it was still, and looks each frame whether the
  // script now grabs what the finger went down on. Then all of the drag so far is told at once.
  private wake(held: Held): void {
    const now = performance.now()

    if (held.asleep !== null && (held.lifted || now - held.contact.at_ms >= pinch_ms)) {
      this.grips.start(held.asleep)
      held.woken = held.asleep
      held.asleep = null
      held.woken_ms = now
    }

    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0

      if (held.asleep !== null) return this.wake(held)

      held.id = this.grips.under(this.editor.screenToPage(held.contact))

      if (held.id === null) {
        if (performance.now() - held.woken_ms < wake_max_ms) this.wake(held)
        else this.rest()

        return
      }

      this.begin(held)
      this.tell(held, held.lifted ? 'end' : 'move', held.at)

      if (held.lifted) this.rest()
    })
  }

  // One move a frame, the newest: more than a screen shows would only wait in the script.
  private move = (event: PointerEvent) => {
    const held = this.held

    if (held === null || held.lifted || event.pointerId !== held.contact.id) return

    const { clientX: x, clientY: y } = event
    const far = Math.hypot(x - held.contact.x, y - held.contact.y) >= begin_px

    if (!held.begun && !far) return

    held.at = { x, y }

    if (held.id === null) return this.wake(held)

    this.begin(held)
    this.frame ||= requestAnimationFrame(() => {
      this.frame = 0
      this.tell(held, 'move', held.at)
    })
  }

  private ended = (ending: Ending) => {
    const held = this.held

    if (ending.contact.type === 'pen') this.pen_at_ms = performance.now()

    if (held === null || ending.contact.serial !== held.contact.serial) return

    if (ending.reason !== 'up') return this.drop()

    if (held.id === null) {
      const { x, y } = ending
      const still = Math.hypot(x - held.contact.x, y - held.contact.y) < begin_px
      held.at = { x, y }
      held.lifted = true

      // A press that stayed still is a tap, which starts the script and is told as one.
      return still && held.asleep !== null ? this.rest() : this.wake(held)
    }

    this.begin(held)
    this.rest()
    this.tell(held, 'end', ending)
  }

  private rest(): void {
    cancelAnimationFrame(this.frame)
    this.frame = 0
    this.held = null
  }

  // The contact is no drag any more. A script that has heard of it hears that it is over, and one
  // that it started is stopped: it was a resting hand, or a slow pinch, and no one's start.
  private drop(): void {
    const held = this.held
    this.rest()

    if (held?.begun) this.tell(held, 'cancel', held.at)

    if (held?.woken != null && !held.lifted) this.grips.stop(held.woken)
  }
}

// Tells of drags from what `grips` finds at a point of the page, until the returned stop.
export function drags_listen(
  editor: Editor,
  grips: Grips,
  told: (drag: Drag) => void,
): () => void {
  return new Drags(editor, grips, told).listen()
}
