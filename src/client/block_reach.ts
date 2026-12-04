// A block's card lies outside the text the canvas measures, so a picture bounded by the shapes
// alone would cut it. This is the page's bounds grown to hold every block's card, or
// undefined when the page has no block and the canvas's own bounds stand. A block seen through
// a window is bounded by its window: the canvas's own bounds of it already are.

import { Box, type Editor, type TLShape } from 'tldraw'
import { block_overhang, block_read } from '../shared/board_block'

const size_px: Readonly<Record<string, number>> = { s: 18, m: 24, l: 36, xl: 44 }

// The card of a block on the page, or undefined for a shape that is no block.
export function block_card_box(editor: Editor, shape: TLShape): Box | undefined {
  if (!editor.isShapeOfType(shape, 'text')) return undefined

  const block = block_read(shape.meta)
  const bounds = editor.getShapePageBounds(shape)

  if (block === null || bounds === undefined) return undefined

  const { scale, size, richText } = shape.props
  const last = block.first + Math.max(1, richText.content.length) - 1
  const over = block_overhang(last, bounds.w / scale, size_px[size] ?? 18, scale)
  return new Box(
    bounds.x - over.left,
    bounds.y - over.top,
    bounds.w + over.left + over.right,
    bounds.h + over.top + over.bottom,
  )
}

export function blocks_reach(editor: Editor): Box | undefined {
  const page = editor.getCurrentPageBounds()
  let reach: Box | undefined

  for (const shape of editor.getCurrentPageShapes()) {
    const card = block_card_box(editor, shape)

    if (card !== undefined) reach = (reach ?? page?.clone() ?? card.clone()).union(card)
  }

  return reach
}
