// The outlines of shapes a phrase names, read from the canvas as it stands: for the evergreen
// drawn over the strokes of the phrase being said, and for the small picture of a phrase's
// strokes beside its words. Nothing is written to a shape: these are drawn over or beside it.

import { Box, Mat, Vec, type Editor, type TLShape, type TLShapeId, type VecLike } from 'tldraw'
import { assert } from '../shared/assert'

export type Outline = {
  readonly id: string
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
    return [{ id, points, closed: geometry.isClosed, width: stroke_width(shape), box }]
  })
}

export function outlines_box(outlines: readonly Outline[]): Box | null {
  return outlines.length === 0 ? null : Box.Common(outlines.map((outline) => outline.box))
}

// How far a point is from a stroke's edge, or `far` when it is no nearer than that. A board
// holds many strokes and few are near a number, so one out of reach is never walked.
function outline_distance({ points, closed, width, box }: Outline, at: VecLike, far: number) {
  const reach = far + width / 2

  if (at.x < box.minX - reach || at.x > box.maxX + reach) return far

  if (at.y < box.minY - reach || at.y > box.maxY + reach) return far

  let nearest = reach

  for (let index = 0; index < points.length; index += 1) {
    const from = points[index]!
    const next = points[index + 1] ?? (closed ? points[0]! : from)
    const line = Vec.Equals(from, next)
      ? Vec.Dist(from, at)
      : Vec.DistanceToLineSegment(from, next, at)
    nearest = Math.min(nearest, line)
  }

  return Math.max(0, nearest - width / 2)
}

const sides = [-3, -2, -1, 4, 0, 3, 2, 1].map((eighth) => (eighth * Math.PI) / 4)

// Where a number that needs `room` round its middle rests beside the start of `first`: on the
// first side, from above on the left round, where no stroke comes into that room, or else on
// the side where the strokes leave it most.
export function number_spot(first: Outline, strokes: readonly Outline[], room: number): VecLike {
  const start = first.points[0]
  assert(start !== undefined && room > 0, 'a number takes room beside the start of a stroke')
  const out = room + first.width / 2
  const spots = sides.map((angle) => {
    const at = { x: start.x + out * Math.cos(angle), y: start.y + out * Math.sin(angle) }
    return { at, left: Math.min(...strokes.map((stroke) => outline_distance(stroke, at, room))) }
  })
  const clear = spots.find(({ left }) => left >= room * 0.8)
  const best = clear ?? spots.reduce((most, next) => (next.left > most.left ? next : most))
  assert(best.left >= 0, 'a number has a side to rest on')
  return best.at
}

// An outline as an SVG path through its points, each placed by `place`.
export function outline_path(outline: Outline, place: (point: Vec) => { x: number; y: number }) {
  const steps = outline.points.map((point, index) => {
    const { x, y } = place(point)
    return `${index === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`
  })

  // One point is a dot: a stroke of no length, shown by its round ends.
  if (steps.length === 1) steps.push(steps[0]!.replace('M', 'L'))

  return steps.join('') + (outline.closed ? 'Z' : '')
}
