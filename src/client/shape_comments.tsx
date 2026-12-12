// Comments pinned to shapes, on the canvas where they are about. With shapes selected, a small
// button at the selection's corner opens a box to write in, there and then. A written comment
// stays as a numbered marker at its shapes' corner, following them as the canvas moves, and a
// press opens it again. A plate at the foot of the canvas counts them and sends them all as
// one message (`shape_comments.ts`). Nothing here runs while the pen is drawing with no
// comment pinned: the layer reads the camera only when it has something to place.

import './shape_comments.css'
import { ChatCenteredText } from '@phosphor-icons/react/dist/csr/ChatCenteredText'
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react'
import { flushSync } from 'react-dom'
import { Box, useEditor, useValue, type Editor, type TLShapeId } from 'tldraw'
import { comment_length_max } from '../shared/shape_comments'
import { comment_index, markers_place, type Pinned, type Point } from './comment_drafts'
import { comment_lasso_tool, type CommentLasso } from './comment_lasso'
import type { CommentStore, Open } from './comment_store'
import { icon_check_small, icon_delete, icon_send } from './icons'
import { in_front } from './page_in_front'
import { TalkBoard } from './talk_board'
import { Button } from './button'

const marker_px = 36
const corner_gap_px = 10
const box_width_px = 288
const edge_px = 8

type Marker = Pinned & { n: number; at: Point; active: boolean }

type Layer = {
  markers: Marker[]
  add: Point | null
  box: { open: Open; text: string; at: Point; n: number | null } | null
  count: number
  sending: boolean
  pane: { w: number; h: number }
}

const nothing: Layer = {
  markers: [],
  add: null,
  box: null,
  count: 0,
  sending: false,
  pane: { w: 0, h: 0 },
}

// The top right corner of these shapes together, on the screen, a little clear of them.
function corner_of(editor: Editor, ids: readonly string[]): Point | null {
  const boxes = ids
    .flatMap((id) => {
      const shape = editor.getShape(id as TLShapeId)
      return shape !== undefined && in_front(editor, shape) ? [shape] : []
    })
    .map((shape) => editor.getShapePageBounds(shape))
    .filter((box) => box !== undefined)

  if (boxes.length === 0) return null

  const all = Box.Common(boxes)
  const corner = editor.pageToViewport({ x: all.maxX, y: all.minY })
  return { x: corner.x + corner_gap_px, y: corner.y }
}

function layer_read(editor: Editor, store: CommentStore, voice_annotate: boolean): Layer {
  const comments = store.live(editor)
  const selected = [...editor.getSelectedShapeIds()].sort()
  const open = store.open.get()

  if (comments.length === 0 && selected.length === 0 && open === null) return nothing

  const chosen = comment_index(comments, selected)
  const opened = open === null ? -1 : comments.findIndex((comment) => comment.key === open.key)

  // Offered only where the selection is in sight: with the pointer held at rest, or after a
  // lasso pick without voice listening. Read last so a pen going down never redraws this layer.
  const free = selected.length > 0 && chosen < 0 && open === null && !store.sending
  const tool = free ? editor.getCurrentToolId() : ''
  const adding =
    free &&
    ((tool === 'select' && editor.isIn('select.idle')) ||
      (tool === comment_lasso_tool && !voice_annotate && editor.isIn('comment_lasso.idle')))
  const pane = { w: editor.getViewportScreenBounds().w, h: editor.getViewportScreenBounds().h }
  const fresh = open !== null && opened < 0 ? open.ids.filter(store.present(editor)) : null
  const last = fresh ?? (adding ? selected : null)
  const corners = comments.map((comment) => corner_of(editor, comment.ids))
  corners.push(last === null ? null : corner_of(editor, last))
  const placed = markers_place(corners, marker_px, pane)
  const markers: Marker[] = []

  for (const [index, comment] of comments.entries()) {
    const at = placed[index]

    if (at != null && index !== opened) {
      markers.push({ ...comment, n: index + 1, at, active: index === chosen })
    }
  }

  // The box stays with its shapes, and inside the pane however far they are moved out of it.
  const index = opened >= 0 ? opened : comments.length
  const at = placed[index] ?? corners[index] ?? null
  const text = comments[opened]?.text ?? ''
  const box = open !== null && at !== null ? { open, text, at, n: opened + 1 || null } : null
  const add = adding ? (placed[comments.length] ?? null) : null
  return { markers, add, box, count: comments.length, sending: store.sending, pane }
}

// Presses here are the comment layer's own: the canvas never draws, selects or pans for one.
const own_presses = {
  onPointerDown: (event: { stopPropagation: () => void }) => event.stopPropagation(),
  onTouchStartCapture: (event: { stopPropagation: () => void }) => event.stopPropagation(),
}

function open_for_selection(editor: Editor, store: CommentStore, lasso?: CommentLasso): Open {
  const selected = editor.getSelectedShapeIds()
  const pick = lasso?.pending_for(selected) ?? null

  if (pick === null) return { key: store.key_new(), ids: selected }

  return { key: store.key_new(), ids: pick.ids, ordered: pick.ordered, strokes: pick.strokes }
}

function use_comment_layer(editor: Editor, store: CommentStore): Layer {
  const take = useContext(TalkBoard)?.take ?? null
  const voice = useValue(
    'voice annotate',
    () => take !== null && take.mode.get() === 'annotate' && take.phase.get() !== 'idle',
    [take],
  )
  return useValue('comment layer', () => layer_read(editor, store, voice), [editor, store, voice])
}

export function ShapeComments({ store, lasso }: { store: CommentStore; lasso?: CommentLasso }) {
  const editor = useEditor()
  const layer = use_comment_layer(editor, store)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const open = store.open.get()

    if (layer.box !== null || open === null) return

    store.write(editor, open, store.typing)
    store.open.set(null)
  }, [layer.box, store, editor])

  const open = (opened: Open, text: string) => {
    store.typing = text
    flushSync(() => store.open.set(opened))
    root.current?.querySelector('textarea')?.focus({ preventScroll: true })
  }
  const edit = (marker: Marker) => {
    editor.run(() => editor.setSelectedShapes(marker.ids as TLShapeId[]), { history: 'ignore' })
    open({ key: marker.key, ids: marker.ids }, marker.text)
  }
  return (
    <div ref={root} className="comments">
      {layer.markers.map((marker) => (
        <button
          key={marker.key}
          type="button"
          className="comments__marker"
          aria-label={`Comment ${marker.n}: ${marker.text}`}
          aria-pressed={marker.active}
          disabled={layer.sending}
          style={{ transform: `translate(${marker.at.x}px, ${marker.at.y}px)` }}
          onClick={() => edit(marker)}
          {...own_presses}
        >
          {marker.n}
        </button>
      ))}
      {layer.add && (
        <button
          type="button"
          className="comments__add"
          aria-label="Comment on the selection"
          style={{ transform: `translate(${layer.add.x}px, ${layer.add.y}px)` }}
          onClick={() => open(open_for_selection(editor, store, lasso), '')}
          {...own_presses}
        >
          <ChatCenteredText size={20} weight="regular" aria-hidden="true" />
        </button>
      )}
      {layer.box && (
        <CommentBox
          key={layer.box.open.key}
          store={store}
          editor={editor}
          box={layer.box}
          pane={layer.pane}
        />
      )}
      <CommentTray store={store} editor={editor} count={layer.count} sending={layer.sending} />
    </div>
  )
}

type BoxProps = {
  store: CommentStore
  editor: Editor
  box: NonNullable<Layer['box']>
  pane: Layer['pane']
}

// The part of the pane a keyboard leaves in sight, so the box is never written in unseen.
function use_visible_height(pane_h: number, root: React.RefObject<HTMLElement>): number {
  const [visible, visible_set] = useState(pane_h)
  useLayoutEffect(() => {
    const viewport = window.visualViewport
    const update = () => {
      const top = root.current?.offsetParent?.getBoundingClientRect().top ?? 0
      const seen = viewport ? viewport.offsetTop + viewport.height - top : pane_h
      visible_set(Math.min(pane_h, Math.round(seen)))
    }
    update()
    viewport?.addEventListener('resize', update)
    viewport?.addEventListener('scroll', update)
    return () => {
      viewport?.removeEventListener('resize', update)
      viewport?.removeEventListener('scroll', update)
    }
  }, [pane_h, root])
  return visible
}

function CommentBox({ store, editor, box, pane }: BoxProps) {
  const root = useRef<HTMLDivElement>(null)
  const [text, text_set] = useState(box.text)
  const [refusal, refuse] = useState('')
  const [height, height_set] = useState(0)
  const visible_h = use_visible_height(pane.h, root)
  useLayoutEffect(() => height_set(root.current?.offsetHeight ?? 0), [text, refusal])
  const close = () => {
    store.open.set(null)
    editor.focus()
  }
  const write = (words: string) => {
    const refused = store.write(editor, box.open, words)

    if (refused === null) return close()

    refuse(refused)
  }
  const write_outside = (words: string) => {
    const refused = store.write(editor, box.open, words)

    if (refused === null || words === box.text) return store.open.set(null)

    refuse(refused)
  }

  use_kept_outside(root, text, write_outside)
  const key = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    event.stopPropagation()

    if (event.key === 'Escape') return close()

    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return

    event.preventDefault()
    write(text)
  }
  const change = (event: ChangeEvent<HTMLTextAreaElement>) => {
    store.typing = event.target.value
    text_set(event.target.value)
    refuse('')
  }
  const x = Math.max(edge_px, Math.min(box.at.x, pane.w - box_width_px - edge_px))
  const y = Math.max(edge_px, Math.min(box.at.y, visible_h - height - edge_px))
  return (
    <div
      ref={root}
      className="comments__box"
      role="group"
      aria-label={box.n === null ? 'New comment' : `Comment ${box.n}`}
      style={{ transform: `translate(${x}px, ${y}px)`, width: box_width_px }}
      {...own_presses}
    >
      <BoxRow
        text={text}
        editing={box.n !== null}
        change={change}
        onKeyDown={key}
        write={write}
      />
      {refusal && <p role="alert">{refusal}</p>}
    </div>
  )
}

type RowProps = {
  text: string
  editing: boolean
  change: (event: ChangeEvent<HTMLTextAreaElement>) => void
  onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void
  write: (words: string) => void
}

// The field, as tall as its words, with Done beside it and Delete for a comment already made.
function BoxRow({ text, editing, change, onKeyDown, write }: RowProps) {
  return (
    <div className="comments__row">
      <span className="comments__field-box">
        <span className="comments__mirror" aria-hidden="true">{`${text} `}</span>
        <textarea
          className="comments__field"
          aria-label="Comment"
          placeholder="Comment"
          autoComplete="off"
          rows={1}
          maxLength={comment_length_max}
          value={text}
          onChange={change}
          onKeyDown={onKeyDown}
        />
      </span>
      {editing && (
        <Button
          kind="icon"
          className="comments__delete"
          aria-label="Delete comment"
          onClick={() => write('')}
        >
          {icon_delete}
        </Button>
      )}
      <Button kind="send" className="comments__done" aria-label="Done" onClick={() => write(text)}>
        {icon_check_small}
      </Button>
    </div>
  )
}

// A press anywhere else keeps what was written: nothing typed is lost to a stray tap.
function use_kept_outside(
  root: React.RefObject<HTMLElement>,
  text: string,
  keep: (text: string) => void,
) {
  const latest = useRef({ text, keep })
  latest.current = { text, keep }
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) latest.current.keep(latest.current.text)
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [root])
}

type TrayProps = { store: CommentStore; editor: Editor; count: number; sending: boolean }

function CommentTray({ store, editor, count, sending }: TrayProps) {
  const port = useValue('comment port', () => store.port.get(), [store])
  const said = useValue('comment said', () => store.said.get(), [store])

  if (count === 0 && said === null) return null

  const reason = sending ? 'Sending' : (port?.reason ?? null)
  const label = `${count} ${count === 1 ? 'comment' : 'comments'}`
  return (
    <div className="comments__tray" role="group" aria-label="Comments" {...own_presses}>
      {count > 0 && (
        <div className="comments__plate">
          <span className="comments__count">
            {label}
            {reason && <small>{reason}</small>}
          </span>
          <Button
            kind="send"
            className="comments__send"
            aria-label="Send comments"
            disabled={port === null || reason !== null}
            onClick={() => void store.send(editor)}
          >
            {icon_send}
          </Button>
        </div>
      )}
      {said && (
        <p role={said.trouble ? 'alert' : 'status'} data-trouble={said.trouble}>
          {said.text}
        </p>
      )}
    </div>
  )
}
