// A board's scripts on the canvas. A tap on a shape that carries a script starts it on this
// screen, and a tap on the empty paper beside it stops it: the drawing is all there is to see.
// Its stop is there all the same, unseen until the keyboard comes to it. Where no such tap can
// be made, a marker at the shape's lower left corner starts and stops it, and a script that
// failed has that marker anywhere, to say why. Words a running script puts beside shapes are
// shown under them. A running script that hides its own shape has its stop standing where the
// shape was, with the words it put by that shape inside: one control in one place, whose start
// is the drawing's and whose stop is the person's. Nothing here is placed, and the camera is
// not read, on a board with no script.

import './scripts_layer.css'
import { useEffect } from 'react'
import {
  useEditor,
  useValue,
  type Editor,
  type TLShape,
  type TLShapeId,
  type VecLike,
} from 'tldraw'
import type { BoardScripts, ScriptState, Standing } from './board_scripts'
import { finger_uses_board } from './finger'
import { pencil_quiet_ms } from './block_scroll'
import { markers_place, type Point } from './comment_drafts'
import { contacts_listen } from './contacts'
import { contact_free, drags_listen } from './script_drags'
import { icon_run, icon_stop } from './icons'

const marker_px = 32
const gap_px = 6
const hit_margin_px = 10
const grab_margin_px = 22

// The largest button a stop stands in for, in the drawing's units. A script may hide a whole
// picture that carries it: its stop is then a button of this size in the picture's middle.
// Opened to show its words, a stop is no wider than this either.
const stood_w_max = 384
const stood_h_max = 96
const letter_px_min = 10

// `stood` is set on a stop that stands in its hidden shape's place: the words to show in it,
// and on the screen its least and greatest width, its height, the room at each end of it, and
// the size of its letters.
type Stood = Standing & {
  w: number
  w_max: number
  h: number
  end_px: number
  letter_px: number
}
type Marker = { id: string; state: ScriptState; at: Point; stood?: Stood; unseen?: boolean }
type Label = { id: string; text: string; at: Point }
type Layer = { markers: Marker[]; labels: Label[] }

const nothing: Layer = { markers: [], labels: [] }

// The lower left corner of a shape this screen shows, where this screen shows it.
function foot_of(editor: Editor, store: BoardScripts, id: string): Point | null {
  const shape = editor.getShape(id as TLShapeId)
  const box = shape && !editor.isShapeHidden(shape) ? store.poses.box(editor, id) : undefined
  return box === undefined ? null : editor.pageToViewport({ x: box.minX, y: box.maxY })
}

// The stop of a running script that has hidden its own shape from this screen. It begins as
// that shape's very box and opens to the right as far as its words need, its left edge where
// it was: the button itself becomes the stop. It grows and shrinks with the drawing, as the
// shape does, but never too small to press.
function stood_of(
  editor: Editor,
  store: BoardScripts,
  id: string,
  { said, phase }: Standing,
): { at: Point; stood: Stood } | null {
  const box = store.poses.box(editor, id)

  if (box === undefined) return null

  const zoom = editor.getZoomLevel()
  const w = Math.max(marker_px, Math.min(box.w, stood_w_max) * zoom)
  const h = Math.max(marker_px, Math.min(box.h, stood_h_max) * zoom)
  const w_max = Math.max(w, stood_w_max * zoom)
  const letter_px = h * 0.375

  // The mark stands in the middle of a small button, which holds a mark alone, and stays there
  // as the words come out beside it. Words too small to read are left out.
  const end_px = (Math.min(w, h * 1.5) - letter_px) / 2
  const words = letter_px >= letter_px_min ? said : ''
  const middle = editor.pageToViewport(box.center)
  const at = { x: middle.x - w / 2, y: middle.y - h / 2 }
  return { at, stood: { phase, said: words, w, w_max, h, end_px, letter_px } }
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
// a finger while the Pencil holds the tools, or a finger holding nothing where it is the pen.
const tappable = (editor: Editor) =>
  editor.getCurrentToolId() === 'hand' ||
  editor.getInstanceState().isPenMode ||
  finger_uses_board(editor)

function layer_read(editor: Editor, store: BoardScripts): Layer {
  const states = store.states.get()
  const said = store.labels.get()

  if (states.size === 0 && said.size === 0 && store.standing.get().size === 0) return nothing

  const bounds = editor.getViewportScreenBounds()
  const pane = { w: bounds.w, h: bounds.h }
  const quiet = tappable(editor)
  const standing = standing_read(editor, store)
  const ids = [...states].flatMap(([id, state]) =>
    (typeof state === 'string' && quiet) || standing.has(id) ? [] : [id],
  )

  // Kept in the pane wherever the drawing is: what runs can always be stopped.
  const unseen = [...states].flatMap(([id, state]) => {
    const foot = state !== 'running' || ids.includes(id) ? null : foot_of(editor, store, id)

    if (foot === null || standing.has(id)) return []

    const x = Math.max(0, Math.min(foot.x, pane.w - marker_px))
    const y = Math.max(0, Math.min(foot.y + gap_px, pane.h - marker_px))
    return [{ id, state, at: { x, y }, unseen: true }]
  })
  const feet = ids.map((id) => {
    const foot = foot_of(editor, store, id)
    return foot === null ? null : { x: foot.x, y: foot.y + gap_px }
  })
  const placed = markers_place(feet, marker_px, pane)
  const under = ids.flatMap((id, index) => {
    const at = placed[index]
    return at == null ? [] : [{ id, state: states.get(id)!, at }]
  })
  const stood = [...standing].flatMap(([id, held]) => {
    const place = stood_of(editor, store, id, held)

    if (place === null) return []

    const x = place.at.x + place.stood.w / 2
    const y = place.at.y + place.stood.h / 2
    const inside = x > 0 && y > 0 && x < pane.w && y < pane.h
    return inside ? [{ id, state: 'running' as const, ...place }] : []
  })
  const markers = [...under, ...unseen, ...stood]
  const labels = [...said].flatMap(([id, text]) => {
    const foot = standing.has(id) ? null : foot_of(editor, store, id)
    const inside = foot !== null && foot.x < pane.w && foot.y < pane.h && foot.y > -40
    const beside = ids.includes(id) ? marker_px + gap_px : 0
    return inside ? [{ id, text, at: { x: foot.x + beside, y: foot.y + gap_px } }] : []
  })
  return { markers, labels }
}

const margin_of = (editor: Editor) => hit_margin_px / editor.getZoomLevel()

// What a person sees at a point: a shape a script has moved there, or one in its own place,
// whichever is in front.
function seen_at(editor: Editor, store: BoardScripts, point: VecLike): string | null {
  const margin = margin_of(editor)
  const moved = store.poses.moved(editor)
  const filter = (shape: TLShape) => !moved.has(shape.id)
  const options = { hitInside: true, hitLabels: true, margin, filter }
  const here = [
    store.poses.at(editor, point, margin, moved),
    editor.getShapeAtPoint(point, options)?.id,
  ]
  const back_first = editor.getCurrentPageShapesSorted()
  return back_first.filter((shape) => here.includes(shape.id)).at(-1)?.id ?? null
}

// A tap on the empty paper stops every running script but those whose stop stands to be pressed:
// nothing on the screen says which of the others would be meant. A tap that only just missed a
// drawing, or fell between its parts, was meant for that drawing, and stops none.
function paper_tapped(editor: Editor, store: BoardScripts, point: VecLike): void {
  const near = grab_margin_px / editor.getZoomLevel()
  const missed = (id: string) =>
    store.poses.box(editor, id)?.clone().expandBy(near).containsPoint(point) ?? false
  const states = [...store.states.get()]

  if (store.poses.at(editor, point, near, store.grabs()) !== null) return

  if (states.some(([id]) => missed(id))) return

  const standing = standing_read(editor, store)

  for (const [id, state] of states) {
    if (state === 'running' && !standing.has(id)) store.stop(editor, id)
  }
}

// What a press on the canvas puts away: a menu or sheet that is open, and the keyboard of a
// field. A tap that did so was for that.
const open_css = '[aria-expanded="true"], textarea:focus, input:focus, .chat__field:focus'
const put_away = (element: Element) => !element.isConnected || !element.matches(open_css)

// A tap that no tool takes, on a shape this screen shows or on the paper: the Mac's hand, or a
// finger while the Pencil holds the tools. The hand that holds the Pencil touches the paper
// between strokes, and stops nothing.
function taps_listen(
  editor: Editor,
  store: BoardScripts,
  tapped: (id: string) => void,
): () => void {
  let candidate: number | null = null
  let pen_at_ms = Number.NEGATIVE_INFINITY
  let open: Element[] = []
  return contacts_listen({
    began: (contact) => {
      if (contact.type === 'pen') pen_at_ms = contact.at_ms

      candidate = contact_free(editor, contact) ? contact.serial : null
      open = candidate === null ? [] : [...document.querySelectorAll(open_css)]
    },
    ended: ({ contact, tap, x, y }) => {
      if (contact.type === 'pen') pen_at_ms = performance.now()

      if (contact.serial !== candidate || !tap) return

      candidate = null
      const point = editor.screenToPage({ x, y })
      const id = seen_at(editor, store, point)
      const resting = contact.type === 'touch' && contact.at_ms - pen_at_ms < pencil_quiet_ms

      if (id !== null) tapped(id)
      else if (!resting && !open.some(put_away)) paper_tapped(editor, store, point)
    },
  })
}

function scripts_attach(editor: Editor, store: BoardScripts): () => void {
  // What is under the finger itself, or else what is near enough to be meant: a thin line is as
  // easy to take hold of as a button is to press.
  const under = (point: VecLike) => {
    const grabs = store.grabs()
    const near = grab_margin_px / editor.getZoomLevel()
    return store.poses.at(editor, point, 0, grabs) ?? store.poses.at(editor, point, near, grabs)
  }
  // A drag starts the script of the drawing a part is in. A shape with a script of its own is a
  // button, and is tapped.
  const asleep = (point: VecLike) => {
    const id = seen_at(editor, store, point)
    const script = id === null ? null : store.asleep(editor, id)
    return script === id ? null : script
  }
  const start = (script: string) => store.start(editor, script, false)
  const stop = (script: string) => store.stop(editor, script)
  const grips = { under, asleep, start, stop }
  return store.attach(
    editor,
    (tapped) => taps_listen(editor, store, tapped),
    (dragged) => drags_listen(editor, grips, dragged),
  )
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

const stood_style = (stood: Stood) => ({
  minWidth: stood.w,
  maxWidth: stood.w_max,
  height: stood.h,
  padding: `0 ${stood.end_px}px`,
  fontSize: stood.letter_px,
})

export function ScriptsLayer({ store }: { store: BoardScripts }) {
  const editor = useEditor()
  useEffect(() => scripts_attach(editor, store), [editor, store])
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
      {layer.markers.map(({ id, state, at, stood, unseen }) => (
        <button
          key={id}
          type="button"
          className="scripts__marker"
          aria-label={name_of(state)}
          aria-pressed={state === 'running'}
          data-failed={typeof state === 'object'}
          data-stood={stood !== undefined}
          data-unseen={unseen === true}
          data-phase={stood?.phase}
          disabled={stood?.phase === 'going'}
          title={typeof state === 'object' ? state.failed : undefined}
          style={{
            transform: `translate(${at.x}px, ${at.y}px)`,
            ...(stood && stood_style(stood)),
          }}
          onClick={() => (state === 'running' ? store.stop(editor, id) : store.start(editor, id))}
          {...own_presses}
        >
          {state === 'running' ? icon_stop : icon_run}
          {stood?.said ? (
            <span className="scripts__opens">
              <span className="scripts__said">{stood.said}</span>
            </span>
          ) : null}
        </button>
      ))}
    </div>
  )
}
