// Where running scripts show shapes on this screen (`board.pose`). The drawing is never told: a
// pose is painted with CSS the canvas does not write over. The canvas writes a shape element's
// `transform` and `opacity`. A pose moves and turns that element with `translate` and `rotate`,
// which the browser applies outside the transform, and fades it with a `filter`. It stretches
// what is inside the element with `scale`, from the corner the shape turns about, so the stretch
// is along the shape's own sides however the drawing turns it. No component is drawn again as a
// shape moves.
//
// A shape's children are painted beside it and not inside it, so what a pose does to a group it
// does here to everything in it. A group stretched unevenly cannot slant a shape turned inside
// it: that one shape is painted with the nearest turn and stretch, and what a person touches is
// what is painted. What the canvas knows of a shape is still where the drawing has it: what a
// person sees and touches is asked of this module.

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

// How this screen paints a shape: the page moved and turned by `moved`, outside the drawing's
// transform, and the shape stretched by x and y along its own sides, inside it. `at` is from the
// shape's own space to the page, as painted: the very pose, unless a group slants it.
type Paint = {
  readonly moved: Mat
  readonly rotation: number
  readonly x: number
  readonly y: number
  readonly at: Mat
}

function paint_of(editor: Editor, poses: Poses, shape: TLShape): Paint {
  const drawn = editor.getShapePageTransform(shape)
  const asked = Mat.Compose(Mat.Inverse(drawn), placed(editor, poses, shape))
  const x_side = Math.hypot(asked.a, asked.b)
  const flat_x = x_side === 0
  const rotation = flat_x ? Math.atan2(-asked.c, asked.d) : Math.atan2(asked.b, asked.a)
  const y_side = flat_x ? Math.hypot(asked.c, asked.d) : determinant(asked) / x_side
  const turned = Mat.Compose(Mat.Translate(asked.e, asked.f), Mat.Rotate(rotation))
  const moved = Mat.Compose(drawn, turned, Mat.Inverse(drawn))
  const at = Mat.Compose(drawn, turned, Mat.Scale(x_side, y_side))
  assert(Number.isFinite(rotation), 'a painted turn is a number')
  assert(Math.abs(determinant(moved) - 1) < 1e-6, 'a move and turn of the page keeps its size')
  return { moved, rotation, x: x_side, y: y_side, at }
}

// How the page has to move for a shape to be where this screen shows it.
const moved_by = (editor: Editor, poses: Poses, shape: TLShape) =>
  Mat.Compose(paint_of(editor, poses, shape).at, Mat.Inverse(editor.getShapePageTransform(shape)))

// From a shape's own space to the page, as this screen paints it.
const painted_at = (editor: Editor, poses: Poses, shape: TLShape) =>
  paint_of(editor, poses, shape).at

// A shape shown at no size has nothing to touch, and no inside to be in.
const flat = (m: MatModel) => Math.abs(determinant(m)) < 1e-12
const unit = (value: number) => Math.abs(value - 1) < 1e-9

const same = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((id) => b.has(id))

// What the canvas paints for a shape: its elements, moved and turned, and what is in them,
// stretched. Each inner one is stretched about the point its own transform turns about, `from`
// the shape's corner, and moved by as far as the stretch carries that point.
type Inner = { readonly element: HTMLElement | SVGElement; readonly from: VecLike }
type Elements = { readonly outer: HTMLElement[]; readonly inner: Inner[] }

const styled = (element: Element) =>
  element instanceof HTMLElement || element instanceof SVGElement

function inner_of(element: Element): Inner {
  assert(styled(element), 'what is stretched has a style')
  const [x = 0, y = 0] = getComputedStyle(element).transformOrigin.split(' ').map(parseFloat)
  const placed = element instanceof HTMLElement
  const from = { x: x + (placed ? element.offsetLeft : 0), y: y + (placed ? element.offsetTop : 0) }
  return { element: element as HTMLElement | SVGElement, from }
}

function painting({ outer, inner }: Elements, paint: Paint, opacity: number): void {
  const { moved, rotation, x, y } = paint
  const stretched = !unit(x) || !unit(y)

  for (const { style } of outer) {
    style.translate = `${moved.e}px ${moved.f}px`
    style.rotate = `${rotation}rad`
    style.filter = opacity === 1 ? '' : `opacity(${opacity})`
  }

  for (const { element, from } of inner) {
    element.style.scale = stretched ? `${x} ${y}` : ''
    element.style.translate = stretched ? `${(x - 1) * from.x}px ${(y - 1) * from.y}px` : ''
  }
}

function unpainted({ outer, inner }: Elements): void {
  for (const { style } of outer) style.translate = style.rotate = style.filter = ''

  for (const { element } of inner) element.style.translate = element.style.scale = ''
}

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

      const by = moved_by(editor, this.shown.get(), shape)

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
    const painted = new Map<string, Elements>()
    assert(layer !== null, 'the canvas has a layer of shapes')
    const found = (id: string): Elements => {
      const at = `:scope > [data-shape-id="${CSS.escape(id)}"]`
      const outer = [...layer.querySelectorAll<HTMLElement>(at)]
      const inner = outer.flatMap((element) => [...element.children].filter(styled).map(inner_of))
      return { outer, inner }
    }
    const paint = () => {
      const poses = this.shown.get()

      for (const [id, elements] of painted) {
        if (moved.get().has(id)) continue

        unpainted(elements)
        painted.delete(id)
      }

      for (const id of moved.get()) {
        const shape = editor.getShape(id as TLShapeId)

        if (shape === undefined) continue

        const elements = painted.get(id) ?? found(id)
        painted.set(id, elements)
        painting(elements, paint_of(editor, poses, shape), faded(editor, poses, shape))
      }
    }

    // A shape hidden and shown again, or come to this tab, is a new element with no pose, and a
    // shape drawn again may have new elements inside it.
    const remade = new MutationObserver((changes) => {
      const shapes = changes.some(({ target }) => target === layer || target.parentNode === layer)

      if (!shapes) return

      painted.clear()
      paint()
    })
    const unwatch = react('script shapes moved', () => {
      const posed = [...this.shown.get().keys()] as TLShapeId[]
      const ids = editor.getShapeAndDescendantIds(posed.filter((id) => editor.getShape(id)))

      if (same(ids, moved.get())) return

      moved.set(ids)
      remade.disconnect()

      if (ids.size > 0) remade.observe(layer, { childList: true, subtree: true })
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
