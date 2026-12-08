import { segment_points_count } from '../shared/ink_points'
import { Box, FileHelpers, type Editor, type TLDrawShape, type TLShapeId } from 'tldraw'
import { region_png } from './crop_render'
import { crop_bytes_max, crop_dimensions_valid, png_header } from '../shared/chat_crop'
import type { Selection } from '../shared/chat_selection'
import { png_pixels_only } from '../shared/png'
import { bytes_base64 } from './picture_attach'

const page_shapes_max = 4096
const crop_shapes_max = 128
const points_max = 32000
const costly = () => Error('Too much detail to capture. Choose a smaller area.')
let rendering = false

// tldraw's export walks the shapes of every page, not only the page in front, though it draws
// only those asked for. Walking costs far less than drawing, so a board of many pages, each
// within bounds, may hold several pages' worth.
const board_shapes_max = 4 * page_shapes_max

function too_costly(editor: Editor) {
  const board = editor.getPages().reduce((n, page) => n + editor.getPageShapeIds(page).size, 0)
  return editor.getCurrentPageShapeIds().size > page_shapes_max || board > board_shapes_max
}

// Export only leaves. Passing a parent to tldraw expands it to all descendants; passing no
// ids can mean the whole page. Neither is a safe substitute for an explicit region.
function region_ids(editor: Editor, box: Box) {
  const candidates = editor.getCurrentPageShapeIds()

  if (too_costly(editor)) throw costly()

  const ids: TLShapeId[] = []
  let points = 0
  let budget = 1024 * 1024

  for (const id of candidates) {
    const shape = editor.getShape(id)

    if (!shape || shape.type === 'group' || editor.isShapeHidden(shape)) continue

    if (shape.type === 'draw' || shape.type === 'highlight') {
      for (const segment of (shape as TLDrawShape).props.segments) {
        points += 1 + segment_points_count(segment)

        if (points > points_max) throw costly()
      }
    }

    // Geometry can measure text, lines and strokes. Bound those inputs before asking for bounds.
    budget = props_budget(shape.props, budget)
    const bounds = editor.getShapeMaskedPageBounds(id)

    if (!bounds || !Box.Collides(box, bounds)) continue

    if (
      editor.getSortedChildIdsForParent(id).length ||
      !['geo', 'draw', 'text', 'arrow', 'note', 'line', 'highlight', 'image'].includes(shape.type)
    ) {
      throw Error('This area contains an unsupported shape. Choose another area.')
    }

    if (ids.length === crop_shapes_max) throw costly()

    ids.push(id)
  }

  if (!ids.length) throw Error('No visible shapes in this area. Drag around the drawing.')

  return ids
}

// Conservative UTF-8 and traversal budget, checked without serializing any shape. Native
// props are JSON. Limit the traversal stack too, before adding another level or sibling.
function props_budget(props: object, budget: number) {
  const stack: unknown[] = [props]

  while (stack.length) {
    const value = stack.pop()

    if (typeof value === 'string') budget -= value.length * 4
    else if (value && typeof value === 'object') {
      for (const key in value) {
        budget -= 8 + key.length * 4

        if (budget < 0 || stack.length >= points_max) throw costly()

        stack.push((value as Record<string, unknown>)[key])
      }
    }

    if (budget < 0) throw costly()
  }

  return budget
}

async function render(editor: Editor, ids: TLShapeId[], bounds: Box, scale: number, crop: boolean) {
  if (rendering) throw Error('Another image is being prepared. Try again.')

  rendering = true

  try {
    const records = ids.map((id) => editor.getShape(id))
    const blob = crop
      ? await region_png(editor, ids, bounds, scale)
      : (await editor.toImage(ids, { bounds, scale, padding: 0, background: true, pixelRatio: 1 }))
          .blob

    if (blob.size > (crop ? crop_bytes_max : 24000)) throw costly()

    const url = await FileHelpers.blobToDataUrl(blob)

    if (
      ids.some(
        (id, i) => !records[i] || records[i] !== editor.getShape(id) || editor.isShapeHidden(id),
      )
    ) {
      throw Error('The drawing changed. Choose the area again.')
    }

    return url
  } finally {
    rendering = false
  }
}

// Only the size and the pixels leave the page, whatever else the browser's encoder wrote.
function pixels_base64(base64: string): string {
  const pixels = png_pixels_only(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)))

  if (pixels === null) throw Error('Could not render this area. Choose it again.')

  return bytes_base64(pixels)
}

export async function capture_crop(editor: Editor, session: string, screen: Box) {
  if (!crop_dimensions_valid(screen.w, screen.h)) throw costly()

  const viewport = editor.getViewportScreenBounds()

  if (
    screen.minX < viewport.minX ||
    screen.minY < viewport.minY ||
    screen.maxX > viewport.maxX ||
    screen.maxY > viewport.maxY
  ) {
    throw Error('The canvas moved. Choose the area again.')
  }

  const origin = editor.screenToPage(screen.point)
  const zoom = editor.getZoomLevel()
  const bounds = new Box(origin.x, origin.y, screen.w / zoom, screen.h / zoom)
  const url = await render(editor, region_ids(editor, bounds), bounds, zoom, true)
  const png = pixels_base64(url.slice(url.indexOf(',') + 1))
  const size = png_header(png)

  if (size?.width_px !== screen.w || size.height_px !== screen.h) {
    throw Error('The crop size changed. Choose the area again.')
  }

  return { session, png, width: screen.w, height: screen.h }
}

export async function selection_preview(editor: Editor, selection: Selection) {
  const ids = selection.ids as TLShapeId[]

  // A group's record alone has no visible ink; never expand the user's record scope for a preview.
  if (
    too_costly(editor) ||
    ids.some(
      (id) =>
        editor.isShapeHidden(id) ||
        editor.getSortedChildIdsForParent(id).length ||
        ['image', 'video', 'embed', 'bookmark'].includes(editor.getShape(id)?.type ?? ''),
    )
  )
    return

  const boxes = ids.map((id) => editor.getShapePageBounds(id)).filter((b): b is Box => !!b)

  if (!boxes.length) return

  const bounds = Box.Common(boxes).expandBy(4)
  return render(editor, ids, bounds, Math.min(1, 100 / Math.max(bounds.w, bounds.h)), false)
}
