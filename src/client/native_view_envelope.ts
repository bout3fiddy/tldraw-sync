// The switch encloses every marked shape, even the hidden ones. One stroke changes one
// shape's bounds. Appending another should not throw away the settled sheets' geometry.
import { computed, type Atom, type Box, type Editor, type TLShape } from 'tldraw'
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

// The envelope needs the bounds of every marked shape, and a text shape's bounds are found by
// laying its words out in the document. A board opens showing one view of many, so that is
// mostly work for shapes nobody sees yet. Do it after the board is on screen and in slices
// short enough that a pen stroke is never kept waiting: `ready` turns true once every shape on
// the page has been measured, and the switch is placed then.
const slice_ms = 6

export type Slices = {
  now_ms(): number
  later(run: () => void): () => void
}

// After the canvas has painted, then between tasks. iPad Safari has no idle callback.
export const browser_slices: Slices = {
  now_ms: () => performance.now(),
  later(run) {
    let timer: ReturnType<typeof setTimeout> | undefined
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(run, 0)
    })
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(timer)
    }
  },
}

// Starts the count and returns how to stop it. `ready` is set once, when the page is measured.
export function bounds_measure(
  editor: Pick<Editor, 'getCurrentPageShapeIds' | 'getShapePageBounds'>,
  ready: Atom<boolean>,
  slices = browser_slices,
): () => void {
  const ids = [...editor.getCurrentPageShapeIds()]
  let next = 0
  let cancel = () => {}
  const slice = () => {
    const end_ms = slices.now_ms() + slice_ms

    // Always one shape, so a slow clock or a costly shape cannot stall the count.
    do {
      const id = ids[next++]

      if (id !== undefined) editor.getShapePageBounds(id)
    } while (next < ids.length && slices.now_ms() < end_ms)

    if (next < ids.length) cancel = slices.later(slice)
    else ready.set(true)
  }
  cancel = slices.later(slice)
  return () => cancel()
}
