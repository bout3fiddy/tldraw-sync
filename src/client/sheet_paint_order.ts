// Geometry and pressure aren't z-order inputs. Compile the visible tree into the same slots as
// Editor.getRenderingShapes in 4.2.3, then supply fresh records without rewalking that tree.
import { computed, type Editor, type TLPage, type TLRenderingShape, type TLShape } from 'tldraw'
import { assert } from '../shared/assert'
import { shape_batches } from './shape_batches'

type Slot = Omit<TLRenderingShape, 'shape'>
type Id = TLShape['id']
type Level = {
  ids: readonly Id[]
  next: number
  opacity: number
  erasing: boolean
  restore: number | null
}

function paint_inputs(editor: Editor) {
  const children = editor.store.createCache<Id[], TLPage | TLShape>((id) => {
    const blocks = shape_batches(
      () => editor.getSortedChildIdsForParent(id),
      (ids) =>
        computed('shown siblings', () => ids.filter((child) => !editor.isShapeHidden(child))),
    )
    return computed('shown children', () => blocks.get().flatMap(({ value }) => value.get()))
  })
  const styles = editor.store.createComputedCache(
    'stacking style',
    (shape: TLShape) => {
      const util = editor.getShapeUtil(shape)

      // Of the pinned default shape utils, only a frame opens a child background range.
      return { util, opacity: shape.opacity, layer: shape.type === 'frame' }
    },
    {
      areResultsEqual: (a, b) =>
        a.util === b.util && a.opacity === b.opacity && a.layer === b.layer,
    },
  )
  return { children, styles }
}

function slots(editor: Editor, { children, styles }: ReturnType<typeof paint_inputs>) {
  const ids = children.get(editor.getCurrentPageId()) ?? []
  const stack: Level[] = [{ ids, next: 0, opacity: 1, erasing: false, restore: null }]
  const result: Slot[] = []
  const erased = new Set(editor.getErasingShapeIds())
  const span = editor.options.maxShapesPerPage
  let index = 2 * span
  let background = span

  // One visit per visible page record. This app only returns hidden or inherit, so descendants
  // of a hidden parent cannot override it. No recursive calls, even for a deep shared group.
  while (stack.length) {
    const parent = stack[stack.length - 1]!
    const id = parent.ids[parent.next++]

    if (!id) {
      if (parent.restore !== null) background = parent.restore

      stack.pop()
      continue
    }

    const style = styles.get(id)
    assert(style !== undefined, 'a visible sibling has a stacking style')
    const fade = !parent.erasing && erased.has(id)
    const opacity = parent.opacity * style.opacity * (fade ? 0.32 : 1)
    result.push({ id, util: style.util, index: index++, backgroundIndex: background++, opacity })

    // A frame with children reserves a foreground range even when all children are hidden.
    if (!editor.getSortedChildIdsForParent(id).length) continue

    const restore = style.layer ? background : null

    if (style.layer) {
      background = index
      index += span
    }

    stack.push({
      ids: children.get(id) ?? [],
      next: 0,
      opacity,
      erasing: parent.erasing || fade,
      restore,
    })
  }

  // Stable DOM identity order, independent of CSS paint order.
  return result.sort((a, b) => (a.id < b.id ? -1 : 1))
}

export function sheet_paint_order(editor: Editor) {
  const inputs = paint_inputs(editor)
  const layout = computed('sheet stacking slots', () => slots(editor, inputs))
  return computed('sheet rendering shapes', () =>
    layout.get().map((slot) => {
      const shape = editor.getShape(slot.id)
      assert(shape !== undefined, 'a paint slot names a current shape')
      return { ...slot, shape }
    }),
  )
}
