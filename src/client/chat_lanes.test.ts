// A lane for each chat. Goal: on a board with several chats each conversation is read unbroken,
// a chat keeps its lines after its agents leave and shows nothing of another, an earlier chat
// carried on reads as one, an answer is news only where it has not been seen, and a message
// goes to the agent of the chat that is open. A board with one chat is as it was. Method: build
// the thread as a page would and read it chat by chat.

import { expect, test } from 'bun:test'
import { chat_item_valid, type AskedItem, type ChatItem } from '../shared/board_chat'
import { chats_by_id } from '../shared/board_member'
import { board_news, news_answers_max, news_valid } from '../shared/board_news'
import {
  chat_named,
  chat_rooms,
  lane_addressed,
  lane_entries,
  lane_open,
  lane_words,
  lanes_unread,
  lane_chat,
  news_unread,
  reads_advanced,
  reads_by_chat,
  reads_by_lane,
  reads_none,
  room_open,
  unread_total,
  type Joined,
  type Reads,
} from './chat_lanes'
import { thread_entries, type Entry, type Local } from './chat_thread'

const agents = ['Builder', 'Reviewer', 'Tester']
const named = [...agents, 'Agent', 'Gone', 'Fern', 'Ash', 'Moss', 'Old', 'Late', 'Lumen']
// An agent's id, by its name and the place it joined in: one of each name, unless said.
const id_of = (label: string, place = named.indexOf(label) + 1) => {
  expect(place).toBeGreaterThan(0)
  return `m-00000000000000ab-${place}`
}
const member = (label: string, chat?: string) => ({
  id: id_of(label),
  label,
  ...(chat && { chat }),
})
const joined: Joined = agents.map((label) => member(label))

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
  lane_entries(thread_entries(items, locals, reads.all, [], joined), lane, reads).map(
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

test('a chat keeps its lines after its agent leaves, and shows nothing of another chat', () => {
  const unaddressed = item(5, { text: 'anyone?' })
  const departed = item(6, { claim: member('Gone'), state: 'updated', reply: 'bye', answer_seq: 5 })
  const said = { text: 'a note', answer_seq: 6, created_at_ms: 1, author: member('Tester') }
  const all = thread_entries([...braid, unaddressed, departed], [], 6, [said], joined)
  const lanes = [...agents, id_of('Gone')]
  const read = lanes.flatMap((lane) => lane_entries(all, lane, seen(6)))
  const shown = new Set(read.map((entry) => entry.key))
  expect(shown.size).toBe(all.length)

  for (const lane of agents) {
    const lines = lane_entries(all, lane, seen(6)).map((entry) => entry.text)
    expect(lines).toContain('anyone?')
    expect(lines).not.toContain('bye')
  }

  expect(lane_entries(all, id_of('Gone'), seen(6)).map((entry) => entry.text)).toEqual([
    'anyone?',
    'Message 6',
    'bye',
  ])
  expect(lane_entries(all, 'Tester', seen(6)).map((entry) => entry.text)).toContain('a note')
  expect(lane_entries(all, 'Builder', seen(6)).map((entry) => entry.text)).not.toContain('a note')
})

test('an earlier chat carried on reads as one chat, under its agent here and after it left', () => {
  const said = { state: 'updated' as const, reply: 'Fit is in', answer_seq: 1 }
  const fern = item(1, { claim: member('Fern'), ...said })
  const ash = item(2, {
    text: '@Ash and now?',
    claim: member('Ash', id_of('Fern')),
    state: 'updated',
    reply: 'Done',
    answer_seq: 2,
    prior_answers: 1,
  })
  const moss = answered(3, 'Moss', 3)
  const here: Joined = [member('Moss'), member('Ash', id_of('Fern'))]
  const carried = thread_entries([fern, ash, moss], [], 3, [], here)
  expect(lane_entries(carried, 'Ash', seen(3)).map((entry) => entry.text)).toEqual([
    'Message 1',
    'Fit is in',
    '@Ash and now?',
    'Done',
  ])
  expect(chat_rooms(carried, here, seen(3)).map((room) => [room.lane, room.here])).toEqual([
    ['Moss', 'Moss'],
    ['Ash', 'Ash'],
  ])

  // Fern keeps the colour its lines had before Ash came, just ahead of Ash.
  expect(chat_named(here, chat_rooms(carried, here, seen(3)))).toEqual(['Moss', 'Fern', 'Ash'])
  const alone: Joined = [member('Moss')]
  expect(chat_named(alone, chat_rooms(carried, alone, seen(3)))).toEqual(['Moss', 'Fern', 'Ash'])

  // Ash has left too: the chat is Fern's again, with both of them heard in it.
  const left = thread_entries([fern, ash, moss], [], 3, [], alone)
  const rooms = chat_rooms(left, alone, seen(3))
  expect(rooms.map((room) => [room.lane, room.here, room.names])).toEqual([
    ['Moss', 'Moss', ['Moss']],
    [id_of('Fern'), null, ['Fern', 'Ash']],
  ])
  expect(lane_entries(left, id_of('Fern'), seen(3))).toHaveLength(4)

  // A chosen chat that was carried on opens under the agent carrying it.
  expect(lane_open(chat_rooms(carried, here, seen(3)), here, id_of('Fern'))).toBe('Ash')
})

// An agent started from the plus took the name of one that had left, and the board put it in that
// agent's chat, with its words. A chat is the chat of the agent that began it, by that agent's id.
test('an agent by the name of one that has left begins a chat of its own', () => {
  const before = { id: id_of('Fern', 1), label: 'Fern' }
  const now = { id: id_of('Fern', 9), label: 'Fern' }
  const old = item(1, { claim: before, state: 'updated', reply: 'Old words', answer_seq: 1 })
  const fresh = item(2, {
    text: '@Fern hello',
    claim: now,
    state: 'updated',
    reply: 'New words',
    answer_seq: 2,
    prior_answers: 1,
  })
  const here: Joined = [now]
  const all = thread_entries([old, fresh], [], 2, [], here)
  const rooms = chat_rooms(all, here, seen(2))
  expect(rooms.map((room) => [room.lane, room.here, room.names])).toEqual([
    ['Fern', 'Fern', ['Fern']],
    [before.id, null, ['Fern']],
  ])
  const words = (lane: string) => lane_entries(all, lane, seen(2)).map((entry) => entry.text)
  expect(words('Fern')).toEqual(['@Fern hello', 'New words'])
  expect(words(before.id)).toEqual(['Message 1', 'Old words'])
  expect(lane_open(rooms, here, null)).toBe('Fern')

  // Added to the earlier chat from its foot, an agent carries that one on, whatever its name.
  const added = { id: id_of('Fern', 10), label: 'Fern', chat: before.id }
  const carried = thread_entries([old], [], 1, [], [added])
  expect(chat_rooms(carried, [added], seen(1)).map((room) => room.lane)).toEqual(['Fern'])
  expect(lane_entries(carried, 'Fern', seen(1)).map((entry) => entry.text)).toContain('Old words')
})

// Chats were named by the name of the agent that began them until 2026-12-09. A board keeps the
// members of its lines as they joined, so a chat named so is read by an id from them.
test('a chat named by the name of the agent that began it is read by that agent\'s id', () => {
  const fern = { id: id_of('Fern', 1), label: 'Fern' }
  const ash = { id: id_of('Ash', 2), label: 'Ash', chat: 'Fern' }
  const fern_again = { id: id_of('Fern', 3), label: 'Fern' }
  const moss = { id: id_of('Moss', 4), label: 'Moss', chat: 'Fern' }
  const read = chats_by_id([fern, ash, fern_again, moss])
  expect(read(fern)).toBe(fern)
  expect(read(ash)).toEqual({ ...ash, chat: fern.id })
  expect(read(moss)).toEqual({ ...moss, chat: fern_again.id })

  // A chat whose first agent is no longer heard was begun, as far as the board knows, by the
  // first agent heard carrying it on.
  const wren = { id: id_of('Fern', 5), label: 'Wren', chat: 'Phone' }
  const pip = { id: id_of('Fern', 6), label: 'Pip', chat: 'Phone' }
  const unheard = chats_by_id([pip, wren])
  expect(unheard(wren)).toEqual({ id: wren.id, label: 'Wren' })
  expect(unheard(pip)).toEqual({ ...pip, chat: wren.id })
})

test('the list of chats: those here in joining order, then earlier ones, latest first', () => {
  const ended = { state: 'updated' as const }
  const old = item(7, { claim: member('Old'), ...ended, reply: 'Long ago', answer_seq: 5 })
  const late = item(8, { claim: member('Late'), ...ended, reply: 'Just now', answer_seq: 6 })
  const all = thread_entries([old, ...braid.slice(0, 2), late], [], 0, [], joined)
  const rooms = chat_rooms(all, joined, seen(0))
  expect(rooms.map((room) => room.lane)).toEqual([...agents, id_of('Late'), id_of('Old')])
  expect(rooms.find((room) => room.lane === id_of('Late'))).toMatchObject({
    here: null,
    names: ['Late'],
    last: 'Just now',
    unread: 1,
  })
  expect(rooms[0]).toMatchObject({ here: 'Builder', names: ['Builder'], last: null, unread: 0 })
  expect(chat_named(joined, rooms)).toEqual([...agents, 'Late', 'Old'])
  expect(room_open(rooms, id_of('Late'))?.here).toBeNull()
  expect(room_open(rooms, null)).toBeNull()
})

// An agent of another board once joined this one only to ask an agent here. Once it had left, its
// question stayed listed as a chat of its own. One that came only to ask began no conversation:
// its question is in the conversation of the agent it asked. One that spoke here keeps its chat.
test('an agent that came only to ask leaves no chat of its own once it has gone', () => {
  const asked = (by: string, prior_answers: number): AskedItem => ({
    id: `0000000${prior_answers}-0000-4000-8000-00000000000a`,
    by,
    to: 'Builder',
    text: `From ${by}: is the gap 48?`,
    state: 'updated',
    reply: '48.',
    created_at_ms: 9000,
    answered_at_ms: 9500,
    prior_answers,
    by_chat: id_of(by),
    to_chat: id_of('Builder'),
  })
  const listed = (entries: Entry[], here: Joined) =>
    chat_rooms(entries, here, seen(4)).map((room) => [room.lane, room.here])

  // While it is on the board it is one of the agents here.
  const visitor: Joined = [...joined, member('Lumen')]
  const visiting = thread_entries(braid, [], 4, [], visitor, [asked('Lumen', 4)])
  expect(listed(visiting, visitor).at(-1)).toEqual(['Lumen', 'Lumen'])

  // Gone, its question is in Builder's chat, and the board lists no chat of Lumen's.
  const gone = thread_entries(braid, [], 4, [], joined, [asked('Lumen', 4)])
  expect(listed(gone, joined)).toEqual(agents.map((agent) => [agent, agent]))
  expect(lane_entries(gone, 'Builder', seen(4)).map((entry) => entry.type)).toEqual([
    'mine',
    'answer',
    'asked',
  ])
  const builder = chat_rooms(gone, joined, seen(4))[0]!
  expect(builder.names).toEqual(['Builder'])

  // An agent whose words are on the board keeps its question in its own chat once it has gone.
  const spoke = thread_entries(braid, [], 4, [], [member('Builder')], [asked('Reviewer', 4)])
  expect(spoke.find((entry) => entry.type === 'asked')).toMatchObject({
    lane: id_of('Reviewer'),
    visiting: false,
  })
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
  const all = thread_entries(braid, [], 0, [], joined)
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
  const all = thread_entries(braid, [], 4, [said], joined)
  expect(unread_total(all, seen(4))).toBe(1)
  expect(unread_total(all, seen(4, { Tester: 5 }))).toBe(0)
})

test('a board with one chat has no lanes and reads as it did', () => {
  const one: Joined = [member('Agent')]
  const items = [answered(1, 'Agent', 1), answered(2, 'Agent', 2)]
  const all = thread_entries(items, [], 1, [], one)
  const rooms = chat_rooms(all, one, reads_none)
  expect(rooms.map((room) => room.lane)).toEqual(['Agent'])
  expect(lane_open(rooms, one, 'Agent')).toBeNull()
  expect(lane_open([], [], null)).toBeNull()
  expect(room_open(rooms, null)?.here).toBe('Agent')
  expect(lane_entries(all, null, seen(1))).toEqual(all)
  expect(unread_total(all, seen(1))).toBe(1)
  expect(lane_addressed('hello', [], null)).toBe('hello')
})

test('the lane on screen is the one chosen while it is one of the board’s chats', () => {
  const rooms = chat_rooms(thread_entries(braid, [], 4, [], joined), joined, seen(4))
  expect(lane_open(rooms, joined, null)).toBe('Builder')
  expect(lane_open(rooms, joined, 'Tester')).toBe('Tester')
  expect(lane_open(rooms, joined, 'Gone')).toBe('Builder')
})

test('words go to the open lane unless they name an agent, and are read without the name', () => {
  expect(lane_addressed('fix the gap', agents, 'Builder')).toBe('@Builder fix the gap')
  expect(lane_addressed('@Tester run it', agents, 'Builder')).toBe('@Tester run it')
  expect(lane_addressed('', agents, 'Builder')).toBe('@Builder ')
  expect(lane_addressed('@nobody hi', agents, 'Builder')).toBe('@Builder @nobody hi')
  // An earlier chat has no agent here to send to.
  expect(lane_addressed('hello', agents, 'Gone')).toBe('hello')
  expect(lane_words('@Builder fix the gap', agents, ['Builder'])).toBe('fix the gap')
  expect(lane_words('@builder ', agents, ['Builder'])).toBe('')
  expect(lane_words('@Tester run it', agents, ['Builder'])).toBe('@Tester run it')
  expect(lane_words('@Builder fix', agents, [])).toBe('@Builder fix')
})

// The board's own record of a request, as far as its news reads it.
const event = ({ kind, state, reply, answer_seq, claim, text, checked }: ChatItem) => ({
  kind,
  state,
  ...(reply !== null && { message: reply }),
  ...(answer_seq !== null && { answer_seq }),
  ...(claim && { claim }),
  ...(text !== null && { text }),
  ...(checked && { checked_at_ms: 1 }),
})

// The person ticked an answer checked on Home, as they asked on 2026-12-10: it is read on every
// device, in the board's chat and in the list of boards alike, wherever they ticked it.
test('an answer ticked checked is read on every device', () => {
  const tick = (one: ChatItem): ChatItem => (one.answer_seq === 4 ? { ...one, checked: true } : one)
  const ticked = braid.map(tick)
  expect(ticked.every((one) => chat_item_valid(one))).toBe(true)
  const all = thread_entries(ticked, [], 0, [], joined)
  const news = board_news(ticked.map(event), [], joined)
  expect(news.map(([seq]) => seq)).toEqual([3, 2, 1])
  expect(unread_total(all, reads_by_lane(seen(0), joined))).toBe(3)
  expect(news_unread(news, seen(0))).toBe(3)
  expect(chat_item_valid({ ...item(5), checked: true })).toBe(false)
})

test('the list of boards counts the same unread answers as the chat of the board', () => {
  const said = [{ answer_seq: 5, author: member('Tester'), text: 'Unasked', created_at_ms: 9 }]
  const all = thread_entries(braid, [], 0, said, joined)
  const news = board_news(braid.map(event), said, joined)
  expect(news).toEqual([
    [5, id_of('Tester')],
    [4, id_of('Builder')],
    [3, id_of('Reviewer')],
    [2, id_of('Tester')],
    [1, id_of('Reviewer')],
  ])
  expect(news_valid({ board: news })).toBe(true)

  // The list reads the marks as the device keeps them, by chat; the chat reads them by lane.
  const builder = { [id_of('Builder')]: 5 }
  const readings = [seen(0), seen(3), seen(5), seen(0, builder), seen(2, { [id_of('Tester')]: 5 })]

  for (const reads of readings) {
    expect(news_unread(news, reads)).toBe(unread_total(all, reads_by_lane(reads, joined)))
  }

  // A board this device has never read holds history. An agent gone keeps its chat.
  expect(news_unread(news, { all: null, lanes: {} })).toBe(0)
  expect(board_news(braid.map(event), said, [member('Reviewer')])).toContainEqual([
    5,
    id_of('Tester'),
  ])

  // A request still being answered, and one that ended without words, are not answers.
  const open = [item(6, { state: 'working', claim: member('Builder') }), item(7)]
  expect(board_news(open.map(event), [], joined)).toEqual([])
})

// The person read an agent's chat, ended the agent, and found what they had read marked new in
// the earlier chats: the mark was kept under the agent's name, and the chat goes by its id once
// the agent has left.
test('a chat read stays read when its agent leaves, and when another carries it on', () => {
  const all = thread_entries(braid, [], 0, [], joined)
  const tester = reads_advanced(seen(0), 4, true, lane_chat(joined, 'Tester'))
  expect(tester).toEqual(seen(0, { [id_of('Tester')]: 4 }))
  expect(lanes_unread(all, reads_by_lane(tester, joined)).get('Tester')).toBeUndefined()

  // Tester ends. Its chat is the earlier chat by its id, and still read; the others still wait.
  const left = joined.filter((who) => who.label !== 'Tester')
  const after = thread_entries(braid, [], 0, [], left)
  const rooms = chat_rooms(after, left, reads_by_lane(tester, left))
  expect(rooms.map((room) => [room.lane, room.unread])).toEqual([
    ['Builder', 1],
    ['Reviewer', 2],
    [id_of('Tester'), 0],
  ])
  expect(news(lane_entries(after, id_of('Tester'), reads_by_lane(tester, left)))).toEqual([])

  // Chosen by its id, the chat stays on screen; chosen by the name, it turned to another.
  expect(lane_open(rooms, left, lane_chat(joined, 'Tester'))).toBe(id_of('Tester'))
  expect(lane_open(rooms, left, 'Tester')).toBe('Builder')
  expect(unread_total(after, reads_by_lane(tester, left))).toBe(3)
  expect(news_unread(board_news(braid.map(event), [], left), tester)).toBe(3)

  // A mark kept by an agent's name, as before, moves to its chat while the agent is here, so it
  // outlasts the agent; marks kept by chat stay as they are.
  const by_name = seen(0, { Tester: 4 })
  expect(reads_by_chat(by_name, joined)).toEqual(tester)
  expect(reads_by_chat(tester, joined)).toBe(tester)
  expect(reads_by_chat(by_name, left)).toBe(by_name)

  // Ash carries on Fern's chat, and is read there; then Ash ends, and the chat stays read.
  const fern = item(1, { claim: member('Fern'), state: 'updated', reply: 'Fit', answer_seq: 1 })
  const ash = { ...answered(2, 'Ash', 2), claim: member('Ash', id_of('Fern')) }
  const here: Joined = [member('Moss'), member('Ash', id_of('Fern'))]
  const carried = reads_advanced(seen(0), 2, true, lane_chat(here, 'Ash'))
  expect(carried).toEqual(seen(0, { [id_of('Fern')]: 2 }))
  const gone: Joined = [member('Moss')]
  const rest = thread_entries([fern, ash], [], 0, [], gone)
  expect(unread_total(rest, reads_by_lane(carried, gone))).toBe(0)
  expect(unread_total(thread_entries([fern, ash], [], 0, [], here), reads_by_lane(carried, here)))
    .toBe(0)
})

test('only the latest answers are sent, and news that is not news is refused', () => {
  const many = Array.from({ length: 25 }, (_, n) => answered((n % 9) + 1, 'Builder', n + 1))
  const news = board_news(many.map(event), [], joined)
  expect(news).toHaveLength(news_answers_max)
  expect(news[0]).toEqual([25, id_of('Builder')])
  expect(news_unread(news, seen(0))).toBe(news_answers_max)

  for (const bad of [null, [], { a: 'x' }, { a: [[0, null]] }, { a: [[1, '']] }, { a: [[1]] }]) {
    expect(news_valid(bad)).toBe(false)
  }

  expect(news_valid({ a: [...news, [26, null]] })).toBe(false)
  expect(news_valid({})).toBe(true)
})
