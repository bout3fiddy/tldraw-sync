// What Home tracks of each board: the person's requests, named in a few words, each Working,
// Needs attention, To check or Done, as the board keeps them.

import { expect, test } from 'bun:test'
import {
  ask_days_count,
  ask_days_valid,
  ask_kept,
  ask_kept_valid,
  ask_state,
  ask_title,
  asks_by_day,
  asks_max,
  asks_merge,
  asks_valid,
  asks_week_ms,
  board_asks,
  type Ask,
} from './board_asks'
import { initial_member } from './board_member'
import { carried_message, type BoardEvent } from './whiteboard'

const board = 'a'.repeat(16)
const day_ms = 24 * 60 * 60_000
const now_ms = 100 * day_ms
let made = 0

function event(fields: Partial<BoardEvent> = {}): BoardEvent {
  made += 1
  return {
    id: `00000000-0000-7000-8000-${made.toString(16).padStart(12, '0')}`,
    kind: 'sketch_notify',
    sketch_hash: '1'.repeat(16),
    created_at_ms: now_ms - day_ms,
    state: 'queued',
    text: 'Make the header green',
    ...fields,
  } as BoardEvent
}

const ended = (fields: Partial<BoardEvent> = {}) =>
  event({ state: 'updated', message: 'Done.', answered_at_ms: now_ms - 1000, ...fields })

test('an ask is working, needs attention, waits to be checked, or is done', () => {
  const question = { text: 'Which one?', choices: ['A', 'B'] } as BoardEvent['question']
  expect(ask_state(event(), 0)).toBe('working')
  expect(ask_state(event({ state: 'working' }), 0)).toBe('working')
  expect(ask_state(event({ state: 'working', question }), 0)).toBe('attention')
  expect(ask_state(ended(), 0)).toBe('check')
  expect(ask_state(ended({ state: 'failed', message: 'It broke.' }), 0)).toBe('check')

  // Looked at, stopped, handed over or carried on: nothing is left to check.
  expect(ask_state(ended({ checked_at_ms: now_ms }), 0)).toBe('done')
  expect(ask_state(ended({ state: 'failed', stopped: true }), 0)).toBe('done')
  expect(ask_state(ended({ state: 'failed', message: undefined, interrupted: true }), 0)).toBe(
    'done',
  )
  expect(ask_state(ended({ message: carried_message }), 0)).toBe('done')

  // Answered before asks could be ticked: nobody could tick it.
  expect(ask_state(ended(), now_ms)).toBe('done')
  expect(ask_state(event(), now_ms)).toBe('working')
})

test('an ask goes by its title, else the opening of what the person said', () => {
  expect(ask_title({ title: 'Header colour', text: 'Make the header green' })).toBe(
    'Header colour',
  )
  expect(ask_title({ text: 'Make the header green' })).toBe('Make the header green')
  expect(ask_title({ text: 'Typed', heard: 'Said aloud' })).toBe('Said aloud')
  expect(ask_title({ text: 'One two three four five six seven eight nine ten' })).toBe(
    'One two three four five six seven eight…',
  )
  expect(ask_title({ text: 'Line one,\nline\ttwo' })).toBe('Line one, line two')
  expect(ask_title({ text: `${'a'.repeat(80)} more` })).toHaveLength(60)
  // A take is named by what was heard of it, else the words typed under it: never its line,
  // even after the name of the agent it is for.
  const take = 'Talked while sketching: take 0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55'
  expect(ask_title({ text: take })).toBe('A drawing')
  expect(ask_title({ text: `@Hazel ${take}` })).toBe('A drawing')
  expect(ask_title({ text: `@Hazel ${take}\n\nMake it green` })).toBe('Make it green')
  expect(ask_title({ text: `@Hazel ${take}`, heard: 'This box goes here' })).toBe(
    'This box goes here',
  )
  expect(ask_title({ text: 'Talked while sketching: take 1234' })).toBe(
    'Talked while sketching: take 1234',
  )
  expect(ask_title({})).toBe('A drawing')
})

test('a board sends its open asks and those to check, and the rest of its week', () => {
  const joined = [initial_member]
  const claim = { id: 'm-0000000000000001-1', label: 'Fern' }
  const old = now_ms - asks_week_ms - 1
  const working = event({ created_at_ms: now_ms - 10 })
  const to_check_old = ended({ claim, created_at_ms: old - 10, answered_at_ms: old })
  const done_week = ended({ checked_at_ms: now_ms, created_at_ms: now_ms - 20 })
  const done_old = ended({ checked_at_ms: now_ms, created_at_ms: old - 10, answered_at_ms: old })
  const between = event({ asked: { by: initial_member, to: initial_member } } as never)
  const asks = board_asks(
    board,
    [done_old, to_check_old, done_week, between, working],
    [],
    [...joined, { id: claim.id, label: claim.label }],
    now_ms,
    0,
  )
  expect(asks.map((ask) => ask.id)).toEqual([working.id, done_week.id, to_check_old.id])
  expect(asks.map((ask) => ask.state)).toEqual(['working', 'done', 'check'])
  expect(asks[0]).toMatchObject({ ended_ms: null, seq: null, chat: null })
  expect(asks_valid(asks)).toBe(true)
})

test('an answered ask carries its answer’s place and chat, for a tick to mark it read', () => {
  const claim = { id: initial_member.id, label: 'Fern' }
  const one = ended({ answer_seq: 3, claim })
  const [ask] = board_asks(board, [one], [], [{ ...initial_member, label: 'Fern' }], now_ms, 0)
  expect(ask).toMatchObject({ who: 'Fern', seq: 3, chat: initial_member.id, state: 'check' })
})

test('a page takes only asks it can show, each once, as many as are sent', () => {
  const [ask] = board_asks(board, [ended({ answer_seq: 1 })], [], [initial_member], now_ms, 0)
  const sound = ask as Ask
  expect(asks_valid([sound])).toBe(true)
  expect(asks_valid([sound, sound])).toBe(false)

  for (const broken of [
    { ...sound, board: 'b' },
    { ...sound, title: '' },
    { ...sound, title: 'x'.repeat(61) },
    { ...sound, state: 'lost' },
    { ...sound, ended_ms: null },
    { ...sound, page_name: 'Named', page: null },
    { ...sound, seq: 0 },
    { ...sound, chat: '' },
  ]) {
    expect(asks_valid([broken])).toBe(false)
  }

  const many = Array.from({ length: asks_max + 5 }, (_, at) => ({
    ...sound,
    id: `00000000-0000-7000-9000-${at.toString(16).padStart(12, '0')}`,
    at_ms: at + 1,
  }))
  const merged = asks_merge(many)
  expect(merged).toHaveLength(asks_max)
  expect(merged[0]!.at_ms).toBe(asks_max + 5)
  expect(asks_valid(many)).toBe(false)

  // Past the bound, the done go first: an old ask still to check is kept.
  const old = { ...sound, id: '00000000-0000-7000-9000-ffffffffffff', at_ms: 0 }
  const done = many.map((ask) => ({ ...ask, state: 'done' as const }))
  const kept = asks_merge([...done, old])
  expect(kept).toHaveLength(asks_max)
  expect(kept.at(-1)).toEqual(old)
})

test('an ask the board has let go of is told from what it kept', () => {
  const held = ended({ answer_seq: 2, created_at_ms: now_ms - 50, answered_at_ms: now_ms - 10 })
  const gone = ended({ created_at_ms: now_ms - 60, answered_at_ms: now_ms - 40 })
  const gone_done = ended({ checked_at_ms: now_ms, created_at_ms: now_ms - 70 })
  const gone_old = ended({ stopped: true, created_at_ms: 1, answered_at_ms: 2 })
  const kept = [held, gone, gone_done, gone_old].map(ask_kept)
  expect(kept.every(ask_kept_valid)).toBe(true)
  const asks = board_asks(board, [held], kept, [initial_member], now_ms, 0)
  expect(asks.map((ask) => ask.id)).toEqual([held.id, gone.id, gone_done.id])
  expect(asks.map((ask) => ask.state)).toEqual(['check', 'check', 'done'])

  // The request it still holds speaks for it: its answer's place comes with it.
  expect(asks[0]).toMatchObject({ seq: 2 })
  expect(asks[1]).toMatchObject({ seq: null, chat: null, ended_ms: now_ms - 40 })
  expect(asks_valid(asks)).toBe(true)

  for (const broken of [
    { ...kept[0], closed: 'no' },
    { ...kept[0], checked_at_ms: -1 },
    { ...kept[0], ended_ms: null },
    { ...kept[0], words: 'more' },
  ]) {
    expect(ask_kept_valid(broken)).toBe(false)
  }
})

test('a board’s asks are counted by day for two weeks, each once', () => {
  const starts = Array.from({ length: ask_days_count + 1 }, (_, i) => now_ms + (i - 13) * day_ms)
  const today = event({ created_at_ms: now_ms + 5 })
  const yesterday = ended({ created_at_ms: now_ms - 5 })
  const kept_too = ask_kept(yesterday)
  const gone = ask_kept(ended({ created_at_ms: now_ms - 3 * day_ms }))
  const older = ask_kept(ended({ created_at_ms: starts[0]! - 1 }))
  const between = event({ asked: { by: initial_member, to: initial_member } } as never)
  const days = asks_by_day([today, yesterday, between], [kept_too, gone, older], starts)
  expect(days).toHaveLength(ask_days_count)
  expect(days.at(-1)).toBe(1)
  expect(days.at(-2)).toBe(1)
  expect(days.at(-4)).toBe(1)
  expect(days.reduce((sum, n) => sum + n, 0)).toBe(3)
  expect(ask_days_valid([{ board, days }])).toBe(true)
  expect(ask_days_valid([{ board, days }, { board, days }])).toBe(false)
  expect(ask_days_valid([{ board, days: days.slice(1) }])).toBe(false)
  expect(ask_days_valid([{ board: 'b', days }])).toBe(false)
})

test('an answer the person went on from, asking that agent again, is not to check', () => {
  const fern = { id: 'm-0000000000000001-1', label: 'Fern' }
  const wren = { id: 'm-0000000000000001-2', label: 'Wren' }
  const first = ended({ claim: fern, created_at_ms: now_ms - 50, answered_at_ms: now_ms - 40 })
  const asked_before = ended({
    claim: fern,
    created_at_ms: now_ms - 45,
    answered_at_ms: now_ms - 5,
  })
  const other = ended({ claim: wren, created_at_ms: now_ms - 48, answered_at_ms: now_ms - 30 })
  const again = event({ claim: fern, state: 'working', created_at_ms: now_ms - 20 })
  const told = [first, asked_before, other, again]
  const asks = board_asks(board, told, [], [initial_member, fern, wren], now_ms, 0)
  const state = (one: BoardEvent) => asks.find((ask) => ask.id === one.id)?.state

  // Asked again after Fern answered: read. Asked before Fern's answer came: still to check.
  expect(state(first)).toBe('done')
  expect(state(asked_before)).toBe('check')

  // Another agent's answer waits for its own reader.
  expect(state(other)).toBe('check')
  expect(state(again)).toBe('working')
})
