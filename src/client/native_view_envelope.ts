// The switch encloses every marked shape, even the hidden ones. Pen points change the bounds of
// the live stroke, not the other shapes: track those two contributions independently.
import { Box, computed, type Editor, type TLDrawShape, type TLShapeId } from 'tldraw'
import type { SceneControl } from '../shared/scene_controls'
import { shape_view_marked, shape_view_read } from './native_views'

export function native_view_envelope(editor: Editor, controls: readonly SceneControl[]) {
  const members = computed('native envelope members', () => {
    const settled: TLShapeId[] = []
    const ink: TLShapeId[] = []

    for (const id of editor.getCurrentPageShapeIds()) {

      // This snapshot only chooses a bucket. Both buckets subscribe to live marks, parent
      // transforms and geometry. Completion needs no transfer or handoff: the next membership
      // change repartitions. Retain at most one ID per current page shape.
      const shape = editor.store.unsafeGetWithoutCapture(id)

      if (shape && editor.isShapeOfType<TLDrawShape>(shape, 'draw') && !shape.props.isComplete) {
        ink.push(id)
      } else {
        settled.push(id)
      }
    }

    const sheet = computed('native settled envelope', () => bounds_of(editor, controls, settled))
    return { sheet, ink }
  })
  return computed('native view envelope', () => {
    const { sheet, ink } = members.get()
    const settled = sheet.get()
    const live = bounds_of(editor, controls, ink)

    // Only expand the fresh accumulator; never mutate a cached box.
    return live && settled ? live.expand(settled) : (live ?? settled)
  })
}

function bounds_of(editor: Editor, controls: readonly SceneControl[], ids: readonly TLShapeId[]) {
  let box: Box | null = null

  for (const id of ids) {
    const shape = editor.getShape(id)

    if (!shape || !shape_view_marked(shape_view_read(shape.meta, controls))) continue

    const bounds = editor.getShapePageBounds(id)

    if (!bounds) continue

    if (box) box.expand(bounds)
    else box = bounds.clone()
  }

  return box
}
