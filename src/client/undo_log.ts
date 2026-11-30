// An opt-in record of what Undo and Redo did on this device, for a fault that shows only on a
// physical iPad. It is off unless the address ends in `#undo-log`, which never leaves the
// browser. It keeps the last 32 lines in memory, shows them on this screen and sends nothing
// anywhere. A line holds the name of what happened, counts and yes or no: never a record, an
// id, a key, a position or any words of the board.
//
// Each line sets what the canvas holds beside what the page has put on screen, so a stroke
// that stays in sight can be told apart: still in the store, still in the page, or only still
// painted. `redraw` makes the browser paint the shapes again and writes nothing to the board.

import { atom, type Atom, type Editor } from 'tldraw'
import { assert } from '../shared/assert'
import type { HistoryEvent, HistoryProbe, HistoryState } from './native_history'

export const undo_log_hash = '#undo-log'
export const undo_log_lines_max = 32

export type SurfaceEvent = 'online' | 'offline' | 'painted' | 'redraw' | 'redrawn'

// Shapes on the page in the store, their nodes in the document, and the nodes culled from view.
export type SurfaceCounts = {
  readonly store_shapes: number
  readonly nodes: number
  readonly nodes_hidden: number
}

export function undo_log_enabled(hash: string): boolean {
  return hash === undo_log_hash
}

const flag = (value: boolean) => (value ? 1 : 0)
const depth = (value: number | null) => (value === null ? 'limit' : value)

// One line: `#7 undo next=person/none depth=3/0 ... store=4 nodes=4 hidden=0 online=1`. Pairs
// are Undo then Redo. Everything after the name is a count, a yes or no, or one of a few names.
export function undo_log_line(
  index: number,
  event: HistoryEvent | SurfaceEvent,
  state: HistoryState | null,
  surface: SurfaceCounts | null,
  online: boolean,
): string {
  assert(Number.isSafeInteger(index) && index >= 1, 'lines are counted from one')

  const parts: string[] = [`#${index}`, event]

  if (state !== null) {
    parts.push(
      `next=${state.undo_next}/${state.redo_next}`,
      `depth=${depth(state.undo_depth)}/${depth(state.redo_depth)}`,
      `floor=${state.undo_floor}/${state.redo_floor}`,
      `count=${state.undo_count}/${state.redo_count}`,
      `agent=${state.undo_steps}/${state.redo_steps}`,
      `queued=${state.queued}`,
      `waiting=${flag(state.waiting)}`,
    )
  }

  if (surface !== null) {
    parts.push(
      `store=${surface.store_shapes}`,
      `nodes=${surface.nodes}`,
      `hidden=${surface.nodes_hidden}`,
    )
  }

  parts.push(`online=${flag(online)}`)
  const line = parts.join(' ')
  assert(/^#\d+ [a-z_]+( [a-z]+=[a-z0-9/]+)+$/.test(line), 'a line holds names and counts only')
  return line
}

// A shape's background, where it has one, is a second node of the same shape.
function surface_counts(editor: Editor): SurfaceCounts {
  const nodes = editor
    .getContainer()
    .querySelectorAll<HTMLElement>('.tl-shape:not(.tl-shape-background)')
  let nodes_hidden = 0

  for (const node of nodes) {
    if (node.style.display === 'none') nodes_hidden += 1
  }

  assert(nodes_hidden <= nodes.length, 'culled nodes are among the nodes')
  return { store_shapes: editor.getCurrentPageShapeIds().size, nodes: nodes.length, nodes_hidden }
}

export type Frame = (run: () => void) => void

export class UndoLog implements HistoryProbe {
  enabled = false
  readonly lines: Atom<readonly string[]> = atom<readonly string[]>('undo log', [])
  private editor: Editor | null = null
  private online = false
  private written = 0
  private settling: SurfaceEvent | null = null
  private redrawing = false

  // The browser's next frame, replaceable so a test decides when a frame has passed.
  constructor(private readonly frame: Frame = (run) => void requestAnimationFrame(run)) {}

  attach(editor: Editor | null): void {
    this.editor = editor
  }

  connection(online: boolean): void {
    if (this.online === online) return

    this.online = online
    this.write(online ? 'online' : 'offline', null)
  }

  record(event: HistoryEvent, state: HistoryState): void {
    if (!this.enabled) return

    this.write(event, state)
    this.settled('painted')
  }

  private write(event: HistoryEvent | SurfaceEvent, state: HistoryState | null): void {
    if (!this.enabled) return

    this.written += 1
    const surface = this.editor === null ? null : surface_counts(this.editor)
    const line = undo_log_line(this.written, event, state, surface, this.online)
    const kept = [...this.lines.get(), line].slice(-undo_log_lines_max)
    assert(kept.length <= undo_log_lines_max, 'the log is bounded')
    this.lines.set(kept)
  }

  // What is on screen two frames later, once the page has rendered what the event changed.
  // One wait at a time: a later event within those frames is answered by the same line.
  private settled(event: SurfaceEvent): void {
    const waiting = this.settling !== null
    this.settling = event

    if (waiting) return

    this.frame(() => {
      this.frame(() => {
        const settled = this.settling
        this.settling = null
        assert(settled !== null, 'a wait names what it is for')
        this.write(settled, null)
      })
    })
  }

  // Takes the shapes out of layout for one frame and puts them back, so the browser must lay
  // out and paint them again from the page as it is. The store, and so the board, is not
  // touched. A stroke that goes only now had left the page already and was still painted.
  redraw(): void {
    const layer = this.editor?.getContainer().querySelector<HTMLElement>('.tl-shapes') ?? null

    if (!this.enabled || layer === null || this.redrawing) return

    this.redrawing = true
    this.write('redraw', null)
    const display = layer.style.display
    layer.style.display = 'none'
    void layer.offsetHeight
    this.frame(() => {
      layer.style.display = display
      this.redrawing = false
      this.settled('redrawn')
    })
  }
}
