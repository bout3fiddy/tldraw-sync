import { expect, test } from 'bun:test'
import { glide_path, type View } from './view_glide'

const steps = (from: View, to: View) => {
  const path = glide_path(from, to)
  return Array.from({ length: 101 }, (_, n) => path.at(n / 100))
}
const widest = (views: View[]) => Math.max(...views.map((view) => view.w))

test('a glide starts where the view is and ends exactly where it goes', () => {
  const from = { x: 100, y: 50, w: 1200 }
  const to = { x: 9000, y: 7000, w: 900 }
  const path = glide_path(from, to)
  expect(path.at(0)).toEqual(from)
  expect(path.at(1)).toEqual(to)
  expect(path.at(-1)).toEqual(from)
  expect(path.at(2)).toEqual(to)
})

test('it pulls back to travel, further the further it goes, and only so far as it needs', () => {
  const from = { x: 0, y: 0, w: 1000 }
  const next = steps(from, { x: 1500, y: 0, w: 1000 })
  const far = steps(from, { x: 12000, y: 4000, w: 1000 })
  const close = steps(from, { x: 100, y: 0, w: 1000 })
  expect(widest(next)).toBeGreaterThan(1300)
  expect(widest(far)).toBeGreaterThan(2 * widest(next))
  expect(widest(close)).toBeLessThan(1050)

  // It travels on, never back, from one end to the other.
  for (let n = 1; n < far.length; n++) expect(far[n]!.x).toBeGreaterThanOrEqual(far[n - 1]!.x)

  // And it moves gently at either end.
  expect(far[1]!.x - far[0]!.x).toBeLessThan(far[51]!.x - far[50]!.x)
  expect(far[100]!.x - far[99]!.x).toBeLessThan(far[51]!.x - far[50]!.x)
})

test('zooming in place keeps the middle still and the width moving one way', () => {
  const zoom = steps({ x: 40, y: 60, w: 4000 }, { x: 40, y: 60, w: 500 })

  for (let n = 1; n < zoom.length; n++) {
    expect(zoom[n]).toMatchObject({ x: 40, y: 60 })
    expect(zoom[n]!.w).toBeLessThanOrEqual(zoom[n - 1]!.w)
  }

  expect(glide_path({ x: 1, y: 1, w: 10 }, { x: 1, y: 1, w: 10 }).at(0.5)).toEqual({
    x: 1,
    y: 1,
    w: 10,
  })
})

test('a glide takes longer the further it goes, within a short while', () => {
  const from = { x: 0, y: 0, w: 1000 }
  const ms = (to: View) => glide_path(from, to).ms
  const still = ms(from)
  const next = ms({ x: 1500, y: 0, w: 1000 })
  const far = ms({ x: 80_000, y: 60_000, w: 300 })
  expect(still).toBeGreaterThan(200)
  expect(next).toBeGreaterThan(still)
  expect(far).toBeGreaterThan(next)
  expect(far).toBeLessThan(1000)
})

test('a view with no width is no view', () => {
  expect(() => glide_path({ x: 0, y: 0, w: 0 }, { x: 1, y: 1, w: 1 })).toThrow()
  expect(() => glide_path({ x: 0, y: 0, w: 1 }, { x: Number.NaN, y: 1, w: 1 })).toThrow()
})
