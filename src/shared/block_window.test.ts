// The window a long block is seen through. Goal: its rows are within bounds, it never shows
// past either end of the text, the lines painted always cover the lines in view, and a flick
// comes to rest.

import { expect, test } from 'bun:test'
import {
  block_rows_default,
  block_rows_max,
  block_rows_min,
  glide_half_ms,
  glide_step,
  rows_valid,
  window_clamp,
  window_first,
  window_rows,
  window_slice,
  window_top_max_px,
} from './block_window'

const shown = { rows: 24, lines_count: 60, line_px: 20 }

test('a window shows a whole count of lines within its bounds', () => {
  for (const rows of [block_rows_min, block_rows_default, block_rows_max]) {
    expect(rows_valid(rows)).toBe(true)
  }

  for (const rows of [block_rows_min - 1, block_rows_max + 1, 0, -4, 12.5, '24', null, NaN]) {
    expect(rows_valid(rows)).toBe(false)
  }
})

test('lines that fit their window, or have none, are shown whole', () => {
  expect(window_rows(24, 60)).toBe(24)
  expect(window_rows(24, 25)).toBe(24)
  expect(window_rows(24, 24)).toBeNull()
  expect(window_rows(24, 3)).toBeNull()
  expect(window_rows(null, 900)).toBeNull()
})

test('a window stops at the first line and at the last', () => {
  expect(window_top_max_px(shown)).toBe(36 * 20)
  expect(window_clamp(-50, shown)).toBe(0)
  expect(window_clamp(0, shown)).toBe(0)
  expect(window_clamp(333, shown)).toBe(333)
  expect(window_clamp(720, shown)).toBe(720)
  expect(window_clamp(721, shown)).toBe(720)
  expect(window_clamp(Infinity, shown)).toBe(720)
  expect(window_clamp(-Infinity, shown)).toBe(0)
})

test('the first line in view is the one most of the top row shows', () => {
  expect(window_first(0, shown)).toBe(0)
  expect(window_first(9, shown)).toBe(0)
  expect(window_first(11, shown)).toBe(1)
  expect(window_first(200, shown)).toBe(10)
  expect(window_first(720, shown)).toBe(36)
  expect(window_first(99_999, shown)).toBe(36)
  expect(window_first(-5, shown)).toBe(0)
})

test('the lines painted cover the lines in view wherever the window is, and are bounded', () => {
  const long = { rows: 24, lines_count: 1000, line_px: 20 }
  const starts = new Set<number>()

  for (let top_px = -40; top_px <= window_top_max_px(long) + 40; top_px += 7) {
    const { from, to } = window_slice(top_px, long, 12)
    const top = window_clamp(top_px, long)
    expect(from).toBeLessThanOrEqual(Math.floor(top / 20))
    expect(to).toBeGreaterThanOrEqual(Math.min(1000, Math.ceil(top / 20) + 24))
    expect(from).toBeGreaterThanOrEqual(0)
    expect(to).toBeLessThanOrEqual(1000)
    expect(to - from).toBeLessThanOrEqual(24 + 12 * 3 + 1)
    starts.add(from)
  }

  // The painted lines change every dozen lines of travel, not on every step of it.
  expect(starts.size).toBeLessThanOrEqual(Math.ceil(1000 / 12))
  expect(window_slice(0, shown, 12)).toEqual({ from: 0, to: 60 })
  expect(window_slice(0, long, 12)).toEqual({ from: 0, to: 61 })
  expect(window_slice(99_999, long, 12)).toEqual({ from: 960, to: 1000 })
})

test('a flick slows by half in its half-life, comes to rest, and stops at an end', () => {
  const moving = glide_step({ top_px: 100, speed_px_ms: 1 }, glide_half_ms, shown)
  expect(moving.speed_px_ms).toBeCloseTo(0.5)
  expect(moving.top_px).toBeCloseTo(100 + 0.5 * glide_half_ms)

  // Stepped a frame at a time it rests within the text, in a bounded count of frames.
  for (const speed_px_ms of [3, -3, 0.5, 900, -900]) {
    let glide = { top_px: 300, speed_px_ms }
    let frames = 0

    while (glide.speed_px_ms !== 0 && frames < 600) {
      glide = glide_step(glide, 16, shown)
      frames += 1
      expect(glide.top_px).toBeGreaterThanOrEqual(0)
      expect(glide.top_px).toBeLessThanOrEqual(window_top_max_px(shown))
    }

    expect(glide.speed_px_ms).toBe(0)
    expect(frames).toBeLessThan(600)
  }

  expect(glide_step({ top_px: 700, speed_px_ms: 5 }, 16, shown)).toEqual({
    top_px: 720,
    speed_px_ms: 0,
  })
  expect(glide_step({ top_px: 10, speed_px_ms: -5 }, 16, shown)).toEqual({
    top_px: 0,
    speed_px_ms: 0,
  })
  expect(glide_step({ top_px: 300, speed_px_ms: 0.001 }, 16, shown).speed_px_ms).toBe(0)
})
