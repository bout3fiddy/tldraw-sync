import type { Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { view_shape_key } from '../shared/native_views'
import type { NativeViewChoice } from './native_view_choice'

// Intercept only the pen tool's creation command. History and incoming records go straight
// to the store: restoring a stroke must never scope it to the screen that restores it.
export function native_ink_scope_install(
  editor: Editor,
  choice: Pick<NativeViewChoice, 'effect'>,
): () => void {
  const create = editor.createShape
  editor.createShape = (shape) => {
    if (shape.type !== 'draw' || !editor.isIn('draw.drawing')) return create.call(editor, shape)

    const view = choice.effect(editor)

    if (view === null) return create.call(editor, shape)

    // Every validated declaration fits as a mark, including one value for every control.
    const visible_when = view.controls.map(({ id }) => {
      const value = view.state[id]
      assert(value !== undefined, 'each control has a value at pen down')
      return { control: id, values: [value] }
    })
    return create.call(editor, {
      ...shape,
      meta: { ...shape.meta, [view_shape_key]: { visible_when } },
    })
  }
  return () => {
    editor.createShape = create
  }
}
