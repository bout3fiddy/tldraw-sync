// Where running scripts show shapes on this screen (`board.pose`). The drawing is never told: a
// pose is CSS `translate`, `rotate` and `scale` on what the canvas paints for a shape, and a
// `filter` that fades it. The canvas writes none of them: it writes the shape's `transform` and
// its own `opacity`, and the browser applies these outside that transform and over that opacity,
// so they never undo each other and no component is drawn again as a shape moves.
//
// Those three stretch along the page's sides, outside the turn the drawing gives a shape. So a
// stretch along a shape's own sides is painted as it is asked, unless it is uneven and the
// drawing itself turns the shape: then the nearest turn and stretch is painted, and what a
// person touches is what is painted.
//
// A shape's children are painted beside it and not inside it, so what a pose does to a group it
// does here to everything in it. What the canvas knows of a shape is still where the drawing
// has it: what a person sees and touches is asked of this module.

import {
  Box,
  Mat,
  atom,
  isShapeId,
  react,
  type Atom,
  type Editor,
  type MatModel,
  type TLShape,
  type TLShapeId,
  type VecLike,
} from 'tldraw'
import { assert } from '../shared/assert'
import type { Pose } from '../shared/board_script'

export type Poses = ReadonlyMap<string, Pose>

// The shapes shown elsewhere than the drawing has them, for the canvas to keep painting: it
// leaves out a shape whose own place is off the screen.
const moved_atoms = new WeakMap<Editor, Atom<ReadonlySet<string>>>()

function moved_of(editor: Editor): Atom<ReadonlySet<string>> {
  const held = moved_atoms.get(editor)

  if (held !== undefined) return held

  const made = atom<ReadonlySet<string>>('script shapes moved', new Set())
  moved_atoms.set(editor, made)
  return made
}

export const pose_holds = (editor: Editor, id: string) => moved_of(editor).get().has(id)

// The shape and each shape it is in, outward. Bounded by how deep the drawing nests them.
function lineage(editor: Editor, shape: TLShape): TLShape[] {
  const found: TLShape[] = []

  for (let next: TLShape | undefined = shape; next !== undefined; ) {
    found.push(next)
    next = isShapeId(next.parentId) ? editor.getShape(next.parentId) : undefined
  }

  assert(found[0] === shape, 'a shape is first in its own lineage')
  return found
}

const sides = (scale: Pose['scale']) =>
  scale === undefined ? { x: 1, y: 1 } : typeof scale === 'number' ? { x: scale, y: scale } : scale

// From a shape's own space to the page, with every pose on it and on what it is in.
function placed(editor: Editor, poses: Poses, shape: TLShape): Mat {
  let at = Mat.Identity()

  for (const next of lineage(editor, shape)) {
    const pose = poses.get(next.id)
    const { x = next.x, y = next.y, rotation = next.rotation } = pose ?? {}
    const stretch = sides(pose?.scale)
    const own = Mat.Identity().translate(x, y).rotate(rotation).scale(stretch.x, stretch.y)
    at = Mat.Compose(own, at)
  }

  return at
}

// How much of what the drawing shows of a shape is shown: each pose's opacity, on the shape and
// on what it is in.
const faded = (editor: Editor, poses: Poses, shape: TLShape) =>
  lineage(editor, shape).reduce((shown, next) => shown * (poses.get(next.id)?.opacity ?? 1), 1)

const determinant = (m: MatModel) => m.a * m.d - m.b * m.c

type Move = { readonly by: Mat; readonly rotation: number; readonly x: number; readonly y: number }

// The move, turn and stretch along the page's sides the browser paints for a move the page is
// asked to make: the very one, or the nearest where it would need a slant.
function paintable(asked: MatModel): Move {
  const x_side = Math.hypot(asked.a, asked.b)
  const flat_x = x_side === 0
  const rotation = flat_x ? Math.atan2(-asked.c, asked.d) : Math.atan2(asked.b, asked.a)
  const y_side = flat_x ? Math.hypot(asked.c, asked.d) : determinant(asked) / x_side
  const by = Mat.Identity().translate(asked.e, asked.f).rotate(rotation).scale(x_side, y_side)
  assert(Number.isFinite(rotation), 'a painted turn is a number')
  return { by, rotation, x: x_side, y: y_side }
}

// How the page has to move, turn and stretch for a shape to be where this screen shows it.
const moved_by = (editor: Editor, poses: Poses, shape: TLShape) =>
  paintable(
    Mat.Compose(placed(editor, poses, shape), Mat.Inverse(editor.getShapePageTransform(shape))),
  )

// From a shape's own space to the page, as this screen paints it.
const painted_at = (editor: Editor, poses: Poses, shape: TLShape) =>
  Mat.Compose(moved_by(editor, poses, shape).by, editor.getShapePageTransform(shape))

// A shape shown at no size has nothing to touch, and no inside to be in.
const flat = (m: MatModel) => Math.abs(determinant(m)) < 1e-12
const unit = (value: number) => Math.abs(value - 1) < 1e-9

const same = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((id) => b.has(id))

export class ShapePoses {
  private readonly shown = atom<Poses>('script poses', new Map())

  set(poses: Poses): void {
    if (poses.size > 0 || this.shown.get().size > 0) this.shown.set(poses)
  }

  // The shapes shown elsewhere than the drawing has them, with all that is in them.
  moved(editor: Editor): ReadonlySet<string> {
    return moved_of(editor).get()
  }

  // The box a shape takes on the page as this screen shows it.
  box(editor: Editor, id: string): Box | undefined {
    const shape = editor.getShape(id as TLShapeId)

    if (shape === undefined || !pose_holds(editor, id)) {
      return editor.getShapePageBounds(id as TLShapeId)
    }

    const corners = editor.getShapeGeometry(shape).boundsVertices
    return Box.FromPoints(painted_at(editor, this.shown.get(), shape).applyToPoints(corners))
  }

  // A point of the page in the terms of a shape's own x and y: those of the group it is in, where
  // this screen shows that group.
  within(editor: Editor, id: string, point: VecLike): { x: number; y: number } {
    const parent = editor.getShapeParent(id as TLShapeId)
    const poses = this.shown.get()
    const shown = parent === undefined ? Mat.Identity() : painted_at(editor, poses, parent)
    const at = parent !== undefined && flat(shown) ? editor.getShapePageTransform(parent) : shown
    const { x, y } = Mat.applyToPoint(Mat.Inverse(at), point)
    return { x, y }
  }

  // The front one of `ids` that this screen shows at a point of the page. A shape in a group
  // that is one of them counts as the group.
  at(editor: Editor, point: VecLike, margin: number, ids: ReadonlySet<string>): string | null {
    const named = new Map<TLShapeId, string>()

    for (const id of ids) {
      if (editor.getShape(id as TLShapeId) === undefined) continue

      for (const inner of editor.getShapeAndDescendantIds([id as TLShapeId])) named.set(inner, id)
    }

    const front_first = named.size === 0 ? [] : [...editor.getCurrentPageShapesSorted()].reverse()

    for (const shape of front_first) {
      const id = named.get(shape.id)

      if (id === undefined || shape.type === 'group' || editor.isShapeHidden(shape)) continue

      const { by } = moved_by(editor, this.shown.get(), shape)

      if (flat(by)) continue

      const under = Mat.applyToPoint(Mat.Inverse(by), point)

      if (editor.isPointInShape(shape, under, { hitInside: true, margin })) return id
    }

    return null
  }

  // Paints the poses, and paints them again on a shape the canvas makes anew, until stopped.
  attach(editor: Editor): () => void {
    const layer = editor.getContainer().querySelector('.tl-shapes')
    const moved = moved_of(editor)
    const painted = new Map<string, HTMLElement[]>()
    assert(layer !== null, 'the canvas has a layer of shapes')
    const found = (id: string) => [
      ...layer.querySelectorAll<HTMLElement>(`:scope > [data-shape-id="${CSS.escape(id)}"]`),
    ]
    const paint = () => {
      const poses = this.shown.get()

      for (const [id, elements] of painted) {
        if (moved.get().has(id)) continue

        for (const { style } of elements) style.translate = style.rotate = style.scale = ''

        for (const { style } of elements) style.filter = ''

        painted.delete(id)
      }

      for (const id of moved.get()) {
        const shape = editor.getShape(id as TLShapeId)

        if (shape === undefined) continue

        const { by, rotation, x, y } = moved_by(editor, poses, shape)
        const opacity = faded(editor, poses, shape)
        const elements = painted.get(id) ?? found(id)
        painted.set(id, elements)

        for (const { style } of elements) {
          style.translate = `${by.e}px ${by.f}px`
          style.rotate = `${rotation}rad`
          style.scale = unit(x) && unit(y) ? '' : `${x} ${y}`
          style.filter = opacity === 1 ? '' : `opacity(${opacity})`
        }
      }
    }

    // A shape hidden and shown again, or come to this tab, is a new element with no pose.
    const remade = new MutationObserver(() => {
      painted.clear()
      paint()
    })
    const unwatch = react('script shapes moved', () => {
      const posed = [...this.shown.get().keys()] as TLShapeId[]
      const ids = editor.getShapeAndDescendantIds(posed.filter((id) => editor.getShape(id)))

      if (same(ids, moved.get())) return

      moved.set(ids)
      remade.disconnect()

      if (ids.size > 0) remade.observe(layer, { childList: true })
    })
    const unpaint = react('script poses', paint)
    return () => {
      this.set(new Map())
      unpaint()
      unwatch()
      remade.disconnect()
    }
  }
}
