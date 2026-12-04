// A board's scripts on the canvas. A shape that carries a script has a marker at its lower
// left corner: a press starts the script on this screen, another stops it, and a script that
// failed says why. A tap on the shape itself starts it too, and where such a tap can be made
// a script not yet started has no marker: the shape is all there is to press. Words a running
// script puts beside shapes are shown under them. A running script that hides its own shape
// has its stop standing where the shape was, with the words it put by that shape inside: one
// control in one place, whose start is the drawing's and whose stop is the person's. Nothing
// here is placed, and the camera is not read, on a board with no script.

import './scripts_layer.css'
import { useEffect } from 'react'
import { useEditor, useValue, type Editor, type TLShapeId } from 'tldraw'
import type { BoardScripts, ScriptState } from './board_scripts'
import { markers_place, type Point } from './comment_drafts'
import { contacts_listen } from './contacts'
import { icon_run, icon_stop } from './icons'

const marker_px = 32
const gap_px = 6
const hit_margin_px = 10

// `said` is set on a stop that stands in its hidden shape's place: the words to show in it.
type Marker = { id: string; state: ScriptState; at: Point; said?: string }
type Label = { id: string; text: string; at: Point }
type Layer = { markers: Marker[]; labels: Label[] }

const nothing: Layer = { markers: [], labels: [] }

// The lower left corner of a shape this screen shows, on the screen.
function foot_of(editor: Editor, id: string): Point | null {
  const shape = editor.getShape(id as TLShapeId)
  const box = shape && !editor.isShapeHidden(shape) ? editor.getShapePageBounds(shape) : undefined
  return box === undefined ? null : editor.pageToViewport({ x: box.minX, y: box.maxY })
}

// The middle of a shape a running script has hidden from this screen: where its stop stands.
function place_of(editor: Editor, id: string): Point | null {
  const shape = editor.getShape(id as TLShapeId)
  const box = shape && editor.isShapeHidden(shape) ? editor.getShapePageBounds(shape) : undefined
  return box === undefined ? null : editor.pageToViewport(box.center)
}

// Whether a tap on a shape reaches it here, as `taps_listen` hears one: with the Mac's hand,
// or a finger while the Pencil holds the tools.
const tappable = (editor: Editor) =>
  editor.getCurrentToolId() === 'hand' || editor.getInstanceState().isPenMode

function layer_read(editor: Editor, store: BoardScripts): Layer {
  const states = store.states.get()
  const said = store.labels.get()

  if (states.size === 0 && said.size === 0) return nothing

  const bounds = editor.getViewportScreenBounds()
  const pane = { w: bounds.w, h: bounds.h }
  const quiet = tappable(editor)
  const ids = [...states].flatMap(([id, state]) => (state === 'idle' && quiet ? [] : [id]))
  const feet = ids.map((id) => {
    const foot = foot_of(editor, id)
    return foot === null ? null : { x: foot.x, y: foot.y + gap_px }
  })
  const placed = markers_place(feet, marker_px, pane)
  const under = ids.flatMap((id, index) => {
    const at = placed[index]
    return at == null ? [] : [{ id, state: states.get(id)!, at }]
  })
  const stood = [...states].flatMap(([id, state]) => {
    const at = state === 'running' ? place_of(editor, id) : null
    const inside = at !== null && at.x > 0 && at.y > 0 && at.x < pane.w && at.y < pane.h
    return inside ? [{ id, state, at, said: said.get(id) ?? '' }] : []
  })
  const markers = [...under, ...stood]
  const labels = [...said].flatMap(([id, text]) => {
    const foot = foot_of(editor, id)
    const inside = foot !== null && foot.x < pane.w && foot.y < pane.h && foot.y > -40
    const beside = ids.includes(id) ? marker_px + gap_px : 0
    return inside ? [{ id, text, at: { x: foot.x + beside, y: foot.y + gap_px } }] : []
  })
  return { markers, labels }
}

// A tap that no tool takes, on a shape this screen shows: the Mac's hand, or a finger while
// the Pencil holds the tools.
function taps_listen(editor: Editor, tapped: (id: string) => void): () => void {
  let candidate: number | null = null
  return contacts_listen({
    began: (contact) => {
      const target = contact.target
      const on_canvas = target instanceof Element && target.closest('.tl-canvas') !== null
      const hand = editor.getCurrentToolId() === 'hand'
      const beside_pen = editor.getInstanceState().isPenMode && contact.type !== 'pen'
      const free = contact.primary && contact.alone && contact.button === 0
      candidate = free && on_canvas && (hand || beside_pen) ? contact.serial : null
    },
    ended: (ending) => {
      if (ending.contact.serial !== candidate || !ending.tap) return

      candidate = null
      const shape = editor.getShapeAtPoint(editor.screenToPage({ x: ending.x, y: ending.y }), {
        hitInside: true,
        hitLabels: true,
        margin: hit_margin_px / editor.getZoomLevel(),
      })

      if (shape !== undefined) tapped(shape.id)
    },
  })
}

// Presses here are this layer's own: the canvas never draws, selects or pans for one.
const own_presses = {
  onPointerDown: (event: { stopPropagation: () => void }) => event.stopPropagation(),
  onTouchStartCapture: (event: { stopPropagation: () => void }) => event.stopPropagation(),
}

const name_of = (state: ScriptState) =>
  state === 'running'
    ? 'Stop script'
    : state === 'idle'
      ? 'Run script'
      : `Script failed: ${state.failed}. Run again`

export function ScriptsLayer({ store }: { store: BoardScripts }) {
  const editor = useEditor()
  useEffect(() => store.attach(editor, (tapped) => taps_listen(editor, tapped)), [editor, store])
  const layer = useValue('scripts layer', () => layer_read(editor, store), [editor, store])

  if (layer === nothing) return null

  return (
    <div className="scripts">
      {layer.labels.map((label) => (
        <p
          key={label.id}
          className="scripts__label"
          style={{ transform: `translate(${label.at.x}px, ${label.at.y}px)` }}
        >
          {label.text}
        </p>
      ))}
      {layer.markers.map(({ id, state, at, said }) => (
        <button
          key={id}
          type="button"
          className="scripts__marker"
          aria-label={name_of(state)}
          aria-pressed={state === 'running'}
          data-failed={typeof state === 'object'}
          data-stood={said !== undefined}
          title={typeof state === 'object' ? state.failed : undefined}
          style={{ transform: `translate(${at.x}px, ${at.y}px)` }}
          onClick={() => (state === 'running' ? store.stop(editor, id) : store.start(editor, id))}
          {...own_presses}
        >
          {state === 'running' ? icon_stop : icon_run}
          {said ? <span className="scripts__said">{said}</span> : null}
        </button>
      ))}
    </div>
  )
}
