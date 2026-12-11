// Server-side idle verdict for one authenticated board agent: ranks every listening agent across
// all boards by recency and reports whether this board is open, busy, or has unread answers.

import {
  agent_activity,
  idle_verdict_for,
  idle_verdict_valid,
  kept_agents_min,
  warm_agents_min,
  type AgentActivity,
} from '../shared/agent_idle'
import { assert } from '../shared/assert'
import { member_chat, member_id_valid } from '../shared/board_member'
import { board_id_pattern } from '../shared/board_session'
import { board_sessions_count_max } from '../shared/constants'
import type { BoardRegistry } from './board_registry'
import { json_error } from './http_body'
import { json_no_store } from './http_sessions'

const floor_max = 64

// Optional bounded floor overrides for deterministic tests; invalid values fall back to defaults.
function floor_read(raw: string | undefined, fallback: number): number {
  assert(fallback >= 0 && fallback <= floor_max, 'default floor is within bounds')

  if (raw === undefined || !/^\d{1,2}$/.test(raw)) return fallback

  const parsed = Number(raw)
  assert(Number.isInteger(parsed), 'parsed floor is an integer')
  return parsed <= floor_max ? parsed : fallback
}

// Compute the idle verdict for one listening member from in-memory boards, listeners, and reads.
export function idle_verdict_route(
  registry: BoardRegistry,
  session: string,
  member_id: string,
  floors?: { readonly warm_min?: number; readonly kept_min?: number },
): Response {
  assert(board_id_pattern.test(session), 'idle check names one board')
  assert(member_id_valid(member_id), 'idle check names one member')

  const warm_env = floor_read(process.env.TLDRAW_SYNC_WARM_AGENTS, warm_agents_min)
  const kept_env = floor_read(process.env.TLDRAW_SYNC_KEPT_AGENTS, kept_agents_min)
  const warm_min = floors?.warm_min ?? warm_env
  const kept_min = Math.max(warm_min, floors?.kept_min ?? kept_env)
  const follow = registry.follow.read()
  const track_reads = follow.version > 0
  const all: AgentActivity[] = []
  const sessions = registry.list()
  assert(sessions.length <= board_sessions_count_max, 'sessions are bounded')

  for (const listed of sessions) {
    const members = registry.members(listed.id)
    const active = members.filter((m) => registry.listening(listed.id, m.id))

    if (active.length === 0) continue

    const board = registry.board_open(listed.id)
    const viewers = board?.viewers_count() ?? 0
    const { events, messages } = board?.events.chat() ?? { events: [], messages: [] }
    const reads = track_reads ? follow.reads[listed.id] : undefined

    for (const member of active) {
      const lane = member_chat(member)
      const read_seq = !track_reads
        ? null
        : Math.max(reads?.all ?? 0, reads?.lanes[lane] ?? 0)
      all.push(
        agent_activity({
          board: listed.id,
          member,
          joined_ms: registry.listener_since_ms(listed.id, member.id),
          viewers,
          events,
          messages,
          read_seq,
        }),
      )
    }
  }

  const verdict = idle_verdict_for(all, session, member_id, warm_min, kept_min)

  if (verdict === null) {
    return json_error(409, 'not_listening', 'This agent is not currently listening on the board.')
  }

  assert(idle_verdict_valid(verdict), 'idle verdict matches its wire contract')
  return json_no_store(verdict)
}
