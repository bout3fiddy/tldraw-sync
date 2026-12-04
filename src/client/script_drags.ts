// A finger dragged from a shape that a running script grabs (`board.grab`), or the Mac's hand.
// It is the canvas's own list of contacts that says what began and how it ended, so a drag and
// a tap agree on every contact.
//
// The Pencil always writes, and a finger laid down with it is a resting hand. A second finger
// is the canvas's pinch. Either of them cancels a drag, and a drag is told only once the finger
// has gone a little way or has lifted, so that the first finger of a pinch moves nothing.

import type { Editor, VecLike } from 'tldraw'
import { pencil_quiet_ms } from './block_scroll'
import { contacts_listen, type Contact, type Ending } from './contacts'
import type { Drag } from '../shared/board_script'

const begin_px = 4

type Held = {
  readonly contact: Contact
  readonly id: string
  begun: boolean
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
    private readonly under: (point: VecLike) => string | null,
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

    const id = this.under(this.editor.screenToPage(contact))

    if (id === null) return

    this.held = { contact, id, begun: false, at: contact }
    this.taken = this.editor.getInstanceState().isPenMode ? null : contact.id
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

  // One move a frame, the newest: more than a screen shows would only wait in the script.
  private move = (event: PointerEvent) => {
    const held = this.held

    if (held === null || event.pointerId !== held.contact.id) return

    const { clientX: x, clientY: y } = event
    const far = Math.hypot(x - held.contact.x, y - held.contact.y) >= begin_px

    if (!held.begun && !far) return

    this.begin(held)
    held.at = { x, y }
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

    this.begin(held)
    this.rest()
    this.tell(held, 'end', ending)
  }

  private rest(): void {
    cancelAnimationFrame(this.frame)
    this.frame = 0
    this.held = null
  }

  // The contact is no drag any more. A script that has heard of it hears that it is over.
  private drop(): void {
    const held = this.held
    this.rest()

    if (held?.begun) this.tell(held, 'cancel', held.at)
  }
}

// Tells of drags from what `under` finds at a point of the page, until the returned stop.
export function drags_listen(
  editor: Editor,
  under: (point: VecLike) => string | null,
  told: (drag: Drag) => void,
): () => void {
  return new Drags(editor, under, told).listen()
}
