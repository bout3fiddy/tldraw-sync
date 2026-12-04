// A long block is seen through a window: so many of its lines at a time, the rest above and
// below. The shape still holds every line. How many lines the window shows is in the block's
// meta (`rows`); which of them it shows is each screen's own, as its camera is, and is never
// stored. This is the arithmetic of that window, in lines and in the text's own pixels.

import { assert } from './assert'

// A window shows from this few lines to this many, and a long range shown without a choice
// gets the default.
export const block_rows_min = 4
export const block_rows_max = 60
export const block_rows_default = 24

// Whether `rows` is a count of lines a window may show.
export function rows_valid(rows: unknown): rows is number {
  assert(block_rows_min >= 1, 'a window shows a line')
  assert(block_rows_min <= block_rows_default && block_rows_default <= block_rows_max, 'in order')
  const count = Number.isSafeInteger(rows) ? Number(rows) : 0
  return count >= block_rows_min && count <= block_rows_max
}

// How many lines a block of `lines_count` shows through its window, or null when it shows
// them all: no window was asked for, or every line fits in it.
export function window_rows(rows: number | null, lines_count: number): number | null {
  assert(rows === null || rows_valid(rows), 'a window is read within its bounds')
  assert(Number.isSafeInteger(lines_count) && lines_count >= 0, 'lines are counted')
  return rows !== null && rows < lines_count ? rows : null
}

export type Window = {
  readonly rows: number
  readonly lines_count: number
  readonly line_px: number
}

// How far down the window can go: until the last line is its last row.
export function window_top_max_px(shown: Window): number {
  assert(shown.rows >= 1 && shown.rows <= shown.lines_count, 'a window is within its lines')
  assert(shown.line_px > 0, 'a line has a height')
  return (shown.lines_count - shown.rows) * shown.line_px
}

// A scroll position kept within the text: never above the first line nor below the last.
export function window_clamp(top_px: number, shown: Window): number {
  const top_max_px = window_top_max_px(shown)
  assert(top_max_px >= 0, 'a window can rest at the top')
  assert(!Number.isNaN(top_px), 'a position is a number')
  return Math.min(top_max_px, Math.max(0, top_px))
}

// The first line in view, counted from 0: the one that most of the top row shows.
export function window_first(top_px: number, shown: Window): number {
  const first = Math.round(window_clamp(top_px, shown) / shown.line_px)
  assert(first >= 0 && first + shown.rows <= shown.lines_count, 'the rows in view are lines')
  assert(Number.isSafeInteger(first), 'a line is counted whole')
  return first
}

// The lines to paint for a window at `top_px`: those in view and `spare` more each way, so a
// scroll reveals lines already there. The start is held to a multiple of `spare`, so the
// painted lines change only every so often and not on each frame.
export function window_slice(top_px: number, shown: Window, spare: number) {
  assert(Number.isSafeInteger(spare) && spare >= 1, 'some lines are kept spare')
  const first = Math.floor(window_clamp(top_px, shown) / shown.line_px)
  const from = Math.max(0, Math.floor((first - spare) / spare) * spare)
  const to = Math.min(shown.lines_count, from + shown.rows + spare * 3 + 1)
  assert(from <= first && to >= Math.min(shown.lines_count, first + shown.rows + 1), 'covers')
  return { from, to }
}

export type Glide = { readonly top_px: number; readonly speed_px_ms: number }

// A flick carries on after the finger lifts and slows by half in this long.
export const glide_half_ms = 220
export const glide_speed_px_ms_min = 0.02
export const glide_speed_px_ms_max = 6

// One step of a glide: where the window is `elapsed_ms` later and how fast it still moves.
// Its speed is 0 when it has come to rest, by slowing or by reaching an end.
export function glide_step(glide: Glide, elapsed_ms: number, shown: Window): Glide {
  assert(elapsed_ms >= 0, 'time goes forward')
  assert(Number.isFinite(glide.top_px) && Number.isFinite(glide.speed_px_ms), 'a glide is finite')
  const speed_px_ms =
    Math.max(-glide_speed_px_ms_max, Math.min(glide_speed_px_ms_max, glide.speed_px_ms)) *
    0.5 ** (elapsed_ms / glide_half_ms)
  const wanted_px = glide.top_px + speed_px_ms * elapsed_ms
  const top_px = window_clamp(wanted_px, shown)

  const resting = Math.abs(speed_px_ms) < glide_speed_px_ms_min || top_px !== wanted_px
  return { top_px, speed_px_ms: resting ? 0 : speed_px_ms }
}
