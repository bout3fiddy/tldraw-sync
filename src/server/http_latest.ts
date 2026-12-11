// The latest route: what the boards have answered lately and which were touched last, what each
// agent is doing and what the person asked of each board (board_asks.ts), for the screen a
// person starts from. It reads what the registry sums up of each board (board_summary.ts).

import { agents_shown_max } from '../shared/addressed'
import { assert } from '../shared/assert'
import { board_about } from '../shared/board_about'
import { agents_now_merge, board_agents_now, type AgentNow } from '../shared/board_agents_now'
import {
  ask_days_count,
  ask_shown,
  asks_by_day_of,
  asks_merge,
  type Ask,
  type AskDays,
} from '../shared/board_asks'
import {
  latest_merge,
  path_latest,
  type LatestBoardTold as LatestBoard,
  type LatestEntry,
} from '../shared/board_latest'
import { board_sessions_count_max } from '../shared/constants'
import type { BoardRegistry } from './board_registry'
import { json_error } from './http_body'
import { boards_about } from './http_settings'
import { json_no_store } from './http_sessions'

export function latest_route(request: Request, registry: BoardRegistry): Response {
  assert(new URL(request.url).pathname === path_latest, 'only the latest route comes here')

  if (request.method !== 'GET') return json_error(405, 'wrong_method', 'Use GET to read this.')

  return latest_response(registry)
}

// A request reads at most this many closed boards not read since the start: reading one whole
// takes a moment, and the screen asks again in a few seconds.
export const latest_opens_max = 2

// Boards that did not open when tried, a damaged one: not tried again at every request, which
// would keep the boards after it from ever being read. Bounded by the boards ever listed since
// the start, which a restart forgets.
const unopened = new Set<string>()

// Each board is told of as the registry sums it up (board_summary.ts): an open one as it is now,
// a closed one as it was when it closed, which is as it is now. After a restart no board has
// been read, and the screen a person starts from would say nothing had been done. So each
// request reads a few of them, opening each and closing it again, and the screen, which asks
// again and again, has them all within seconds. One that does not open is placed by when it was
// made.
export function latest_response(registry: BoardRegistry): Response {
  const entries: LatestEntry[] = []
  const boards: LatestBoard[] = []
  const about = boards_about(registry.list().map((one) => one.id))
  const agents: AgentNow[] = []
  const asks: Ask[] = []
  const days: AskDays[] = []
  const now_ms = registry.now_ms()
  const starts_ms = day_starts(now_ms)
  let opens = 0
  assert(registry.list().length <= board_sessions_count_max, 'sessions are bounded')

  for (const { id, created_at_ms } of registry.list()) {
    let summary = registry.summary(id)

    if (summary === null && opens < latest_opens_max && !unopened.has(id)) {
      summary = registry.summary_read(id)
      opens += 1

      if (summary === null) unopened.add(id)
    }

    const present = (member: string) => registry.listening(id, member)
    const members = registry.members(id).slice(0, agents_shown_max)
    entries.push(...(summary?.entries ?? []))
    agents.push(...(summary?.agents ?? board_agents_now(id, members, present, [])))
    asks.push(...(summary?.asks ?? []).filter((ask) => ask_shown(ask, now_ms)))
    const counted = asks_by_day_of(summary?.asked_ms ?? [], starts_ms)

    if (counted.some((n) => n > 0)) days.push({ board: id, days: counted })

    const told = board_about(about.get(id) ?? '', summary?.page_names ?? [])
    boards.push({ id, at_ms: summary?.touched_ms ?? created_at_ms, told })
  }

  const latest = latest_merge(entries, boards)
  assert(latest.boards.length === registry.list().length, 'every listed board has its place')
  assert(opens <= latest_opens_max, 'a request opens few boards')
  assert(asks.every((ask) => registry.find(ask.board) !== null), 'asks are of listed boards')
  const shown = agents.filter((agent) => registry.listening(agent.board, agent.id))
  const work = { agents: agents_now_merge(shown), asks: asks_merge(asks), days }
  return json_no_store({ ...latest, ...work })
}

// Where each of the last two weeks' days begins, and the next day, by this computer's clock,
// which is the person's own.
export function day_starts(now_ms: number): number[] {
  assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'days are counted from now')
  const today = new Date(now_ms)
  const day = (back: number) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - back).getTime()
  const starts = Array.from({ length: ask_days_count + 1 }, (_, i) => day(ask_days_count - 1 - i))
  assert(starts[ask_days_count - 1]! <= now_ms && now_ms < starts[ask_days_count]!, 'today is last')
  return starts
}
