import { expect, test } from 'bun:test'
import type { Ask, AskState } from '../shared/board_asks'
import type { BoardProject } from '../shared/board_project'
import type { BoardSession } from '../shared/board_session'
import {
  ask_after,
  asks_now,
  asks_squares,
  boards_asks,
  day_words,
  project_rows,
  took_words,
} from './home_asks'

const board_a = '0000000000000001'
const board_b = '0000000000000002'
const board_c = '0000000000000003'
const list: BoardSession[] = [board_a, board_b, board_c].map((id, at) => ({
  id,
  name: `Board ${at + 1}`,
  named_by: null,
  created_at_ms: 0,
}))
const day_ms = 24 * 60 * 60_000
const now_ms = 100 * day_ms
let made = 0

function ask(board: string, state: AskState, at_ms: number): Ask {
  made += 1
  const open = state === 'working' || state === 'attention'
  return {
    board,
    id: `00000000-0000-7000-8000-${made.toString(16).padStart(12, '0')}`,
    title: `Ask ${made}`,
    state,
    who: 'Fern',
    page: null,
    page_name: null,
    at_ms,
    ended_ms: open ? null : at_ms + 1,
    seq: null,
    chat: null,
  }
}

test('now holds the asks at work, and those to check with the ones needing attention first', () => {
  const asks = [
    ask(board_a, 'check', 50),
    ask(board_a, 'working', 40),
    ask(board_b, 'attention', 30),
    ask(board_b, 'done', 20),
  ]
  const now = asks_now(asks)
  expect(now.working.map((one) => one.at_ms)).toEqual([40])
  expect(now.check.map((one) => one.state)).toEqual(['attention', 'check'])
})

test('a line of squares fills as a bar, keeping every ask that waits and the newest done', () => {
  const done = Array.from({ length: 30 }, (_, at) => ask(board_a, 'done', at))
  const waiting = [ask(board_a, 'working', 1), ask(board_a, 'check', 0)]
  const squares = asks_squares([...done, ...waiting], 10)
  expect(squares.map((one) => one.state)).toEqual([...Array(8).fill('done'), 'check', 'working'])
  expect(squares.slice(0, 8).map((one) => one.at_ms)).toEqual([22, 23, 24, 25, 26, 27, 28, 29])
})

test('a row for each project at the top holds the boards within it; the rest are apart', () => {
  const top: BoardProject = { id: 'a'.repeat(16), name: 'Top', created_at_ms: 0, boards: [board_a] }
  const inner = { ...top, id: 'b'.repeat(16), name: 'Inner', parent: top.id, boards: [board_b] }
  const asks = [ask(board_b, 'working', 3), ask(board_c, 'done', 2)]
  const rows = project_rows(asks, list, [top, inner], [])
  expect(rows.map((row) => [row.project?.name ?? null, row.boards.map((one) => one.id)])).toEqual([
    ['Top', [board_a, board_b]],
    [null, [board_c]],
  ])
  expect(rows.map((row) => row.asks.length)).toEqual([1, 1])
})

test('a project’s boards come busiest first, and the quiet apart', () => {
  const asks = [
    ask(board_b, 'working', now_ms - 10),
    ask(board_b, 'check', now_ms - 20),
    ask(board_a, 'done', now_ms - 30),
    ask(board_c, 'done', now_ms - 8 * day_ms),
  ]
  const { busy, quiet } = boards_asks(list, asks, now_ms)
  expect(busy.map((row) => [row.board.id, row.working.length, row.check.length, row.done.length]))
    .toEqual([
      [board_b, 1, 1, 0],
      [board_a, 0, 0, 1],
    ])
  expect(quiet.map((one) => one.id)).toEqual([board_c])
})

test('the ask after one is the next the person sent on its board', () => {
  const first = ask(board_a, 'done', 10)
  const asks = [ask(board_a, 'working', 30), ask(board_b, 'working', 15), ask(board_a, 'check', 20)]
  expect(ask_after(first, asks)?.at_ms).toBe(20)
  expect(ask_after(asks[0]!, asks)).toBeNull()
})

test('times are said in few words', () => {
  const noon = new Date(2026, 11, 10, 12).getTime()
  expect(day_words(noon - 60_000, noon)).toBe('today')
  expect(day_words(noon - day_ms, noon)).toBe('yesterday')
  expect(day_words(noon - 3 * day_ms, noon)).toBe('Monday')
  expect(day_words(noon - 20 * day_ms, noon)).toBe('20 Nov')
  expect(took_words(0, 30_000)).toBe('in under a minute')
  expect(took_words(0, 14 * 60_000)).toBe('in 14 min')
  expect(took_words(0, 3 * 60 * 60_000)).toBe('in 3 h')
})
