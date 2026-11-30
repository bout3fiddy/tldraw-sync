// The pinned SDK rebuilds two scene-wide lists on each change to a draw record. Bound their
// dependencies to blocks of siblings or page geometry. Neither membership, hit testing, export
// nor any shared record is patched.
import { computed, type Editor, type TLShapeId } from 'tldraw'
import type { NativeViewChoice } from './native_view_choice'
import { shape_batches } from './shape_batches'
import { sheet_paint_order } from './sheet_paint_order'

// Identical to the SDK's viewport test, including non-cullable shapes. The SDK still applies
// its selection and editing exemptions. If a stroke stays on screen, no merged set is rebuilt.
function viewport_batch(editor: Editor, ids: readonly TLShapeId[]) {
  return computed(
    'viewport batch',
    () => {
      const viewport = editor.getViewportPageBounds()
      const outside: TLShapeId[] = []

      for (const id of ids) {
        const shape = editor.getShape(id)

        if (!shape || !editor.getShapeUtil(shape).canCull(shape)) continue

        const bounds = editor.getShapePageBounds(id)

        if (!bounds || !viewport.includes(bounds)) outside.push(id)
      }

      return outside
    },
    {
      isEqual: (a: TLShapeId[], b: TLShapeId[]) =>
        a.length === b.length && a.every((id, i) => id === b[i]),
    },
  )
}

export function view_render_install(editor: Editor, views: NativeViewChoice) {
  const render = editor.getRenderingShapes
  const not_visible = editor.getNotVisibleShapes
  const painting = sheet_paint_order(editor)
  const blocks = shape_batches(
    () => [...editor.getCurrentPageShapeIds()],
    (ids) => {
      return viewport_batch(editor, ids)
    },
  )
  const outside = computed('sheet viewport', () => {
    const result = new Set<TLShapeId>()

    for (const { value } of blocks.get()) {
      for (const id of value.get()) result.add(id)
    }

    return result
  })
  editor.getRenderingShapes = () => (views.effect(editor) ? painting.get() : render.call(editor))
  editor.getNotVisibleShapes = () =>
    views.effect(editor) ? outside.get() : not_visible.call(editor)
  return () => {
    editor.getRenderingShapes = render
    editor.getNotVisibleShapes = not_visible
  }
}
