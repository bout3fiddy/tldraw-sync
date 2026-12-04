// A place on the canvas that words in the chat are about, and going there. A comment pinned
// to shapes names its place (`shared/shape_comments.ts`): the shapes, and for a block of text
// perhaps a line of its file. Pressing the comment in the chat brings this screen's view to
// that place and rings it once. Nothing is written to the board: where a screen looks, and
// how far a block's window is scrolled, are that screen's own.

import './place_go.css'
import { createContext, useCallback, useLayoutEffect, useState } from 'react'
import { atom, Box, useEditor, useValue, type Editor, type TLShape, type TLShapeId } from 'tldraw'
import { assert } from '../shared/assert'
import { block_read } from '../shared/board_block'
import { block_rows_default } from '../shared/block_window'
import { block_card_box } from './block_reach'
import { block_scroll_to, block_window_of } from './block_scroll'
import { camera_fit } from './surface_fit'

export type Place = { readonly ids: readonly string[]; readonly line?: number }

// Going to a place from the chat: false when none of its shapes is on this screen now.
export type Go = (place: Place) => boolean
export const PlaceGo = createContext<Go | null>(null)

// Lines kept in sight above the one a place names, so it is read in its setting.
const lines_before = 2
const ring_pad_px = 8

type Ring = { readonly box: Box; readonly n: number }
const ring = atom<Ring | null>('place ring', null)
let rings_count = 0

function shapes_shown(editor: Editor, ids: readonly string[]): TLShape[] {
  return ids.flatMap((id) => {
    const shape = editor.getShape(id as TLShapeId)
    return shape !== undefined && !editor.isShapeHidden(shape) ? [shape] : []
  })
}

// Where a line of a block is on the page. A block seen through a window is scrolled to the
// line, and its card is the place; a block shown whole gives the lines around the one named.
function line_box(editor: Editor, shape: TLShape, line: number): Box | null {
  const block = block_read(shape.meta)
  const card = block_card_box(editor, shape)
  const text = editor.getShapePageBounds(shape)

  if (block === null || card === undefined || text === undefined) return null

  if (!editor.isShapeOfType(shape, 'text')) return null

  const count = Math.max(1, shape.props.richText.content.length)
  const index = Math.min(count - 1, Math.max(0, line - block.first))
  const from = Math.max(0, index - lines_before)
  const shown = block_window_of(editor, shape)

  if (shown !== null) {
    block_scroll_to(shape.id, from * shown.line_px, shown)
    return card
  }

  const line_h = text.h / count
  const rows = Math.min(count - from, block_rows_default)
  assert(rows >= 1 && line_h >= 0, 'a block shows the line a place names')
  return new Box(card.x, text.y + from * line_h, card.w, rows * line_h)
}

// The page's box of a place, or null when this screen shows none of it.
export function place_box(editor: Editor, place: Place): Box | null {
  assert(place.ids.length > 0, 'a place names a shape')
  const shapes = shapes_shown(editor, place.ids)

  if (shapes.length === 0) return null

  if (place.line !== undefined && shapes.length === 1) {
    const at_line = line_box(editor, shapes[0]!, place.line)

    if (at_line !== null) return at_line
  }

  const boxes = shapes.flatMap((shape) => {
    const box = block_card_box(editor, shape) ?? editor.getShapePageBounds(shape)
    return box === undefined ? [] : [box]
  })
  return boxes.length === 0 ? null : Box.Common(boxes)
}

// Brings the view to a place and rings it. Says whether there was anything to go to.
export function place_go(editor: Editor, place: Place): boolean {
  const box = place_box(editor, place)

  if (box === null) return false

  assert(box.w >= 0 && box.h >= 0, 'a place has a size')
  camera_fit(editor, box)
  rings_count += 1
  ring.set({ box, n: rings_count })
  return true
}

function canvas_covered(editor: Editor): boolean {
  const surface = editor.getContainer().closest<HTMLElement>('.surface')
  assert(surface !== null, 'the canvas lies in its surface')
  return getComputedStyle(surface).visibility === 'hidden'
}

// How a page goes to a place from its chat. Where the chat covers the canvas it closes first,
// and the view moves once the canvas has its room back. `before` runs ahead of every move:
// the stage uses it to stop following the board.
export function use_place_go(
  editor: Editor | null,
  chat_open: boolean,
  chat_close: () => void,
  before?: () => void,
): Go {
  const [waiting, waiting_set] = useState<Place | null>(null)
  useLayoutEffect(() => {
    if (waiting === null || chat_open || editor === null) return

    waiting_set(null)
    place_go(editor, waiting)
  }, [waiting, chat_open, editor])
  return useCallback(
    (place) => {
      if (editor === null || place_box(editor, place) === null) return false

      before?.()

      if (!canvas_covered(editor)) return place_go(editor, place)

      waiting_set(place)
      chat_close()
      return true
    },
    [editor, chat_close, before],
  )
}

// The ring around the place just gone to. It fades by itself and takes no press.
export function PlaceRing() {
  const editor = useEditor()
  const shown = useValue(
    'place ring',
    () => {
      const now = ring.get()

      if (now === null) return null

      const from = editor.pageToViewport({ x: now.box.minX, y: now.box.minY })
      const to = editor.pageToViewport({ x: now.box.maxX, y: now.box.maxY })
      return { n: now.n, x: from.x, y: from.y, w: to.x - from.x, h: to.y - from.y }
    },
    [editor],
  )

  if (shown === null) return null

  return (
    <div className="place-ring">
      <div
        key={shown.n}
        className="place-ring__ring"
        style={{
          transform: `translate(${shown.x - ring_pad_px}px, ${shown.y - ring_pad_px}px)`,
          width: shown.w + 2 * ring_pad_px,
          height: shown.h + 2 * ring_pad_px,
        }}
        onAnimationEnd={() => ring.get()?.n === shown.n && ring.set(null)}
      />
    </div>
  )
}
