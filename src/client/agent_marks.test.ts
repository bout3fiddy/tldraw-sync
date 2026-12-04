// The agent's marks, read from the chat a page holds: the comments of its newest pinning
// answer, less those resolved on this device, and the shapes of the request in hand.

import { expect, test } from 'bun:test'
import type { AgentMessage, ChatItem } from '../shared/board_chat'
import { comments_text } from '../shared/shape_comments'
import { AgentMarks, kept_parse, marks_none, marks_read } from './agent_marks'

const hash = 'a'.repeat(64)
const item = (n: number, fields: Partial<ChatItem>): ChatItem => ({
  id: `00000000-0000-7000-8000-${String(n).padStart(12, '0')}`,
  request_id: null,
  kind: 'sketch_notify',
  include_sketch: false,
  text: 'words',
  sketch_hash: null,
  shapes_count: null,
  created_at_ms: n,
  state: 'queued',
  status: null,
  reply: null,
  answer_seq: null,
  answered_at_ms: null,
  canvas_revision: null,
  ...fields,
})
const pins = (...texts: string[]) =>
  comments_text(texts.map((text, n) => ({ ids: [`shape:s${n}`], text })))
const said = (seq: number, text: string): AgentMessage => ({
  text,
  answer_seq: seq,
  created_at_ms: seq,
})

test('the newest answer that pins comments is the one on the canvas', () => {
  const items = [
    item(1, { state: 'updated', reply: `Look.\n\n${pins('Old')}`, answer_seq: 1 }),
    item(2, { state: 'updated', reply: 'Plain words', answer_seq: 4 }),
    item(3, { state: 'working', status: `Soon.\n\n${pins('Not an answer')}` }),
  ]
  expect(marks_read(items, [], [])).toEqual({
    seq: 1,
    notes: [{ key: '1:1', n: 1, of: 1, ids: ['shape:s0'], text: 'Old' }],
    focus: null,
    by: null,
    focus_by: null,
    agents: [],
  })
  const marks = marks_read(items, [said(3, pins('First', 'Second')), said(2, pins('Older'))], [1])
  expect(marks.seq).toBe(3)
  expect(marks.notes).toEqual([{ key: '3:2', n: 2, of: 2, ids: ['shape:s1'], text: 'Second' }])
  expect(marks_read([], [], [])).toEqual(marks_none)
  expect(hash).toHaveLength(64)
})

test('a note and work in hand are from the agent that said them, among the board\'s agents', () => {
  const code = { id: 'm-0000000000000001-1', label: 'Code' }
  const agents = ['Main', 'Code']
  const pinned = { ...said(2, pins('Here')), author: code }
  const working = item(3, { state: 'working', status: 'Redrawing [shape:a]', claim: code })
  const marks = marks_read([working], [pinned], [], agents)
  expect(marks).toMatchObject({ by: 'Code', focus_by: 'Code', agents })
  const answered = item(1, { state: 'updated', reply: pins('Mine'), answer_seq: 5, claim: code })
  expect(marks_read([answered], [], [], agents).by).toBe('Code')
  expect(marks_read([], [said(1, pins('Unsigned'))], []).by).toBeNull()
})

test('the shapes in hand are those of the request being worked on, while it is', () => {
  const working = item(2, { state: 'working', status: 'Redrawing [shape:a shape:b]' })
  const received = item(3, { state: 'received', status: 'Reading [shape:c]' })
  expect(marks_read([received], [], []).focus).toEqual({ text: 'Reading', ids: ['shape:c'] })
  expect(marks_read([working, received], [], []).focus).toEqual({
    text: 'Redrawing',
    ids: ['shape:a', 'shape:b'],
  })
  expect(marks_read([{ ...working, status: 'Redrawing' }], [], []).focus).toBeNull()
  const ended = { ...working, state: 'updated' as const, status: null, reply: 'Done [shape:a]' }
  expect(marks_read([{ ...ended, answer_seq: 1 }], [], []).focus).toBeNull()
})

test('a resolved comment stays resolved on this device until the agent pins again', () => {
  const held = new Map<string, string>()
  const storage = () => ({
    getItem: (key: string) => held.get(key) ?? null,
    setItem: (key: string, value: string) => void held.set(key, value),
  })
  const marks = new AgentMarks('board', storage)
  marks.read([], [said(1, pins('First', 'Second'))])
  marks.open.set('1:1')
  marks.resolve(marks.marks.get().notes[0]!)
  expect(marks.marks.get().notes.map((note) => note.text)).toEqual(['Second'])
  expect(marks.open.get()).toBeNull()

  // A reload reads what was resolved. Another board's page does not.
  const reloaded = new AgentMarks('board', storage)
  reloaded.read([], [said(1, pins('First', 'Second'))])
  expect(reloaded.marks.get().notes.map((note) => note.text)).toEqual(['Second'])
  const other = new AgentMarks('other', storage)
  other.read([], [said(1, pins('First', 'Second'))])
  expect(other.marks.get().notes).toHaveLength(2)
  reloaded.read([], [said(1, pins('First', 'Second')), said(2, pins('Fresh'))])
  expect(reloaded.marks.get().notes.map((note) => note.key)).toEqual(['2:1'])

  // A device that cannot store still resolves, for as long as the page is open.
  const sealed = new AgentMarks('board', () => {
    throw new Error('storage is withheld')
  })
  sealed.read([], [said(1, pins('Only'))])
  sealed.resolve(sealed.marks.get().notes[0]!)
  expect(sealed.marks.get().notes).toHaveLength(0)
})

test('what storage holds is read back, and anything else is nothing resolved', () => {
  expect(kept_parse('{"seq":3,"resolved":[1,16]}')).toEqual({ seq: 3, resolved: [1, 16] })

  for (const raw of [
    null,
    '',
    '{',
    'null',
    '[]',
    '{"seq":"3","resolved":[]}',
    '{"seq":3,"resolved":[0]}',
    '{"seq":3,"resolved":[17]}',
    '{"seq":3,"resolved":"1"}',
  ]) {
    expect(kept_parse(raw)).toEqual({ seq: 0, resolved: [] })
  }
})
