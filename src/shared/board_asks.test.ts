// What Home tracks of each board: the person's requests, named in a few words, each Working,
// Needs attention, To check or Done, as the board keeps them.

import { expect, test } from 'bun:test'
import {
  ask_state,
  ask_title,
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
  expect(ask_title({ text: 'Talked while sketching: take 1234' })).toBe('A drawing')
  expect(ask_title({})).toBe('A drawing')
})

test('a board sends its open asks and those to check, and the rest of its week', () => {
  const joined = [initial_member]
  const old = now_ms - asks_week_ms - 1
  const working = event({ created_at_ms: now_ms - 10 })
  const to_check_old = ended({ created_at_ms: old - 10, answered_at_ms: old })
  const done_week = ended({ checked_at_ms: now_ms, created_at_ms: now_ms - 20 })
  const done_old = ended({ checked_at_ms: now_ms, created_at_ms: old - 10, answered_at_ms: old })
  const between = event({ asked: { by: initial_member, to: initial_member } } as never)
  const asks = board_asks(
    board,
    [done_old, to_check_old, done_week, between, working],
    joined,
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
  const [ask] = board_asks(board, [one], [{ ...initial_member, label: 'Fern' }], now_ms, 0)
  expect(ask).toMatchObject({ who: 'Fern', seq: 3, chat: initial_member.id, state: 'check' })
})

test('a page takes only asks it can show, each once, as many as are sent', () => {
  const [ask] = board_asks(board, [ended({ answer_seq: 1 })], [initial_member], now_ms, 0)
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
