// The agent's marks on the canvas. Shapes it says it is working on are framed, with its
// status at the frame's corner. Comments it pinned are numbered markers at the top left
// corner of their shapes, opposite the reader's own, and a press opens one to read and to
// resolve. Nothing is placed, and the camera is not read, while the agent has marked nothing.

import './agent_marks.css'
import { useEffect, useRef } from 'react'
import { Box, useEditor, useValue, type Editor, type TLShapeId } from 'tldraw'
import { agent_tint } from './agent_color'
import { AgentDisc } from './agent_disc'
import { block_card_box } from './block_reach'
import type { AgentMarks, Marks, Note } from './agent_marks'
import { markers_place, type Point } from './comment_drafts'
import { icon_check_small } from './icons'
import { in_front } from './page_in_front'
import { Button } from './button'

const marker_px = 36
const corner_gap_px = 10
const box_width_px = 320
const edge_px = 8
const frame_pad_px = 8

type Rect = { x: number; y: number; w: number; h: number }
type Placed = Note & { at: Point }
// Who a mark is from: the name, and the board's agents that give it a colour and a creature.
type Who = { by: string | null; agents: readonly string[] }
type Layer = {
  who: Who
  frame: (Rect & { text: string; who: Who }) | null
  markers: Placed[]
  box: Placed | null
  pane: { w: number; h: number }
}

const nobody: Who = { by: null, agents: [] }
const nothing: Layer = {
  who: nobody,
  frame: null,
  markers: [],
  box: null,
  pane: { w: 0, h: 0 },
}

// These shapes together, on the screen: those of them this screen shows. A block of text is
// its whole card, so a marker stands beside its line numbers and never on them.
function rect_of(editor: Editor, ids: readonly string[]): Rect | null {
  const boxes = ids.flatMap((id) => {
    const shape = editor.getShape(id as TLShapeId)

    if (shape === undefined || editor.isShapeHidden(shape) || !in_front(editor, shape)) return []

    const box = block_card_box(editor, shape) ?? editor.getShapePageBounds(shape)
    return box === undefined ? [] : [box]
  })

  if (boxes.length === 0) return null

  const all = Box.Common(boxes)
  const from = editor.pageToViewport({ x: all.minX, y: all.minY })
  const to = editor.pageToViewport({ x: all.maxX, y: all.maxY })
  return { x: from.x, y: from.y, w: to.x - from.x, h: to.y - from.y }
}

// The shapes in hand, a little clear of them.
function frame_read(editor: Editor, marks: Marks): Layer['frame'] {
  const held = marks.focus === null ? null : rect_of(editor, marks.focus.ids)

  if (held === null) return null

  return {
    x: Math.round(held.x - frame_pad_px),
    y: Math.round(held.y - frame_pad_px),
    w: Math.round(held.w + 2 * frame_pad_px),
    h: Math.round(held.h + 2 * frame_pad_px),
    text: marks.focus!.text,
    who: { by: marks.focus_by, agents: marks.agents },
  }
}

function layer_read(editor: Editor, store: AgentMarks): Layer {
  const marks = store.marks.get()

  if (marks.notes.length === 0 && marks.focus === null) return nothing

  const bounds = editor.getViewportScreenBounds()
  const pane = { w: bounds.w, h: bounds.h }
  const frame = frame_read(editor, marks)
  const who = { by: marks.by, agents: marks.agents }
  const corners = marks.notes.map((note) => {
    const rect = rect_of(editor, note.ids)
    return rect === null ? null : { x: rect.x - corner_gap_px - marker_px, y: rect.y }
  })
  const placed = markers_place(corners, marker_px, pane)
  const markers = marks.notes.flatMap((note, index) => {
    const at = placed[index]
    return at == null ? [] : [{ ...note, at }]
  })
  const open = store.open.get()
  return { who, frame, markers, box: markers.find((marker) => marker.key === open) ?? null, pane }
}

// An open comment lies above its marker, so it never covers the shapes it is about. With no
// room above, it lies under the marker instead.
const box_clear_px = 132
const box_x = (box: Placed, pane: Layer['pane']) =>
  Math.max(edge_px, Math.min(box.at.x, pane.w - box_width_px - edge_px))
const box_y = (box: Placed) => (box.at.y < box_clear_px ? box.at.y + marker_px + 8 : box.at.y - 8)

// Presses here are this layer's own: the canvas never draws, selects or pans for one.
const own_presses = {
  onPointerDown: (event: { stopPropagation: () => void }) => event.stopPropagation(),
  onTouchStartCapture: (event: { stopPropagation: () => void }) => event.stopPropagation(),
}

export function AgentMarksLayer({ store }: { store: AgentMarks }) {
  const editor = useEditor()
  const layer = useValue('agent marks layer', () => layer_read(editor, store), [editor, store])
  const root = useRef<HTMLDivElement>(null)
  const opened = layer.box !== null

  // A press anywhere else puts the open comment away.
  useEffect(() => {
    if (!opened) return

    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) store.open.set(null)
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [opened, store])

  if (layer === nothing) return null

  const { who, frame, box, pane } = layer
  const tint = agent_tint(who.by ?? undefined, who.agents)
  return (
    <div ref={root} className="agent-marks">
      {frame && <FocusFrame frame={frame} />}
      {layer.markers.map((marker) => (
        <button
          key={marker.key}
          type="button"
          className="agent-marks__marker"
          aria-label={`Agent comment ${marker.n}: ${marker.text}`}
          aria-expanded={marker.key === box?.key}
          style={{ ...tint, transform: `translate(${marker.at.x}px, ${marker.at.y}px)` }}
          onClick={() => store.open.set(marker.key === box?.key ? null : marker.key)}
          {...own_presses}
        >
          <AgentDisc name={who.by ?? undefined} agents={who.agents} />
          <span className="agent-marks__n">{marker.n}</span>
        </button>
      ))}
      {box && <NoteBox box={box} who={who} pane={pane} resolve={() => store.resolve(box)} />}
    </div>
  )
}

function FocusFrame({ frame }: { frame: NonNullable<Layer['frame']> }) {
  return (
    <div
      className="agent-marks__frame"
      role="status"
      aria-label={frame.text === '' ? 'Agent is working here' : `Agent: ${frame.text}`}
      style={{
        ...agent_tint(frame.who.by ?? undefined, frame.who.agents),
        transform: `translate(${frame.x}px, ${frame.y}px)`,
        width: frame.w,
        height: frame.h,
      }}
    >
      <span className="agent-marks__tab" data-bare={frame.text === '' && frame.who.by === null}>
        <AgentDisc name={frame.who.by ?? undefined} agents={frame.who.agents} />
        {frame.who.by !== null && <b>{frame.who.by}</b>}
        {frame.text}
      </span>
    </div>
  )
}

type NoteBoxProps = { box: Placed; who: Who; pane: Layer['pane']; resolve: () => void }

// A note is headed as an answer is in the chat: the agent's creature, its name, its colour.
function NoteBox({ box, who, pane, resolve }: NoteBoxProps) {
  return (
    <div
      className="agent-marks__box"
      role="group"
      aria-label={`Agent comment ${box.n}`}
      data-below={box.at.y < box_clear_px}
      style={{
        ...agent_tint(who.by ?? undefined, who.agents),
        transform: `translate(${box_x(box, pane)}px, ${box_y(box)}px)`,
        width: box_width_px,
      }}
      {...own_presses}
    >
      <div className="agent-marks__head">
        <AgentDisc name={who.by ?? undefined} agents={who.agents} />
        <b>{who.by ?? 'Agent'}</b>
        {box.of > 1 && <span>{`${box.n} of ${box.of}`}</span>}
        <Button
          kind="icon"
          className="agent-marks__resolve"
          aria-label="Resolve comment"
          onClick={resolve}
        >
          <span>{icon_check_small}</span>
        </Button>
      </div>
      <p>{box.text}</p>
    </div>
  )
}
