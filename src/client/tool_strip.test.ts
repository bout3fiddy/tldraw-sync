// The strip's one rule, and when the chat gives up the canvas to a keyboard. The browser
// journeys press the real buttons; these name every case of the rules underneath.

import { expect, test } from 'bun:test'
import { chat_cramped, chat_split_height_min_px } from './chat_pane'
import { comment_lasso_tool } from './comment_lasso'
import { pointer_tool, tool_after_press } from './tool_strip'

test('pen, eraser, and comment lasso are one choice; pressing the one held puts it down', () => {
  type Held = 'draw' | 'eraser' | typeof comment_lasso_tool
  const cases: [current: string, pressed: Held, next: string][] = [
    ['draw', 'draw', pointer_tool],
    ['draw', 'eraser', 'eraser'],
    ['draw', comment_lasso_tool, comment_lasso_tool],
    ['eraser', 'eraser', pointer_tool],
    ['eraser', 'draw', 'draw'],
    ['eraser', comment_lasso_tool, comment_lasso_tool],
    [comment_lasso_tool, comment_lasso_tool, pointer_tool],
    [comment_lasso_tool, 'draw', 'draw'],
    [comment_lasso_tool, 'eraser', 'eraser'],
    [pointer_tool, 'draw', 'draw'],
    [pointer_tool, 'eraser', 'eraser'],
    [pointer_tool, comment_lasso_tool, comment_lasso_tool],
  ]

  for (const [current, pressed, next] of cases) {
    expect(tool_after_press(current, pressed)).toBe(next)
  }

  // A tool the strip never offers, such as a hand left by a gesture, is let go of too.
  expect(tool_after_press('hand', 'draw')).toBe('draw')
})

test('the chat lies beside the canvas until a keyboard leaves it too short', () => {
  expect(chat_cramped(820)).toBe(false)
  expect(chat_cramped(575)).toBe(false)
  expect(chat_cramped(chat_split_height_min_px)).toBe(false)
  expect(chat_cramped(chat_split_height_min_px - 1)).toBe(true)
  expect(chat_cramped(0)).toBe(true)
  expect(() => chat_cramped(Number.NaN)).toThrow()
})
