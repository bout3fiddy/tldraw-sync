import { expect, test } from 'bun:test'
import type { AgentNow } from '../shared/board_agents_now'
import type { LatestEntry } from '../shared/board_latest'
import type { BoardSession } from '../shared/board_session'
import { agents_shown, agents_waiting, place_words } from './home_latest'

const board_a = '0000000000000001'
const board_b = '0000000000000002'
const list: BoardSession[] = [
  { id: board_a, name: 'Mechanics', named_by: null, created_at_ms: 0 },
  { id: board_b, name: 'Board UX', named_by: null, created_at_ms: 0 },
]

const agent = (board: string, name: string, state: AgentNow['state'], since_ms = 0): AgentNow => ({
  board,
  id: name.toLowerCase(),
  name,
  state,
  text: state === 'idle' ? '' : `${name} at it`,
  page: null,
  page_name: null,
  since_ms,
})

const answer = (board: string, who: string, seq: number, at_ms: number): LatestEntry => ({
  board,
  seq,
  chat: null,
  who,
  text: `${who} answered ${seq}`,
  page: null,
  page_name: 'Page 1',
  at_ms,
})

// The person was told nothing when an agent finished: it showed as idle. An idle agent with an
// answer this device has not opened is finished, with that answer, until it is opened.
test('an idle agent with an answer not yet opened is finished, until it is opened', () => {
  const agents = [
    agent(board_a, 'Sorrel', 'asks', 10),
    agent(board_a, 'Ratchet', 'idle'),
    agent(board_b, 'Folio', 'idle'),
    agent(board_b, 'Bramble', 'working', 20),
    agent(board_b, 'Pip', 'idle'),
  ]
  const entries = [
    answer(board_a, 'Ratchet', 9, 900),
    answer(board_b, 'Folio', 8, 800),
    answer(board_b, 'Bramble', 7, 700),
    answer(board_a, 'Ratchet', 6, 600),
    answer(board_b, 'Pip', 5, 500),
  ]
  const opened = new Set([5])
  const shown = agents_shown(agents, entries, list, (entry) => !opened.has(entry.seq))

  expect(shown.attention.map((one) => one.name)).toEqual(['Sorrel'])
  expect(shown.finished.map(({ agent, answer }) => [agent.name, answer.seq])).toEqual([
    ['Ratchet', 9],
    ['Folio', 8],
  ])
  expect(shown.working.map((one) => one.name)).toEqual(['Bramble'])
  expect(shown.idle.map((one) => one.name)).toEqual(['Pip'])
  expect(agents_waiting(shown)).toBe(3)

  // Opened, Ratchet's newest answer leaves its older one: that one is still not opened.
  opened.add(9)
  const later = agents_shown(agents, entries, list, (entry) => !opened.has(entry.seq))
  expect(later.finished.map(({ agent, answer }) => [agent.name, answer.seq])).toEqual([
    ['Folio', 8],
    ['Ratchet', 6],
  ])

  // All opened, the finished are idle again.
  for (const seq of [6, 8]) opened.add(seq)
  const read = agents_shown(agents, entries, list, (entry) => !opened.has(entry.seq))
  expect(read.finished).toEqual([])
  expect(read.idle.map((one) => one.name)).toEqual(['Ratchet', 'Folio', 'Pip'])
  expect(agents_waiting(read)).toBe(1)
})

test('an answer is its own board’s agent’s, and boards not listed are not shown', () => {
  const agents = [agent(board_a, 'Wren', 'idle'), agent('0000000000000003', 'Moss', 'asks')]
  const entries = [answer(board_b, 'Wren', 4, 400), answer('0000000000000003', 'Moss', 3, 300)]
  const shown = agents_shown(agents, entries, list, () => true)

  expect(shown.finished).toEqual([])
  expect(shown.attention).toEqual([])
  expect(shown.idle.map((one) => one.name)).toEqual(['Wren'])
})

// A request nobody claimed was taken by the board's first agent, as what it is doing is read.
test('an answer that names nobody is the first agent’s', () => {
  const first = { ...agent(board_a, 'Agent', 'idle'), id: 'initial' }
  const agents = [first, agent(board_a, 'Wren', 'idle')]
  const unnamed = { ...answer(board_a, 'x', 2, 200), who: null }
  const shown = agents_shown(agents, [unnamed], list, () => true)

  expect(shown.finished.map(({ agent }) => agent.id)).toEqual(['initial'])
  expect(shown.idle.map((one) => one.name)).toEqual(['Wren'])
})

test('a place is said in words, with no dot between them', () => {
  expect(place_words(list[1], 'Phone design audit')).toBe('Board UX, Phone design audit')
  expect(place_words(list[0], null)).toBe('Mechanics')
  expect(place_words(undefined, 'Page 1')).toBe('Page 1')
})
