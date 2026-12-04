// A shape is drawn only once its bounds are known, and a text shape's bounds are found by laying
// its words out in the document. A board opens showing one view of many, so for the others that
// is work for shapes nobody sees yet, and left until a view is chosen it would all fall on that
// press. Do it after the board is on screen, in slices short enough that a pen stroke is never
// kept waiting. The editor keeps what is measured.
import type { Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { after_paint } from './after_paint'

const slice_ms = 6

export type Slices = {
  now_ms(): number
  later(run: () => void): () => void
}

const browser_slices: Slices = { now_ms: () => performance.now(), later: after_paint }

// Starts on every shape now on the page, and returns how to stop.
export function views_measure(
  editor: Pick<Editor, 'getCurrentPageShapeIds' | 'getShapePageBounds'>,
  slices = browser_slices,
): () => void {
  const ids = [...editor.getCurrentPageShapeIds()]
  let next = 0
  let cancel = () => {}
  const slice = () => {
    assert(next <= ids.length, 'a page is measured once')
    const end_ms = slices.now_ms() + slice_ms

    // Always one shape, so a slow clock or a costly shape cannot stall the count.
    do {
      const id = ids[next++]

      if (id !== undefined) editor.getShapePageBounds(id)
    } while (next < ids.length && slices.now_ms() < end_ms)

    if (next < ids.length) cancel = slices.later(slice)
  }
  cancel = slices.later(slice)
  return () => cancel()
}
