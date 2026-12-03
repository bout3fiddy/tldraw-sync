// A lane for each agent. Goal: on a board with several agents each conversation is read
// unbroken, nothing is hidden by the split, an answer is news only where it has not been
// seen, and a message goes to the agent whose lane is open. A board with one agent is as it
// was. Method: build the thread as a page would and read it lane by lane.

import { expect, test } from 'bun:test'
import type { ChatItem } from '../shared/board_chat'
import {
  lane_addressed,
  lane_entries,
  lane_open,
  lane_words,
  lanes_unread,
  reads_advanced,
  unread_total,
  type Reads,
} from './chat_lanes'
import { thread_entries, type Entry, type Local } from './chat_thread'

const agents = ['Builder', 'Reviewer', 'Tester']
const member = (label: string) => ({ id: `m-${label}`, label })

const item = (n: number, change: Partial<ChatItem> = {}): ChatItem => ({
  id: `0000000${n}-0000-4000-8000-000000000000`,
  request_id: `00000000-000${n}-7000-8000-000000000000`,
  kind: 'sketch_notify',
  include_sketch: false,
  text: `Message ${n}`,
  sketch_hash: null,
  shapes_count: null,
  created_at_ms: n * 1000,
  state: 'queued',
  status: null,
  reply: null,
  answer_seq: null,
  answered_at_ms: null,
  canvas_revision: null,
  ...change,
})

const answered = (n: number, by: string, seq: number) =>
  item(n, {
    text: `@${by} ask ${n}`,
    claim: member(by),
    state: 'updated',
    reply: `${by} ${n}`,
    answer_seq: seq,
    prior_answers: seq - 1,
  })

// Three agents answering in turn: the braid the lanes take apart.
const braid = [
  answered(1, 'Reviewer', 1),
  answered(2, 'Tester', 2),
  answered(3, 'Reviewer', 3),
  answered(4, 'Builder', 4),
]
const texts = (lane: string | null, reads: Reads, items = braid, locals: Local[] = []) =>
  lane_entries(thread_entries(items, locals, reads.all, [], agents), lane, reads).map(
    (entry) => entry.text,
  )
const seen = (all: number, lanes: Reads['lanes'] = {}): Reads => ({ all, lanes })
const news = (entries: readonly Entry[]) =>
  entries.filter((entry) => entry.type === 'answer' && entry.unread)

test('each lane reads its own conversation unbroken, in order', () => {
  expect(texts('Reviewer', seen(4))).toEqual([
    '@Reviewer ask 1',
    'Reviewer 1',
    '@Reviewer ask 3',
    'Reviewer 3',
  ])
  expect(texts('Builder', seen(4))).toEqual(['@Builder ask 4', 'Builder 4'])
  expect(texts('Tester', seen(4))).toEqual(['@Tester ask 2', 'Tester 2'])
})

test('every line is in some lane: what belongs to no agent of the board is in each', () => {
  const unaddressed = item(5, { text: 'anyone?' })
  const departed = item(6, { claim: member('Gone'), state: 'updated', reply: 'bye', answer_seq: 5 })
  const said = { text: 'a note', answer_seq: 6, created_at_ms: 1 }
  const all = thread_entries([...braid, unaddressed, departed], [], 6, [said], agents)
  const read = agents.flatMap((lane) => lane_entries(all, lane, seen(6)))
  const shown = new Set(read.map((entry) => entry.key))
  expect(shown.size).toBe(all.length)

  for (const lane of agents) {
    const lines = lane_entries(all, lane, seen(6)).map((entry) => entry.text)
    expect(lines).toContain('anyone?')
    expect(lines).toContain('bye')
    expect(lines).toContain('a note')
  }
})

test('a request nobody has taken waits in the lane it names, then in the lane that took it', () => {
  const named = item(5, { text: '@tester check this' })
  expect(texts('Tester', seen(4), [named])).toEqual(['@tester check this'])
  expect(texts('Builder', seen(4), [named])).toEqual([])
  const taken = item(5, { text: 'anyone?', claim: member('Builder'), state: 'received' })
  expect(texts('Builder', seen(4), [taken])).toEqual(['anyone?', ''])
  expect(texts('Tester', seen(4), [taken])).toEqual([])
})

test('what this device alone holds is shown in the lane it was sent from', () => {
  const send = {
    kind: 'sketch_notify' as const,
    request_id: '00000000-0009-7000-8000-000000000000',
    include_sketch: false,
    text: lane_addressed('fix the gap', agents, 'Builder'),
  }
  const local: Local = { send, state: 'sending', at_ms: 9000, detail: '' }
  expect(texts('Builder', seen(4), [], [local])).toEqual(['@Builder fix the gap'])
  expect(texts('Reviewer', seen(4), [], [local])).toEqual([])
})

test('an answer is news only in a lane that has not been on screen since it came', () => {
  const all = thread_entries(braid, [], 0, [], agents)
  const none = seen(0)
  expect(unread_total(all, none)).toBe(4)
  expect([...lanes_unread(all, none)]).toEqual([
    ['Reviewer', 2],
    ['Tester', 1],
    ['Builder', 1],
  ])

  // The Builder lane on screen: its answer is seen, the others still wait.
  const builder = reads_advanced(none, 4, true, 'Builder')
  expect(builder).toEqual({ all: 0, lanes: { Builder: 4 } })
  expect(unread_total(all, builder)).toBe(3)
  expect(lanes_unread(all, builder).get('Builder')).toBeUndefined()
  expect(news(lane_entries(all, 'Reviewer', builder))).toHaveLength(2)

  // Then the Reviewer lane: only the Tester's answer waits.
  const reviewer = reads_advanced(builder, 4, true, 'Reviewer')
  expect([...lanes_unread(all, reviewer)]).toEqual([['Tester', 1]])
  expect(news(lane_entries(all, 'Reviewer', reviewer))).toHaveLength(0)
})

test('marks move only when there is something new to see', () => {
  expect(reads_advanced({ all: null, lanes: {} }, 7, false, 'Builder')).toEqual(seen(7))
  const reads = seen(7, { Builder: 9 })
  expect(reads_advanced(reads, 9, false, 'Builder')).toBe(reads)
  expect(reads_advanced(reads, 9, true, 'Builder')).toBe(reads)
  expect(reads_advanced(reads, 9, true, null)).toEqual(seen(9, { Builder: 9 }))
  expect(reads_advanced(seen(9), 9, true, null)).toEqual(seen(9))
})

test('what is in every lane is seen once any lane has been on screen', () => {
  const said = { text: 'a note', answer_seq: 5, created_at_ms: 1 }
  const all = thread_entries(braid, [], 4, [said], agents)
  expect(unread_total(all, seen(4))).toBe(1)
  expect(unread_total(all, seen(4, { Tester: 5 }))).toBe(0)
})

test('a board with one agent has no lanes and reads as it did', () => {
  expect(lane_open(['Agent'], 'Agent')).toBeNull()
  expect(lane_open([], null)).toBeNull()
  const all = thread_entries(braid, [], 2, [], ['Agent'])
  expect(all.every((entry) => entry.lane === null)).toBe(true)
  expect(lane_entries(all, null, seen(2))).toEqual(all)
  expect(unread_total(all, seen(2))).toBe(2)
  expect(lane_addressed('hello', ['Agent'], null)).toBe('hello')
})

test('the lane on screen is the one chosen while that agent is on the board', () => {
  expect(lane_open(agents, null)).toBe('Builder')
  expect(lane_open(agents, 'Tester')).toBe('Tester')
  expect(lane_open(agents, 'Gone')).toBe('Builder')
})

test('words go to the open lane unless they name an agent, and are read without the name', () => {
  expect(lane_addressed('fix the gap', agents, 'Builder')).toBe('@Builder fix the gap')
  expect(lane_addressed('@Tester run it', agents, 'Builder')).toBe('@Tester run it')
  expect(lane_addressed('', agents, 'Builder')).toBe('@Builder ')
  expect(lane_addressed('@nobody hi', agents, 'Builder')).toBe('@Builder @nobody hi')
  expect(lane_words('@Builder fix the gap', agents, 'Builder')).toBe('fix the gap')
  expect(lane_words('@builder ', agents, 'Builder')).toBe('')
  expect(lane_words('@Tester run it', agents, 'Builder')).toBe('@Tester run it')
  expect(lane_words('@Builder fix', agents, null)).toBe('@Builder fix')
})
