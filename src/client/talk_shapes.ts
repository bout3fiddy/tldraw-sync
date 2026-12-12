// The outlines of shapes a phrase names, read from the canvas as it stands: for the evergreen
// drawn over the strokes of the phrase being said, and for the small picture of a phrase's
// strokes beside its words. Nothing is written to a shape: these are drawn over or beside it.

import { Box, Mat, type Editor, type TLShape, type TLShapeId, type Vec, type VecLike } from 'tldraw'
import { assert } from '../shared/assert'

export type Outline = {
  readonly points: readonly Vec[]
  readonly closed: boolean

  // How wide the stroke is on the page, as the canvas draws it, and what its points span.
  readonly width: number
  readonly box: Box
}

// The pen's widths. The canvas draws a stroke about half as wide again.
const pen_widths: Record<string, number> = { s: 2, m: 3.5, l: 5, xl: 10 }

function stroke_width(shape: TLShape): number {
  const props = shape.props as { size?: unknown; scale?: unknown }
  const size = typeof props.size === 'string' ? (pen_widths[props.size] ?? 2) : 2
  const scale = typeof props.scale === 'number' && props.scale > 0 ? props.scale : 1
  return 1 + 1.5 * size * scale
}

// These shapes' outlines in page space: those of them this screen shows.
export function outlines_of(editor: Editor, ids: readonly string[]): Outline[] {
  return ids.flatMap((id) => {
    const shape = editor.getShape(id as TLShapeId)

    if (shape === undefined || editor.isShapeHidden(shape)) return []

    const geometry = editor.getShapeGeometry(shape)
    const points = Mat.applyToPoints(editor.getShapePageTransform(shape), geometry.vertices)
    assert(points.length === geometry.vertices.length, 'every point of an outline is placed')

    if (points.length === 0) return []

    const box = Box.FromPoints(points)
    return [{ points, closed: geometry.isClosed, width: stroke_width(shape), box }]
  })
}

// Whether any of these shapes is on the canvas for this screen to show.
export function on_canvas(editor: Editor, ids: readonly string[]): boolean {
  return ids.some((id) => {
    const shape = editor.getShape(id as TLShapeId)
    return shape !== undefined && !editor.isShapeHidden(shape)
  })
}

export function outlines_box(outlines: readonly Outline[]): Box | null {
  return outlines.length === 0 ? null : Box.Common(outlines.map((outline) => outline.box))
}

// A polyline as an SVG path through its points, each placed by `place`.
export function polyline_path(
  points: readonly VecLike[],
  place: (point: VecLike) => { x: number; y: number } = (point) => point,
): string {
  const steps = points.map((point, index) => {
    const { x, y } = place(point)
    return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`
  })

  // One point is a dot: a stroke of no length, shown by its round ends.
  if (steps.length === 1) steps.push(steps[0]!.replace('M', 'L'))

  return steps.join('')
}

// An outline as an SVG path through its points, each placed by `place`.
export function outline_path(outline: Outline, place: (point: Vec) => { x: number; y: number }) {
  return polyline_path(outline.points, (point) => place(point as Vec)) + (outline.closed ? 'Z' : '')
}
