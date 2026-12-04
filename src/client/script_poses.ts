// Where running scripts show shapes on this screen (`board.pose`). The drawing is never told: a
// pose is two CSS properties, `translate` and `rotate`, on what the canvas paints for a shape.
// The canvas writes neither of them, and the browser applies them outside the transform that it
// does write, so the two never undo each other and no component is drawn again as a shape moves.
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

// From a shape's own space to the page, with every pose on it and on what it is in.
function placed(editor: Editor, poses: Poses, shape: TLShape): Mat {
  let at = Mat.Identity()

  for (let next: TLShape | undefined = shape; next !== undefined; ) {
    const { x = next.x, y = next.y, rotation = next.rotation } = poses.get(next.id) ?? next
    at = Mat.Compose(Mat.Identity().translate(x, y).rotate(rotation), at)
    next = isShapeId(next.parentId) ? editor.getShape(next.parentId) : undefined
  }

  return at
}

// How the page has to turn and move for a shape to be where it is shown.
const moved_by = (editor: Editor, poses: Poses, shape: TLShape) =>
  Mat.Compose(placed(editor, poses, shape), Mat.Inverse(editor.getShapePageTransform(shape)))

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
    return Box.FromPoints(placed(editor, this.shown.get(), shape).applyToPoints(corners))
  }

  // A point of the page in the terms of a shape's own x and y: those of the group it is in, where
  // this screen shows that group.
  within(editor: Editor, id: string, point: VecLike): { x: number; y: number } {
    const parent = editor.getShapeParent(id as TLShapeId)
    const at = parent === undefined ? Mat.Identity() : placed(editor, this.shown.get(), parent)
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

      const back = Mat.Inverse(moved_by(editor, this.shown.get(), shape))
      const under = Mat.applyToPoint(back, point)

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

        for (const element of elements) element.style.translate = element.style.rotate = ''

        painted.delete(id)
      }

      for (const id of moved.get()) {
        const shape = editor.getShape(id as TLShapeId)

        if (shape === undefined) continue

        const by = moved_by(editor, poses, shape)
        const elements = painted.get(id) ?? found(id)
        painted.set(id, elements)

        for (const element of elements) {
          element.style.translate = `${by.e}px ${by.f}px`
          element.style.rotate = `${by.rotation()}rad`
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
