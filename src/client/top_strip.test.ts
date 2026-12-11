// When the pen's top left strip is open, and what folds it.

import { expect, test } from 'bun:test'
import { strip_folds, strip_folds_here, strip_open } from './top_strip'

const roadmap = 'b000000000000001'
const hiring = 'b000000000000002'

test('only the pen folds its row; the stage keeps it as it was', () => {
  expect(strip_folds_here('draw')).toBe(true)
  expect(strip_folds_here('stage')).toBe(false)
})

test('a board opens folded, and the strip is open only on the board it was opened on', () => {
  expect(strip_open(null, roadmap)).toBe(false)
  expect(strip_open(roadmap, roadmap)).toBe(true)
  expect(strip_open(roadmap, hiring)).toBe(false)
  expect(strip_open(roadmap, null)).toBe(false)
})

test('a press on the canvas and Escape fold it; a press elsewhere or on it does not', () => {
  expect(strip_folds('canvas', false)).toBe(true)
  expect(strip_folds('escape', false)).toBe(true)
  expect(strip_folds('strip', false)).toBe(false)
  expect(strip_folds('elsewhere', false)).toBe(false)
})

test('while the views or the pages it opened are open, nothing folds it', () => {
  expect(strip_folds('canvas', true)).toBe(false)
  expect(strip_folds('escape', true)).toBe(false)
})
