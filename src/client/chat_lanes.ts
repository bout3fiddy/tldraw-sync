// A board with several agents keeps one conversation with each: a lane. The agent chosen at
// the head of the chat is both the conversation that is read and the agent a message goes to,
// so three agents answering at once are never braided into one column. A board with one agent
// has no lanes, and everything here leaves it as it was.
//
// Pure: which lane a line belongs to, which answers are news in it, and how a message is
// addressed. Nothing is hidden by a lane: what belongs to no agent of the board, such as a
// request nobody has taken yet or the words of an agent that has left, is shown in each.

import { assert } from '../shared/assert'
import { address_set, addressed_to } from '../shared/addressed'
import { lane_of, type BoardNews } from '../shared/board_news'
import type { Entry } from './chat_thread'

export { lane_of }

// The lane on screen: the one chosen, while that agent is on the board, else the first.
export function lane_open(agents: readonly string[], chosen: string | null): string | null {
  if (agents.length < 2) return null

  return chosen !== null && agents.includes(chosen) ? chosen : agents[0]!
}

// The answers this device has seen: a count of the board's answers for the whole board, and
// a later one for each lane that has been on screen since.
export type Reads = {
  readonly all: number | null
  readonly lanes: Readonly<Record<string, number>>
}

export const reads_none: Reads = { all: null, lanes: {} }

// What a board's first reading, or the chat being on screen, leaves seen. The first time,
// what is there is history. After that only the lane on screen is seen as answers arrive.
export function reads_advanced(
  reads: Reads,
  answers_count: number,
  viewing: boolean,
  lane: string | null,
): Reads {
  assert(Number.isSafeInteger(answers_count) && answers_count >= 0, 'answers are counted')

  if (reads.all === null) return { all: answers_count, lanes: {} }

  if (!viewing) return reads

  if (lane === null) return reads.all < answers_count ? { ...reads, all: answers_count } : reads

  if ((reads.lanes[lane] ?? 0) >= answers_count) return reads

  return { ...reads, lanes: { ...reads.lanes, [lane]: answers_count } }
}

// Up to which answer a lane has been seen. What belongs to no lane is shown in each, so it
// has been seen once any of them has.
function read_mark(reads: Reads, lane: string | null): number {
  const marks = lane === null ? Object.values(reads.lanes) : [reads.lanes[lane] ?? 0]
  return Math.max(reads.all ?? 0, ...marks)
}

const answer_news = (entry: Entry, reads: Reads): boolean =>
  entry.type === 'answer' &&
  entry.unread &&
  entry.seq !== undefined &&
  entry.seq > read_mark(reads, entry.lane)

// One lane as it is read: its own lines and those of no lane, in the order they had, with
// only what this device has not seen there marked as news. With no lane, every line.
export function lane_entries(
  entries: readonly Entry[],
  lane: string | null,
  reads: Reads,
): Entry[] {
  const shown = entries
    .filter((entry) => lane === null || entry.lane === null || entry.lane === lane)
    .map((entry) =>
      entry.type === 'answer' && entry.unread && !answer_news(entry, reads)
        ? { ...entry, unread: false }
        : entry,
    )
  assert(shown.length <= entries.length, 'a lane adds no lines')
  return shown
}

// How many answers wait unseen in each lane, for the count on its chip.
export function lanes_unread(entries: readonly Entry[], reads: Reads): ReadonlyMap<string, number> {
  const counts = new Map<string, number>()

  for (const entry of entries) {
    if (entry.lane !== null && answer_news(entry, reads)) {
      counts.set(entry.lane, (counts.get(entry.lane) ?? 0) + 1)
    }
  }

  return counts
}

// How many answers wait unseen on the whole board, for the Chat button.
export const unread_total = (entries: readonly Entry[], reads: Reads): number =>
  entries.filter((entry) => answer_news(entry, reads)).length

// How many of a board's latest answers this device has not seen, for its row in the list of
// boards. A board this device has never read holds history, not news.
export function news_unread(news: BoardNews, reads: Reads): number {
  if (reads.all === null) return 0

  const unread = news.filter(([seq, lane]) => seq > read_mark(reads, lane)).length
  assert(unread <= news.length, 'only the answers sent are counted')
  return unread
}

// The words as they are sent from a lane: for that agent, unless they already name one.
export function lane_addressed(text: string, agents: readonly string[], lane: string | null) {
  if (lane === null || addressed_to(text, agents) !== null) return text

  assert(agents.includes(lane), 'a lane is an agent of the board')
  return `@${lane} ${text}`
}

// The words as they are read in a lane: without the name that sent them there.
export function lane_words(text: string, agents: readonly string[], lane: string | null) {
  if (lane === null || addressed_to(text, agents) !== lane) return text

  return address_set(text, agents, null)
}
