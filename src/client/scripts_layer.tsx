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
import type { BoardScripts, ScriptState, Standing } from './board_scripts'
import { markers_place, type Point } from './comment_drafts'
import { contacts_listen } from './contacts'
import { icon_run, icon_stop } from './icons'

const marker_px = 32
const gap_px = 6
const hit_margin_px = 10

// The largest button a stop stands in for, in the drawing's units. A script may hide a whole
// picture that carries it: its stop is then a button of this size in the picture's middle.
const stood_w_max = 384
const stood_h_max = 96
const letter_px_min = 10

// `stood` is set on a stop that stands in its hidden shape's place: the words to show in it,
// and on the screen the size of that shape and of letters that fit it.
type Stood = Standing & { w: number; h: number; letter_px: number }
type Marker = { id: string; state: ScriptState; at: Point; stood?: Stood }
type Label = { id: string; text: string; at: Point }
type Layer = { markers: Marker[]; labels: Label[] }

const nothing: Layer = { markers: [], labels: [] }

// The lower left corner of a shape this screen shows, on the screen.
function foot_of(editor: Editor, id: string): Point | null {
  const shape = editor.getShape(id as TLShapeId)
  const box = shape && !editor.isShapeHidden(shape) ? editor.getShapePageBounds(shape) : undefined
  return box === undefined ? null : editor.pageToViewport({ x: box.minX, y: box.maxY })
}

// The stop of a running script that has hidden its own shape from this screen: in that shape's
// middle and of its size, so that one takes the other's place and nothing moves. It grows and
// shrinks with the drawing, as the shape does, but never too small to press.
function stood_of(
  editor: Editor,
  id: string,
  { said, phase }: Standing,
): { at: Point; stood: Stood } | null {
  const shape = editor.getShape(id as TLShapeId)
  const box = shape && editor.getShapePageBounds(shape)

  if (box === undefined) return null

  const zoom = editor.getZoomLevel()
  const w = Math.max(marker_px, Math.min(box.w, stood_w_max) * zoom)
  const h = Math.max(marker_px, Math.min(box.h, stood_h_max) * zoom)

  // A letter is a little over half as wide as it is tall; the mark and the ends take the rest.
  // Words that would be too small to read are left out: the mark alone still says stop.
  const tall_px = h * 0.375
  const fits_px = Math.min(tall_px, w / (said.length * 0.56 + 2.6))
  const read = fits_px >= letter_px_min
  const letters = read ? { said, letter_px: fits_px } : { said: '', letter_px: tall_px }
  return { at: editor.pageToViewport(box.center), stood: { phase, w, h, ...letters } }
}

// The stops that stand for a shape: where the script hid its own, and where anything else has
// hidden the shape of a script still running, which must have a stop all the same.
function standing_read(editor: Editor, store: BoardScripts): Map<string, Standing> {
  const standing = new Map(store.standing.get())

  for (const [id, state] of store.states.get()) {
    const shape = editor.getShape(id as TLShapeId)

    if (state !== 'running' || standing.has(id) || !shape || !editor.isShapeHidden(shape)) continue

    standing.set(id, { said: store.labels.get().get(id) ?? '', phase: 'there' })
  }

  return standing
}

// Whether a tap on a shape reaches it here, as `taps_listen` hears one: with the Mac's hand,
// or a finger while the Pencil holds the tools.
const tappable = (editor: Editor) =>
  editor.getCurrentToolId() === 'hand' || editor.getInstanceState().isPenMode

function layer_read(editor: Editor, store: BoardScripts): Layer {
  const states = store.states.get()
  const said = store.labels.get()

  if (states.size === 0 && said.size === 0 && store.standing.get().size === 0) return nothing

  const bounds = editor.getViewportScreenBounds()
  const pane = { w: bounds.w, h: bounds.h }
  const quiet = tappable(editor)
  const standing = standing_read(editor, store)
  const ids = [...states].flatMap(([id, state]) =>
    (state === 'idle' && quiet) || standing.has(id) ? [] : [id],
  )
  const feet = ids.map((id) => {
    const foot = foot_of(editor, id)
    return foot === null ? null : { x: foot.x, y: foot.y + gap_px }
  })
  const placed = markers_place(feet, marker_px, pane)
  const under = ids.flatMap((id, index) => {
    const at = placed[index]
    return at == null ? [] : [{ id, state: states.get(id)!, at }]
  })
  const stood = [...standing].flatMap(([id, held]) => {
    const place = stood_of(editor, id, held)
    const at = place?.at
    const inside = at !== undefined && at.x > 0 && at.y > 0 && at.x < pane.w && at.y < pane.h
    return place !== null && inside ? [{ id, state: 'running' as const, ...place }] : []
  })
  const markers = [...under, ...stood]
  const labels = [...said].flatMap(([id, text]) => {
    const foot = standing.has(id) ? null : foot_of(editor, id)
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
      {layer.markers.map(({ id, state, at, stood }) => (
        <button
          key={id}
          type="button"
          className="scripts__marker"
          aria-label={name_of(state)}
          aria-pressed={state === 'running'}
          data-failed={typeof state === 'object'}
          data-stood={stood !== undefined}
          data-phase={stood?.phase}
          disabled={stood?.phase === 'going'}
          title={typeof state === 'object' ? state.failed : undefined}
          style={{
            transform: `translate(${at.x}px, ${at.y}px)`,
            ...(stood && { width: stood.w, height: stood.h, fontSize: stood.letter_px }),
          }}
          onClick={() => (state === 'running' ? store.stop(editor, id) : store.start(editor, id))}
          {...own_presses}
        >
          {state === 'running' ? icon_stop : icon_run}
          {stood?.said ? <span className="scripts__said">{stood.said}</span> : null}
        </button>
      ))}
    </div>
  )
}
