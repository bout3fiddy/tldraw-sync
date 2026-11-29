import { assert } from '../shared/assert'

// Double or halve the page-aligned dot spacing with zoom so the grid never becomes dense.
export const dot_radius_px = 1.15
const dot_spacing_units = 24
const dot_gap_px_min = 24
const dot_gap_px_max = 48
const dot_steps_max = 64

export function dot_gap_px(zoom: number): number {
  assert(zoom > 0 && Number.isFinite(zoom), 'a zoom is positive')
  let gap = dot_spacing_units * zoom

  for (let step = 0; step < dot_steps_max && gap < dot_gap_px_min; step += 1) gap *= 2

  for (let step = 0; step < dot_steps_max && gap >= dot_gap_px_max; step += 1) gap /= 2

  return gap
}
