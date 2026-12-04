import { expect, test } from 'bun:test'
import type { TLShapeId } from 'tldraw'
import { views_measure, type Slices } from './views_measure'

function fixture(count: number, cost_ms: number) {
  const ids = Array.from({ length: count }, (_, i) => `shape:${i}` as TLShapeId)
  const measured: TLShapeId[] = []
  const queued: (() => void)[] = []
  let now = 0
  let cancelled = 0
  const editor = {
    getCurrentPageShapeIds: () => new Set(ids),
    getShapePageBounds: (id: TLShapeId) => {
      measured.push(id)
      now += cost_ms
      return undefined
    },
  }
  const slices: Slices = {
    now_ms: () => now,
    later: (run) => {
      queued.push(run)
      return () => {
        cancelled += 1
      }
    },
  }
  const stop = views_measure(editor, slices)
  return { ids, measured, queued, stop, cancelled: () => cancelled }
}

test('a page is measured once, in slices, and never before the first paint', () => {
  const { ids, measured, queued } = fixture(10, 2)
  expect(measured).toHaveLength(0)
  let slices = 0

  while (queued.length > 0) {
    const before = measured.length
    queued.shift()!()
    slices += 1
    expect(measured.length - before).toBeLessThanOrEqual(3)
  }

  expect(slices).toBe(4)
  expect(measured).toEqual(ids)
})

test('a shape that costs more than a slice still moves the count on', () => {
  const { ids, measured, queued } = fixture(3, 50)

  while (queued.length > 0) queued.shift()!()

  expect(measured).toEqual(ids)
})

test('an empty page ends after its first slice, and a stopped count is cancelled', () => {
  const empty = fixture(0, 1)
  empty.queued.shift()!()
  expect(empty.queued).toHaveLength(0)

  const stopped = fixture(10, 2)
  stopped.queued.shift()!()
  stopped.stop()
  expect(stopped.cancelled()).toBe(1)
})
