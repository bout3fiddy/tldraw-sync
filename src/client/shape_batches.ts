import { computed, type TLShapeId } from 'tldraw'

// A storage granularity, not a limit on drawing. A growing stroke invalidates at most one
// block of geometry. Appending it can only replace the last block; a reorder may replace more.
const batch_size = 32

export function shape_batches<T>(
  members: () => readonly TLShapeId[],
  prepare: (ids: readonly TLShapeId[]) => T,
) {
  type Batch = { ids: readonly TLShapeId[]; value: T }
  let previous: Batch[] = []
  return computed('shape batches', () => {
    const ids = members()
    const batches: Batch[] = []

    for (let i = 0; i < ids.length; i += batch_size) {
      const last = previous[batches.length]
      const length = Math.min(batch_size, ids.length - i)

      if (last?.ids.length === length && last.ids.every((id, j) => id === ids[i + j])) {
        batches.push(last)
      } else {
        const block = ids.slice(i, i + length)
        batches.push({ ids: block, value: prepare(block) })
      }
    }

    previous = batches
    return batches
  })
}
