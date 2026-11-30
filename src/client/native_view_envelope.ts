// The switch encloses every marked shape, even the hidden ones. One stroke changes one
// shape's bounds. Appending another should not throw away the settled sheets' geometry.
import { computed, type Box, type Editor, type TLShape } from 'tldraw'
import type { SceneControl } from '../shared/scene_controls'
import { shape_batches } from './shape_batches'
import { shape_view_marked, shape_view_read } from './native_views'

function include(box: Box | null, bounds: Box | null | undefined) {
  if (!bounds) return box

  // Only expand a private accumulator; never mutate geometry owned by a signal or the SDK.
  return box ? box.expand(bounds) : bounds.clone()
}

export function native_view_envelope(editor: Editor, controls: readonly SceneControl[]) {
  const marked = editor.store.createComputedCache<Box | null, TLShape>('marked bounds', (shape) => {
    if (!shape_view_marked(shape_view_read(shape.meta, controls))) return null

    return editor.getShapePageBounds(shape.id) ?? null
  })
  const blocks = shape_batches(
    () => [...editor.getCurrentPageShapeIds()],
    (ids) => {
      return computed('marked bounds batch', () => {
        let box: Box | null = null

        for (const id of ids) box = include(box, marked.get(id))

        return box
      })
    },
  )
  return computed(
    'native view envelope',
    () => {
      let box: Box | null = null

      for (const { value } of blocks.get()) box = include(box, value.get())

      return box
    },
    { isEqual: (a, b) => a === b || (a !== null && b !== null && a.equals(b)) },
  )
}
