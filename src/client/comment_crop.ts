// Renders a temporary cropped PNG of the commented area with the person's fading green
// ephemeral strokes and numbered markers overlaid, attached once on Send so the agent sees
// arrows, circles, and locations inside flat images without leaving permanent ink on the board.

import { Box, getSvgAsImage, type Editor, type TLShapeId } from 'tldraw'
import {
  crop_bytes_max,
  crop_dimensions_valid,
  crop_draft_valid,
  crop_edge_max,
  crop_pixels_max,
  png_header,
  type CropDraft,
} from '../shared/chat_crop'
import { picture_shrink } from '../shared/picture_fit'
import { png_pixels_only } from '../shared/png'
import type { ShapeComment } from '../shared/shape_comments'
import { dot_gap_px, grid_tile } from './dot_grid'
import { bytes_base64 } from './picture_attach'
import { stroke_bounds, type EphemeralStroke, type Rect } from './stroke_pick'

export type CommentStrokes = {
  readonly index: number
  readonly comment: ShapeComment
  readonly strokes: readonly EphemeralStroke[]
}

const export_types: ReadonlySet<string> = new Set([
  'geo',
  'draw',
  'text',
  'arrow',
  'note',
  'line',
  'highlight',
  'image',
])

const crop_shapes_max = 128
const page_shapes_max = 4096
const giant_shape_edge = 900
const crop_min_w = 260
const crop_min_h = 180
const attempts_max = 5

function rect_union(a: Rect | null, b: Rect): Rect {
  if (a === null) return b

  return {
    minX: Math.min(a.minX, b.minX),
    minY: Math.min(a.minY, b.minY),
    maxX: Math.max(a.maxX, b.maxX),
    maxY: Math.max(a.maxY, b.maxY),
  }
}

// Pure bounds helper: keeps normal target shapes whole, avoids zooming out to giant backdrops
// (e.g. full-screen screenshots), pads around ephemeral strokes, and enforces a readable floor.
export function comment_crop_bounds(
  strokes: readonly EphemeralStroke[],
  shape_boxes: readonly Rect[],
): Box | null {
  let stroke_rect: Rect | null = null

  for (const stroke of strokes) {
    const rect = stroke_bounds(stroke.points)

    if (rect !== null) stroke_rect = rect_union(stroke_rect, rect)
  }

  if (stroke_rect === null) return null

  let area: Rect = stroke_rect

  for (const box of shape_boxes) {
    const w = box.maxX - box.minX
    const h = box.maxY - box.minY

    if (w <= giant_shape_edge && h <= giant_shape_edge) area = rect_union(area, box)
  }

  const raw_w = area.maxX - area.minX
  const raw_h = area.maxY - area.minY
  const pad = Math.round(Math.max(96, Math.min(200, Math.max(raw_w, raw_h) * 0.25)))
  const cx = (area.minX + area.maxX) / 2
  const cy = (area.minY + area.maxY) / 2
  const w = Math.max(raw_w + pad * 2, crop_min_w)
  const h = Math.max(raw_h + pad * 2, crop_min_h)
  return new Box(Math.floor(cx - w / 2), Math.floor(cy - h / 2), Math.ceil(w), Math.ceil(h))
}

function stroke_svg_path(stroke: EphemeralStroke): string {
  const steps = stroke.points.map(
    (point, i) => `${i === 0 ? 'M' : 'L'}${point.x.toFixed(1)} ${point.y.toFixed(1)}`,
  )

  if (steps.length === 1) steps.push(steps[0]!.replace('M', 'L'))

  return steps.join('')
}

// Pure SVG fragment for ephemeral green strokes and small numbered badges matching `Comments on
// shapes:` indices. Only trusted numeric coordinates enter the markup.
export function ghost_ink_svg(items: readonly CommentStrokes[], scale: number): string {
  const safe = Math.max(scale, 0.1)
  const stroke_w = (3.2 / safe).toFixed(2)
  const halo_w = (6.4 / safe).toFixed(2)
  const radius = 11 / safe
  const font_px = (12.5 / safe).toFixed(2)
  const parts: string[] = []

  for (const item of items) {
    if (item.strokes.length === 0) continue

    for (const stroke of item.strokes) {
      if (stroke.points.length === 0) continue

      const d = stroke_svg_path(stroke)
      parts.push(
        `<path d="${d}" fill="none" stroke="#ffffff" stroke-width="${halo_w}" ` +
          `stroke-linecap="round" stroke-linejoin="round" opacity="0.72"/>`,
        `<path d="${d}" fill="none" stroke="#2f5d46" stroke-width="${stroke_w}" ` +
          `stroke-linecap="round" stroke-linejoin="round" opacity="0.88"/>`,
      )
    }

    const anchor = item.strokes[0]!.points[0]

    if (anchor === undefined) continue

    const label = String(item.index + 1)
    const x = anchor.x.toFixed(1)
    const y = anchor.y.toFixed(1)
    parts.push(
      `<circle cx="${x}" cy="${y}" r="${radius.toFixed(2)}" fill="#2f5d46" ` +
        `stroke="#ffffff" stroke-width="${(2 / safe).toFixed(2)}"/>`,
      `<text x="${x}" y="${y}" fill="#ffffff" font-family="system-ui, sans-serif" ` +
        `font-size="${font_px}" font-weight="600" text-anchor="middle" ` +
        `dominant-baseline="central">${label}</text>`,
    )
  }

  return parts.length === 0 ? '' : `<g class="comment-ghost-ink">${parts.join('')}</g>`
}

function visible_export_ids(editor: Editor, bounds: Box): TLShapeId[] {
  const candidates = editor.getCurrentPageShapeIds()

  if (candidates.size > page_shapes_max) return []

  const ids: TLShapeId[] = []

  for (const id of candidates) {
    const shape = editor.getShape(id)

    if (shape === undefined || editor.isShapeHidden(shape)) continue

    if (!export_types.has(shape.type) || editor.getSortedChildIdsForParent(id).length > 0) continue

    const box = editor.getShapeMaskedPageBounds(id)

    if (box === undefined || !Box.Collides(bounds, box)) continue

    ids.push(id)

    if (ids.length === crop_shapes_max) break
  }

  return ids
}

function initial_scale(bounds: Box): number {
  const by_edge = Math.min(crop_edge_max / bounds.w, crop_edge_max / bounds.h)
  const by_pixels = Math.sqrt(crop_pixels_max / (bounds.w * bounds.h))
  return Math.min(1.5, by_edge, by_pixels)
}

async function render_at_scale(
  editor: Editor,
  ids: TLShapeId[],
  bounds: Box,
  items: readonly CommentStrokes[],
  scale: number,
): Promise<{ pixels: Uint8Array; width: number; height: number } | null> {
  const width = Math.max(1, Math.min(crop_edge_max, Math.floor(bounds.w * scale)))
  const height = Math.max(1, Math.min(crop_edge_max, Math.floor(bounds.h * scale)))

  if (!crop_dimensions_valid(width, height)) return null

  const result = await editor.getSvgElement(ids, { bounds, scale, padding: 0, background: false })

  if (result === undefined) return null

  const { svg } = result
  const { size, minor, major } = grid_tile(dot_gap_px(scale) / scale)
  const line = `fill="none" stroke="#26231e" stroke-width="${1 / scale}"`
  const faded = Math.min(1, scale)
  const attrs = `x="${bounds.x}" y="${bounds.y}" width="${bounds.w}" height="${bounds.h}"`
  const grid = editor.getInstanceState().isGridMode
    ? `<defs><pattern id="crop-grid" width="${size}" height="${size}" ` +
      `patternUnits="userSpaceOnUse"><path d="${minor}" ${line} opacity="0.1"/>` +
      `<path d="${major}" ${line} opacity="0.17"/></pattern></defs><rect ${attrs} ` +
      `fill="url(#crop-grid)" opacity="${faded}"/>`
    : ''
  svg.insertAdjacentHTML('afterbegin', `<rect ${attrs} fill="#fff"/>${grid}`)
  svg.insertAdjacentHTML('beforeend', ghost_ink_svg(items, scale))
  svg.setAttribute('width', String(width))
  svg.setAttribute('height', String(height))
  const source = new XMLSerializer().serializeToString(svg)
  const blob = await getSvgAsImage(source, { type: 'png', width, height, pixelRatio: 1 })

  if (blob === null) return null

  const pixels = png_pixels_only(new Uint8Array(await blob.arrayBuffer()))
  return pixels === null ? null : { pixels, width, height }
}

// Best-effort temporary ghost-ink crop for Send. Returns undefined on any error or when no
// comments carry ephemeral strokes, so sending comments is never blocked by crop rendering.
export async function comment_ghost_crop(
  editor: Editor,
  session: string,
  items: readonly CommentStrokes[],
): Promise<CropDraft | undefined> {
  const all_strokes = items.flatMap((item) => item.strokes)

  if (all_strokes.length === 0) return undefined

  const shape_boxes: Rect[] = []

  for (const item of items) {
    for (const id of item.comment.ids) {
      const box = editor.getShapePageBounds(id as TLShapeId)

      if (box !== undefined) {
        shape_boxes.push({ minX: box.minX, minY: box.minY, maxX: box.maxX, maxY: box.maxY })
      }
    }
  }

  const bounds = comment_crop_bounds(all_strokes, shape_boxes)

  if (bounds === null) return undefined

  const ids = visible_export_ids(editor, bounds)

  if (ids.length === 0) return undefined

  try {
    let scale = initial_scale(bounds)

    for (let attempt = 0; attempt < attempts_max; attempt++) {
      const rendered = await render_at_scale(editor, ids, bounds, items, scale)

      if (rendered === null) return undefined

      if (rendered.pixels.byteLength > crop_bytes_max) {
        scale = picture_shrink(scale, rendered.pixels.byteLength, crop_bytes_max)
        continue
      }

      const png = bytes_base64(rendered.pixels)
      const header = png_header(png)

      if (header?.width_px !== rendered.width || header.height_px !== rendered.height) {
        return undefined
      }

      const draft: CropDraft = { session, png, width: rendered.width, height: rendered.height }
      return crop_draft_valid(draft, session) ? draft : undefined
    }
  } catch {
    return undefined
  }

  return undefined
}
