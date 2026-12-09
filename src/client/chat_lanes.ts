// A board keeps its talk in chats. A chat is its own lines and the agents in it: an agent
// started from the plus begins a chat of its own, even by the name of one that has left, and one
// added to an earlier chat carries that chat on. A chat stays when its agents leave, and its
// lines stay in it. The chat on screen is both the conversation that is read and, while its
// agent is here, the agent a message goes to, so agents answering at once are never braided into
// one column. A board with one chat has no lanes, and everything here leaves it as it was.
//
// Pure: which chat a line belongs to, the board's chats as a list, which answers are news in
// each, and how a message is addressed. What belongs to no chat, a request nobody has taken
// that names no agent, is shown in each.

import { assert } from '../shared/assert'
import { address_set, addressed_to } from '../shared/addressed'
import { lane_chat, lane_named, lane_of, type BoardNews, type Joined } from '../shared/board_news'
import { member_chat } from '../shared/board_member'
import type { Entry } from './chat_thread'

export { lane_chat, lane_named, lane_of, type Joined }

// One chat as the list of chats shows it. It is chosen by its lane: the name of its agent here,
// else the id of the agent that began it.
export type Room = {
  readonly lane: string
  // Its agent on the board now; none once all its agents have left.
  readonly here: string | null
  // The agents heard in it, oldest first, and the one here.
  readonly names: readonly string[]
  // Its latest words, and when they were said.
  readonly last: string | null
  readonly at_ms: number | null
  readonly unread: number
}

// Every chat of the board: those with an agent here, in the order those agents joined, then
// those whose agents have all left, latest first.
export function chat_rooms(entries: readonly Entry[], joined: Joined, reads: Reads): Room[] {
  const unread = lanes_unread(entries, reads)
  const heard = new Map<string, { names: string[]; last: Entry | null }>()

  for (const who of joined) heard.set(who.label, { names: [], last: null })

  for (const entry of entries) {
    if (entry.lane === null) continue

    const room = heard.get(entry.lane) ?? { names: [], last: null }
    const name =
      entry.type === 'answer'
        ? entry.author
        : entry.type === 'asked'
          ? entry.visiting
            ? entry.to
            : entry.by
          : null

    if (name !== undefined && name !== null && !room.names.includes(name)) room.names.push(name)

    heard.set(entry.lane, { names: room.names, last: entry })
  }

  const here = new Set(joined.map((who) => who.label))
  const rooms = [...heard].map(([lane, { names, last }]): Room => {
    const present = here.has(lane) ? lane : null
    return {
      lane,
      here: present,
      names: present === null || names.includes(present) ? names : [...names, present],
      last: last === null ? null : entry_words(last),
      at_ms: last?.at_ms ?? null,
      unread: unread.get(lane) ?? 0,
    }
  })
  const earlier = rooms
    .filter((room) => room.here === null)
    .sort((a, b) => (b.at_ms ?? 0) - (a.at_ms ?? 0))
  const listed = [...rooms.filter((room) => room.here !== null), ...earlier]
  assert(new Set(listed.map((room) => room.lane)).size === listed.length, 'one room a chat')
  return listed
}

// A line's words as one plain line, for the list of chats.
function entry_words(entry: Entry): string | null {
  const line = (entry.text ?? '')
    .split('\n')
    .map((part) => part.replace(/^[#>*\-\s]+|[*_`]/gu, '').trim())
    .find((part) => part !== '')
  return line === undefined ? null : line.replace(/^@\S+\s*/u, '')
}

// The names a board's agents are drawn by, for their colours and creatures: the agents here in
// the order they joined, then those that have left. An agent keeps its place while it is here,
// and those heard in a chat before the agent carrying it on came keep theirs just ahead of it, so
// the chat's earlier lines keep their colour.
export function chat_named(joined: Joined, rooms: readonly Room[]): string[] {
  const here = joined.map((who) => who.label)
  const named: string[] = []
  const name = (one: string) => named.includes(one) || named.push(one)

  for (const who of joined) {
    const carried = who.chat === undefined ? undefined : rooms.find((r) => r.lane === who.label)

    for (const one of carried?.names ?? []) if (!here.includes(one)) name(one)

    name(who.label)
  }

  for (const room of rooms) for (const one of room.names) name(one)

  assert(named.length >= joined.length, 'every agent here is drawn')
  return named
}

// The lane on screen: the one chosen, or the chat it was carried on into, while it is one of the
// board's chats, else the first. None on a board with one chat.
export function lane_open(
  rooms: readonly Room[],
  joined: Joined,
  chosen: string | null,
): string | null {
  if (rooms.length < 2) return null

  const carried = joined.find((who) => member_chat(who) === chosen)?.label ?? chosen
  return rooms.some((room) => room.lane === carried) ? carried : rooms[0]!.lane
}

// The chat on screen, on a board with any.
export const room_open = (rooms: readonly Room[], lane: string | null): Room | null =>
  lane === null
    ? (rooms.length === 1 ? rooms[0]! : null)
    : (rooms.find((room) => room.lane === lane) ?? null)

// The answers this device has seen: a count of the board's answers for the whole board, and
// a later one for each chat that has been on screen since. A device keeps each chat's mark by
// the chat's id, which never changes, and reads it by the chat's lane, whose name passes from
// its agent to that id when the agent leaves: kept by the name, what had been read was news
// again once the agent was gone.
export type Reads = {
  readonly all: number | null
  readonly lanes: Readonly<Record<string, number>>
}

export const reads_none: Reads = { all: null, lanes: {} }

// What a board's first reading, or the chat being on screen, leaves seen. The first time,
// what is there is history. After that only the chat on screen is seen as answers arrive.
export function reads_advanced(
  reads: Reads,
  answers_count: number,
  viewing: boolean,
  chat: string | null,
): Reads {
  assert(Number.isSafeInteger(answers_count) && answers_count >= 0, 'answers are counted')

  if (reads.all === null) return { all: answers_count, lanes: {} }

  if (!viewing) return reads

  if (chat === null) return reads.all < answers_count ? { ...reads, all: answers_count } : reads

  if ((reads.lanes[chat] ?? 0) >= answers_count) return reads

  return { ...reads, lanes: { ...reads.lanes, [chat]: answers_count } }
}

// The marks of a device as it keeps them, by chat. Until 2026-12-09 they were kept by lane,
// which for a chat with its agent here is the agent's name: each mark under the name of an agent
// here moves to that agent's chat, so it outlasts the agent. Unchanged when none does.
export function reads_by_chat(reads: Reads, joined: Joined): Reads {
  const lanes: Record<string, number> = {}

  for (const [key, mark] of Object.entries(reads.lanes)) {
    const chat = lane_chat(joined, key)
    lanes[chat] = Math.max(lanes[chat] ?? 0, mark)
  }

  const moved = Object.keys(reads.lanes).some((key) => !(key in lanes))
  assert(Object.keys(lanes).length <= Object.keys(reads.lanes).length, 'marks only merge')
  return moved ? { ...reads, lanes } : reads
}

// The marks kept by chat as the chat reads them, by lane: a chat's under its agent here.
export function reads_by_lane(reads: Reads, joined: Joined): Reads {
  const lanes: Record<string, number> = {}

  for (const [chat, mark] of Object.entries(reads.lanes)) {
    const lane = lane_named(joined, chat)
    lanes[lane] = Math.max(lanes[lane] ?? 0, mark)
  }

  return { ...reads, lanes }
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
// boards, from the marks as the device keeps them, by chat, as the news names chats. A board
// this device has never read holds history, not news.
export function news_unread(news: BoardNews, reads: Reads): number {
  if (reads.all === null) return 0

  const unread = news.filter(([seq, lane]) => seq > read_mark(reads, lane)).length
  assert(unread <= news.length, 'only the answers sent are counted')
  return unread
}

// The words as they are sent from a lane: for its agent here, unless they already name one.
export function lane_addressed(text: string, agents: readonly string[], lane: string | null) {
  if (lane === null || !agents.includes(lane) || addressed_to(text, agents) !== null) return text

  return `@${lane} ${text}`
}

// The words as they are read in a lane: without the name of the chat's agent that sent them there.
export function lane_words(text: string, names: readonly string[], lane_names: readonly string[]) {
  const named = addressed_to(text, names)

  if (named === null || !lane_names.includes(named)) return text

  return address_set(text, names, null)
}
