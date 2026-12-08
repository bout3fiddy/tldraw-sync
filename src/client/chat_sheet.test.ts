import { expect, test } from 'bun:test'
import { camera_y_kept } from './canvas_middle'
import { sheet_after, sheet_half_top, sheet_raised_by } from './chat_sheet'
import { pull_fast_px_per_ms } from './pull'

const height = 700
const half = height * sheet_half_top

test('let go still, a sheet goes to the nearer rest', () => {
  expect(sheet_after(0, height, 0)).toBe('full')
  expect(sheet_after(half / 2 - 1, height, 0)).toBe('full')
  expect(sheet_after(half / 2 + 1, height, 0)).toBe('half')
  expect(sheet_after(half, height, 0)).toBe('half')
  expect(sheet_after(half + 40, height, 0)).toBe('half')
})

test('flung, a sheet goes the way it was flung', () => {
  expect(sheet_after(half - 20, height, -pull_fast_px_per_ms)).toBe('full')
  expect(sheet_after(20, height, pull_fast_px_per_ms)).toBe('half')
})

test('pulled far or fast enough below halfway, the chat is put away', () => {
  expect(sheet_after(half + 96, height, 0)).toBe('away')
  expect(sheet_after(half + 20, height, pull_fast_px_per_ms)).toBe('away')
  expect(sheet_after(half + 8, height, pull_fast_px_per_ms)).toBe('half')
  expect(sheet_after(half - 20, height, pull_fast_px_per_ms)).toBe('half')
})

test('a finger drawn up more than sideways raises the sheet, told by its first move', () => {
  expect(sheet_raised_by(0, 0)).toBe(null)
  expect(sheet_raised_by(0, -1)).toBe(true)
  expect(sheet_raised_by(3, -8)).toBe(true)
  expect(sheet_raised_by(-3, -8)).toBe(true)
  expect(sheet_raised_by(0, 6)).toBe(false)
  expect(sheet_raised_by(8, -3)).toBe(false)
  expect(sheet_raised_by(-5, -5)).toBe(false)
  expect(sheet_raised_by(4, 0)).toBe(false)
})

test('a canvas that loses height at its foot keeps its middle', () => {
  // Page y 350 is the middle of a 700 px canvas at camera y 0, zoom 1.
  const y = camera_y_kept(0, 700, 378, 1)
  expect((350 + y) * 1).toBe(378 / 2)
  // At zoom 2 the camera moves half as far on the page.
  const z = 2
  const y2 = camera_y_kept(-100, 700, 378, z)
  const middle = (700 / 2) / z - -100
  expect((middle + y2) * z).toBeCloseTo(378 / 2)
  expect(camera_y_kept(5, 400, 400, 1)).toBe(5)
})
