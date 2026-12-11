// What Home shows of one board (http_latest.ts), and what the list of boards counts as its news
// (http_sessions.ts): read from the board while it is open, and kept by the registry when it
// closes, so that neither opens a board to show it. What a board holds changes only while it is
// open, and so does who its agents are: what was read as it closed stays true until it opens
// again. Only the clock and who is listening move on, and those are applied as it is read.
//
// A few lines of each kind, whatever the board holds: tens of kilobytes at the most.

import { agents_shown_max } from '../shared/addressed'
import { assert } from '../shared/assert'
import { board_agents_now, type AgentNow } from '../shared/board_agents_now'
import {
  ask_days_count,
  ask_times,
  asks_kept_max,
  asks_max,
  asks_merge,
  board_asks,
  type Ask,
} from '../shared/board_asks'
import {
  board_latest,
  board_touched,
  latest_board_entries_max,
  type LatestEntry,
} from '../shared/board_latest'
import type { BoardMember } from '../shared/board_member'
import { board_news, type BoardNews } from '../shared/board_news'
import type { BoardSession } from '../shared/board_session'
import { events_count_max } from '../shared/whiteboard'
import type { Board } from './board'

export type BoardSummary = {
  readonly entries: readonly LatestEntry[]
  readonly news: BoardNews
  readonly touched_ms: number

  // Every agent of the board, as if it were there: Home tells only of those listening.
  readonly agents: readonly AgentNow[]

  // The asks Home could tell of now, the newest first, as many as it sends of all the boards;
  // and when each ask was sent, within the days Home counts them by.
  readonly asks: readonly Ask[]
  readonly asked_ms: readonly number[]
  readonly page_names: readonly string[]
}

// The days Home counts asks by, and one more, so that no clock's zone or change of hour leaves
// out an ask of the first of them.
const asked_kept_ms = (ask_days_count + 1) * 24 * 3_600_000

export function board_summary(
  board: Board,
  session: BoardSession,
  members: readonly BoardMember[],
  now_ms: number,
): BoardSummary {
  assert(board.session === session.id, 'a board is summed up under its own id')
  assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'a board is summed up at a time')
  const joined = members.slice(0, agents_shown_max)
  const { events, messages } = board.events.chat()
  const kept = board.events.asks_kept()
  const persons = events.filter((event) => event.asked === undefined)
  const entries = board_latest(session.id, persons, messages, joined)
  const summary: BoardSummary = {
    entries,
    news: board_news(persons, messages, joined),
    touched_ms: board_touched(session.created_at_ms, persons, entries),
    agents: board_agents_now(session.id, joined, () => true, events),
    asks: asks_merge(board_asks(session.id, events, kept, joined, now_ms)),
    asked_ms: ask_times(events, kept).filter((at_ms) => now_ms - at_ms <= asked_kept_ms),
    page_names: board.page_names(),
  }
  assert(summary.entries.length <= latest_board_entries_max, 'a board tells its latest only')
  assert(summary.agents.length <= joined.length, 'only the agents of the board are told of')
  assert(summary.asks.length <= asks_max, 'a board keeps the asks Home could send')
  assert(summary.asked_ms.length <= events_count_max + asks_kept_max, 'each ask is timed once')
  return summary
}
