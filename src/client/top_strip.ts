// The pen's top left: one round stone, Menu, that opens sideways into a strip of the list of
// boards, Home, the board's name after its project's, and the drawing's views and pages. The
// strip is open on one board at a time, so going anywhere folds it, and a board always opens
// folded. The stage keeps its row as it was: the Mac's own screen has no Home to go to.

import type { Role } from '../shared/constants'

// Only the pen folds its row.
export function strip_folds_here(role: Role): boolean {
  return role === 'draw'
}

// Whether the strip is open on the board on screen. It is open on the board it was opened on,
// and folded on any other, so a new board, or the same one come back to, opens folded.
export function strip_open(open_on: string | null, active: string | null): boolean {
  return active !== null && open_on === active
}

// Where a press landed, as the strip sees it.
export type StripPress = 'canvas' | 'strip' | 'elsewhere'

// What folds the open strip: a press on the canvas, or Escape. Neither does while something the
// strip opened, the views of a drawing or its pages, is still open: that closes first.
export function strip_folds(happened: StripPress | 'escape', opened: boolean): boolean {
  if (opened) return false

  return happened === 'canvas' || happened === 'escape'
}
