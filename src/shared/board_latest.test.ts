// The feed of late answers, as its pure parts make it: an answer's opening words, one board's
// entries beside its news, the caps and the order of the whole, and what a page will accept.

import { expect, test } from 'bun:test'
import {
  board_latest,
  board_touched,
  latest_board_entries_max,
  latest_entries_max,
  latest_merge,
  latest_text,
  latest_text_length_max,
  latest_valid,
  type LatestAsked,
  type LatestEntry,
  type LatestSaid,
} from './board_latest'
import { initial_member } from './board_member'
import { board_news } from './board_news'

const board = 'a'.repeat(16)
const other = 'b'.repeat(16)
const ratchet = { id: `m-${'a'.repeat(16)}-1`, label: 'Ratchet' }
const joined = [initial_member, ratchet]

const asked = (seq: number, more: Partial<LatestAsked> = {}): LatestAsked => ({
  kind: 'sketch_notify',
  state: 'updated',
  message: `Answer ${seq}`,
  answer_seq: seq,
  claim: initial_member,
  created_at_ms: seq * 10,
  answered_at_ms: seq * 10 + 5,
  ...more,
})
const said = (seq: number, text: string, at_ms: number): LatestSaid => ({
  answer_seq: seq,
  author: ratchet,
  text,
  created_at_ms: at_ms,
})
const entry = (id: string, seq: number, at_ms: number): LatestEntry => ({
  board: id,
  seq,
  chat: null,
  who: null,
  text: 'Done',
  page: null,
  page_name: null,
  at_ms,
})

test('the opening words are the first line that says anything, plain', () => {
  expect(latest_text('Done.')).toBe('Done.')
  expect(latest_text('\n\n  The   header\tis\r\n redrawn.\nMore below.')).toBe('The header is')
  expect(latest_text('## Plan\n\n1. One')).toBe('Plan')
  expect(latest_text('- First thing')).toBe('First thing')
  expect(latest_text('* First thing')).toBe('First thing')
  expect(latest_text('> - **Bold** start, then **more**')).toBe('Bold start, then **more**')
  expect(latest_text('**All of it**')).toBe('All of it')
  expect(latest_text('*emphasis* stays')).toBe('*emphasis* stays')
  expect(latest_text('-5 degrees')).toBe('-5 degrees')

  // A line of marks alone has nothing under them: it is kept as it is.
  expect(latest_text('#')).toBe('#')
  expect(latest_text('**')).toBe('**')
  expect(latest_text('')).toBe('')
  expect(latest_text(' \n\t\n')).toBe('')
})

test('a long line is cut between words, with a mark that there was more', () => {
  const exact = 'x'.repeat(latest_text_length_max)
  expect(latest_text(exact)).toBe(exact)

  const words = Array.from({ length: 60 }, (_, index) => `word${index}`).join(' ')
  const cut = latest_text(words)
  expect(Array.from(cut).length).toBeLessThanOrEqual(latest_text_length_max)
  expect(cut.endsWith('…')).toBe(true)
  expect(words.startsWith(cut.slice(0, -1))).toBe(true)
  expect(words[cut.length - 1]).toBe(' ')

  // One word longer than the line is cut where the line ends, and a pair is never split.
  const unbroken = latest_text('x'.repeat(latest_text_length_max + 1))
  expect(unbroken).toBe(`${'x'.repeat(latest_text_length_max - 1)}…`)
  const faces = Array.from(latest_text('😀'.repeat(latest_text_length_max + 40)))
  expect(faces).toHaveLength(latest_text_length_max)
  expect(faces.slice(0, -1).every((face) => face === '😀')).toBe(true)
})

test('comments pinned to shapes are not the opening words, unless they are all there is', () => {
  const pinned = 'Two things to fix.\n\nComments on shapes:\n1. [shape:a shape:b] These overlap'
  expect(latest_text(pinned)).toBe('Two things to fix.')
  expect(latest_text('Comments on shapes:\n1. [shape:a] Make this bolder')).toBe('Make this bolder')

  // Words that only resemble the block stay words.
  expect(latest_text('Comments on shapes:\n1. [circle] No such name')).toBe('Comments on shapes:')
})

test('the entries of a board are the answers its news counts, with their words and place', () => {
  const events = [
    asked(1, { page: 'page:one', page_name: 'Sketches', message: '# Built\n\nAll of it.' }),
    asked(2, { claim: ratchet, answered_at_ms: undefined }),
    asked(4, { kind: 'interpret_request' }),
    { ...asked(5), state: 'working' as const },
    { ...asked(6), message: undefined },
    { ...asked(7), claim: undefined, text: '@Ratchet look' },
  ]
  const messages = [said(3, '**Heads up**: the build is red', 77)]
  const entries = board_latest(board, events, messages, joined)

  expect(entries.map(({ seq, chat }) => [seq, chat])).toEqual(
    board_news(events, messages, joined).map((answer) => [...answer]),
  )
  expect(entries.map(({ seq }) => seq)).toEqual([7, 3, 2, 1])
  expect(entries[0]).toMatchObject({ who: null, chat: ratchet.id, text: 'Answer 7' })
  expect(entries[1]).toEqual({
    board,
    seq: 3,
    chat: ratchet.id,
    who: 'Ratchet',
    text: 'Heads up: the build is red',
    page: null,
    page_name: null,
    at_ms: 77,
  })

  // An older request kept no time of its answer: it is placed when it was sent.
  expect(entries[2]).toMatchObject({ who: 'Ratchet', at_ms: 20, page: null, page_name: null })
  expect(entries[3]).toEqual({
    board,
    seq: 1,
    chat: 'initial',
    who: 'Agent',
    text: 'Built',
    page: 'page:one',
    page_name: 'Sketches',
    at_ms: 15,
  })
})

test('one board sends its ten latest answers, and all boards twenty, newest first', () => {
  const many = Array.from({ length: latest_board_entries_max + 3 }, (_, index) => asked(index + 1))
  const mine = board_latest(board, many, [], joined)
  expect(mine).toHaveLength(latest_board_entries_max)
  expect(mine[0]!.seq).toBe(latest_board_entries_max + 3)
  expect(mine.map(({ seq, chat }) => [seq, chat])).toEqual(
    board_news(many, [], joined).map((answer) => [...answer]),
  )

  const ids = [board, other, 'c'.repeat(16)]
  const all = ids.flatMap((id, place) =>
    Array.from({ length: latest_board_entries_max }, (_, index) =>
      entry(id, index + 1, index * 3 + place),
    ),
  )
  const boards = ids.map((id, place) => ({ id, at_ms: place === 1 ? 500 : place }))
  const latest = latest_merge(all, boards)
  expect(latest.entries).toHaveLength(latest_entries_max)
  expect(latest.entries.slice(0, 4).map(({ board: id, seq }) => [id, seq])).toEqual([
    [ids[2]!, 10],
    [other, 10],
    [board, 10],
    [ids[2]!, 9],
  ])
  expect(latest.boards.map(({ id }) => id)).toEqual([other, ids[2]!, board])
  expect(latest_valid(latest)).toBe(true)
  expect(latest_merge(all.slice(0, latest_entries_max), boards).entries).toHaveLength(
    latest_entries_max,
  )
})

test('a board was last touched by its newest answer or request, else when it was made', () => {
  expect(board_touched(40, [], [])).toBe(40)
  expect(board_touched(40, [{ created_at_ms: 90 }, { created_at_ms: 60 }], [])).toBe(90)
  expect(board_touched(40, [{ created_at_ms: 90 }], [entry(board, 1, 120)])).toBe(120)
  expect(board_touched(400, [{ created_at_ms: 90 }], [entry(board, 1, 120)])).toBe(400)
})

test('a page accepts a well-made answer and refuses any other', () => {
  const entries = [entry(board, 2, 9), entry(board, 1, 4)]
  const good = { entries, boards: [{ id: board, at_ms: 9 }] }
  const with_entry = (change: object) => ({
    ...good,
    entries: [{ ...good.entries[0]!, ...change }, good.entries[1]!],
  })
  expect(latest_valid(good)).toBe(true)
  expect(latest_valid({ entries: [], boards: [] })).toBe(true)
  const placed = { page: 'page:one', page_name: 'Sketches', who: 'Ratchet' }
  expect(latest_valid(with_entry(placed))).toBe(true)

  for (const bad of [null, [], 'latest', {}, { entries: [] }, { entries: {}, boards: [] }]) {
    expect(latest_valid(bad)).toBe(false)
  }

  for (const change of [
    { board: 'elsewhere' },
    { board: other },
    { seq: 0 },
    { seq: 1 },
    { seq: 1.5 },
    { chat: '' },
    { chat: 7 },
    { who: '' },
    { who: 'two\nlines' },
    { text: null },
    { text: 'two\nlines' },
    { text: 'x'.repeat(latest_text_length_max + 1) },
    { page: 'one' },
    { page_name: 'Sketches' },
    { page: 'page:one', page_name: '  loose  ' },
    { at_ms: -1 },
    { at_ms: 3 },
    { at_ms: '9' },
  ]) {
    expect([change, latest_valid(with_entry(change))]).toEqual([change, false])
  }

  const crowd_count = latest_board_entries_max + 1
  const crowd = Array.from({ length: crowd_count }, (_, n) => entry(board, 20 - n, 9))
  const boards = [...good.boards, { id: other, at_ms: 9 }]
  expect(latest_valid({ ...good, entries: crowd })).toBe(false)
  expect(latest_valid({ ...good, entries: crowd.slice(1) })).toBe(true)
  expect(latest_valid({ ...good, boards: [...boards, { id: board, at_ms: 1 }] })).toBe(false)
  expect(latest_valid({ ...good, boards: [{ id: other, at_ms: 1 }, ...good.boards] })).toBe(false)
  expect(latest_valid({ ...good, boards: [{ id: board }] })).toBe(false)
  expect(
    latest_valid({
      boards,
      entries: Array.from({ length: latest_entries_max + 1 }, (_, n) =>
        entry(n % 2 === 0 ? board : other, 40 - n, 9),
      ),
    }),
  ).toBe(false)
})
