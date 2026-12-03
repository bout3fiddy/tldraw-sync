import { assert } from '../shared/assert'

// The canvas is squared paper: a faint line every square and a firmer one every fifth.
// Double or halve the page-aligned spacing with zoom so the grid never becomes dense.
export const grid_major_every = 5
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

// One tile of the squared paper, `grid_major_every` squares a side: the path of its faint
// lines and the path of its firm ones, which lie on the tile's top and left edges.
export function grid_tile(gap: number): { size: number; minor: string; major: string } {
  assert(gap > 0 && Number.isFinite(gap), 'a square has a size')
  const size = gap * grid_major_every
  let minor = ''

  for (let line = 1; line < grid_major_every; line += 1) {
    const at = line * gap
    minor += `M${at} 0V${size}M0 ${at}H${size}`
  }

  assert(minor !== '', 'a tile has faint lines between its firm ones')
  return { size, minor, major: `M0 0V${size}M0 0H${size}` }
}
