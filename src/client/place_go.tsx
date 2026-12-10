// A place on the canvas that words in the chat are about, and going there. A comment pinned
// to shapes names its place (`shared/shape_comments.ts`): the shapes, and for a block of text
// perhaps a line of its file. Pressing the comment in the chat brings this screen's view to
// that place and lays a wash of moss there that fades: under a whole thing, soft at its edges,
// or along the one line. Nothing is written to the board: where a screen looks, and how far a
// block's window is scrolled, are that screen's own.

import './place_go.css'
import { createContext, useCallback, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { atom, Box, useEditor, useValue, type Editor, type TLShape, type TLShapeId } from 'tldraw'
import { assert } from '../shared/assert'
import { block_read } from '../shared/board_block'
import { block_rows_default } from '../shared/block_window'
import { block_card_box } from './block_reach'
import { block_scroll_to, block_top_px, block_window_of } from './block_scroll'
import { camera_fit } from './surface_fit'
import { in_front, shapes_page } from './page_in_front'

export type Place = { readonly ids: readonly string[]; readonly line?: number }

// Going to a place from the chat: false when none of its shapes is on this screen now.
export type Go = (place: Place) => boolean
export const PlaceGo = createContext<Go | null>(null)

// Lines kept in sight above the one a place names, so it is read in its setting.
const lines_before = 2
// The band along a line stops short of the card's sides; the patch under a whole thing is a
// little larger than it. Both are the screen's pixels: a wash is as soft at any zoom.
const band_inset_px = 8
const patch_pad_px = 14

// Where the view goes, and where the wash lies: along a line, or under the whole place.
type Found = { readonly view: Box; readonly band: Box | null }
type Wash = { readonly box: Box; readonly line: boolean; readonly n: number }
const wash = atom<Wash | null>('place wash', null)
let washes_count = 0

function shapes_shown(editor: Editor, ids: readonly string[]): TLShape[] {
  return ids.flatMap((id) => {
    const shape = editor.getShape(id as TLShapeId)
    return shape !== undefined && !editor.isShapeHidden(shape) && in_front(editor, shape)
      ? [shape]
      : []
  })
}

// Where a line of a block is on the page. A block seen through a window is scrolled to the
// line, and its card is what the view comes to; a block shown whole gives the lines around
// the one named. Either way the band is the line itself, from side to side of the card.
function line_find(editor: Editor, shape: TLShape, line: number): Found | null {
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
    const line_h = text.h / shown.rows
    const row = index - block_top_px(shape.id, shown) / shown.line_px
    assert(row > -1 && row < shown.rows, 'a window shows the line a place names')
    return { view: card, band: new Box(card.x, text.y + row * line_h, card.w, line_h) }
  }

  const line_h = text.h / count
  const rows = Math.min(count - from, block_rows_default)
  assert(rows >= 1 && line_h >= 0, 'a block shows the line a place names')
  return {
    view: new Box(card.x, text.y + from * line_h, card.w, rows * line_h),
    band: new Box(card.x, text.y + index * line_h, card.w, line_h),
  }
}

function place_find(editor: Editor, place: Place): Found | null {
  assert(place.ids.length > 0, 'a place names a shape')
  const shapes = shapes_shown(editor, place.ids)

  if (shapes.length === 0) return null

  if (place.line !== undefined && shapes.length === 1) {
    const at_line = line_find(editor, shapes[0]!, place.line)

    if (at_line !== null) return at_line
  }

  const boxes = shapes.flatMap((shape) => {
    const box = block_card_box(editor, shape) ?? editor.getShapePageBounds(shape)
    return box === undefined ? [] : [box]
  })
  return boxes.length === 0 ? null : { view: Box.Common(boxes), band: null }
}

// The page's box of a place, or null when this screen shows none of it.
export function place_box(editor: Editor, place: Place): Box | null {
  return place_find(editor, place)?.view ?? null
}

// Whether a place can be gone to: its shapes on this page, or all on one other page, which going
// turns to. A place on another page is no less there: the chat names places on every page.
export function place_reachable(editor: Editor, place: Place): boolean {
  const page = shapes_page(editor, place.ids)

  if (page !== null && page !== editor.getCurrentPageId()) return true

  return place_box(editor, place) !== null
}

// How a place is gone to: from a note in the chat, or as a script walks a drawing. A walk
// fills the screen with the place, as a slide would, and leaves a whole place unwashed: the
// person chose where to go, and only a line still needs showing.
export type Going = 'note' | 'walk'

// Brings the view to a place and washes it. Says whether there was anything to go to.
export function place_go(editor: Editor, place: Place, going: Going = 'note'): boolean {
  // A place on another page of the board brings that page to the front first.
  const page = shapes_page(editor, place.ids)

  if (page !== null && page !== editor.getCurrentPageId()) editor.setCurrentPage(page)

  const found = place_find(editor, place)

  if (found === null) return false

  assert(found.view.w >= 0 && found.view.h >= 0, 'a place has a size')
  camera_fit(editor, found.view, going === 'walk')

  if (found.band === null && going === 'walk') return true

  washes_count += 1
  wash.set({ box: found.band ?? found.view, line: found.band !== null, n: washes_count })
  return true
}

// A chat sheet pulled up covers the canvas as soon as it is, though the canvas is hidden only once
// the sheet has risen over it (`styles.css`).
function canvas_covered(editor: Editor): boolean {
  const surface = editor.getContainer().closest<HTMLElement>('.surface')
  assert(surface !== null, 'the canvas lies in its surface')

  if (surface.closest<HTMLElement>('.board')?.dataset.sheet === 'full') return true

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
      if (editor === null || !place_reachable(editor, place)) return false

      before?.()

      if (!canvas_covered(editor)) return place_go(editor, place)

      waiting_set(place)
      chat_close()
      return true
    },
    [editor, chat_close, before],
  )
}

// The wash on the place just gone to. It fades by itself and takes no press. Along a line it
// lies over the card and darkens only what is light, as a highlighter does; under a whole
// thing it lies on the canvas's own ground, behind the squares and every shape.
export function PlaceWash() {
  const editor = useEditor()
  const shown = useValue(
    'place wash',
    () => {
      const now = wash.get()

      if (now === null) return null

      const pad = now.line ? -band_inset_px : patch_pad_px
      const from = editor.pageToViewport({ x: now.box.minX, y: now.box.minY })
      const to = editor.pageToViewport({ x: now.box.maxX, y: now.box.maxY })
      const w = Math.max(0, to.x - from.x + 2 * pad)
      const h = to.y - from.y + (now.line ? 0 : 2 * pad)
      return { n: now.n, line: now.line, x: from.x - pad, y: from.y - (now.line ? 0 : pad), w, h }
    },
    [editor],
  )

  if (shown === null) return null

  const laid = (
    <div
      key={shown.n}
      className="place-wash"
      data-kind={shown.line ? 'line' : 'whole'}
      style={{
        transform: `translate(${shown.x}px, ${shown.y}px)`,
        width: shown.w,
        height: shown.h,
      }}
      onAnimationEnd={() => wash.get()?.n === shown.n && wash.set(null)}
    />
  )

  if (shown.line) return laid

  const ground = editor.getContainer().querySelector('.tl-background__wrapper')
  assert(ground !== null, 'the canvas has a ground behind its shapes')
  return createPortal(laid, ground)
}
