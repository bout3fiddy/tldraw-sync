// The latest route: what the boards have answered lately and which were touched last, what each
// agent is doing and what the person asked of each board (board_asks.ts), for the screen a
// person starts from. It reads what is in memory and writes nothing.

import { agents_shown_max } from '../shared/addressed'
import { assert } from '../shared/assert'
import { board_about } from '../shared/board_about'
import { agents_now_merge, board_agents_now, type AgentNow } from '../shared/board_agents_now'
import { asks_merge, board_asks, type Ask } from '../shared/board_asks'
import {
  board_latest,
  board_touched,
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

// A request opens at most this many closed boards: reading one whole takes a moment, and the
// screen asks again in a few seconds.
export const latest_opens_max = 2

// Boards that did not open when tried, a damaged one: not tried again at every request, which
// would keep the boards after it from ever being opened. Bounded by the boards ever listed
// since the start, which a restart forgets.
const unopened = new Set<string>()

// After a restart no board is open, and the screen a person starts from would say nothing had
// been done. So each request opens a few of the closed boards, and the screen, which asks
// again and again, has them all within seconds. Every listed board has a place in memory
// (board_registry.ts). One that does not open is placed by when it was made.
export function latest_response(registry: BoardRegistry): Response {
  const entries: LatestEntry[] = []
  const boards: LatestBoard[] = []
  const about = boards_about(registry.list().map((one) => one.id))
  const agents: AgentNow[] = []
  const asks: Ask[] = []
  const now_ms = registry.now_ms()
  let opens = 0
  assert(registry.list().length <= board_sessions_count_max, 'sessions are bounded')

  for (const { id, created_at_ms } of registry.list()) {
    let board = registry.board_open(id)

    if (board === null && opens < latest_opens_max && !unopened.has(id)) {
      const lookup = registry.board(id)
      board = lookup.kind === 'board' ? lookup.board : null
      opens += 1

      if (board === null) unopened.add(id)
    }

    const { events, messages } = board?.events.chat() ?? { events: [], messages: [] }
    const members = registry.members(id).slice(0, agents_shown_max)
    const persons = events.filter((event) => event.asked === undefined)
    const said = board_latest(id, persons, messages, members)
    assert(board === null || board.session === id, 'answers are read from their own board only')
    entries.push(...said)
    const present = (member: string) => registry.listening(id, member)
    agents.push(...board_agents_now(id, members, present, events))
    asks.push(...board_asks(id, events, members, now_ms))
    const told = board_about(about.get(id) ?? '', board?.page_names() ?? [])
    boards.push({ id, at_ms: board_touched(created_at_ms, persons, said), told })
  }

  const latest = latest_merge(entries, boards)
  assert(latest.boards.length === registry.list().length, 'every listed board has its place')
  assert(opens <= latest_opens_max, 'a request opens few boards')
  assert(asks.every((ask) => registry.find(ask.board) !== null), 'asks are of listed boards')
  return json_no_store({ ...latest, agents: agents_now_merge(agents), asks: asks_merge(asks) })
}
