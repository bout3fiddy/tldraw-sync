// A block's card lies outside the text the canvas measures, so a picture bounded by the shapes
// alone would cut it. This is the page's bounds grown to hold every block's card, or
// undefined when the page has no block and the canvas's own bounds stand.

import { Box, type Editor } from 'tldraw'
import { block_overhang, block_read } from '../shared/board_block'

const size_px: Readonly<Record<string, number>> = { s: 18, m: 24, l: 36, xl: 44 }

export function blocks_reach(editor: Editor): Box | undefined {
  const page = editor.getCurrentPageBounds()
  let reach: Box | undefined

  for (const shape of editor.getCurrentPageShapes()) {
    if (!editor.isShapeOfType(shape, 'text')) continue

    const block = block_read(shape.meta)
    const bounds = editor.getShapePageBounds(shape)

    if (block === null || bounds === undefined) continue

    const { scale, size, richText } = shape.props
    const last = block.first + Math.max(1, richText.content.length) - 1
    const over = block_overhang(last, bounds.w / scale, size_px[size] ?? 18, scale)
    const card = new Box(
      bounds.x - over.left,
      bounds.y - over.top,
      bounds.w + over.left + over.right,
      bounds.h + over.top + over.bottom,
    )
    reach = (reach ?? page?.clone() ?? card.clone()).union(card)
  }

  return reach
}
