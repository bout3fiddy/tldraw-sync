// Pure idle lifecycle policy for board agents: helper shedding, thinker hibernation, and safe
// retirement. No clock or process state lives here: callers pass measurements and timestamps in,
// and get back a deterministic verdict and action.

import { assert } from './assert'
import { member_chat, member_id_valid, type BoardMember } from './board_member'
import { board_id_pattern } from './board_session'

// Default backend idle thresholds (all invisible to the person on the board).
export const hearer_idle_ms_default = 5 * 60_000
export const helper_idle_ms_default = 10 * 60_000
export const hibernate_idle_ms_default = 30 * 60_000
export const unread_warm_ms_default = 2 * 60 * 60_000
export const retire_idle_ms_default = 48 * 60 * 60_000
export const unread_stale_ms_default = 7 * 24 * 60 * 60_000
export const daemon_gone_ms_default = 5 * 60_000
export const idle_tick_ms_default = 60_000

// Warm and keep floors across all boards so not everything dies after a quiet stretch.
export const warm_agents_min = 3
export const kept_agents_min = 5

export type IdlePolicy = {
  readonly helper_idle_ms: number
  readonly hibernate_idle_ms: number
  readonly unread_warm_ms: number
  readonly retire_idle_ms: number
  readonly unread_stale_ms: number
}

export const idle_policy_default: IdlePolicy = {
  helper_idle_ms: helper_idle_ms_default,
  hibernate_idle_ms: hibernate_idle_ms_default,
  unread_warm_ms: unread_warm_ms_default,
  retire_idle_ms: retire_idle_ms_default,
  unread_stale_ms: unread_stale_ms_default,
}

// One listening agent as the server summarizes it for recency ranking and safety checks.
export type AgentActivity = {
  readonly board: string
  readonly member: string
  readonly last_active_ms: number
  readonly board_open: boolean
  readonly busy: boolean
  readonly unread: boolean
  readonly unread_at_ms: number
}

// What the server tells one agent about its standing across all boards.
export type IdleVerdict = {
  readonly board_open: boolean
  readonly busy: boolean
  readonly unread: boolean
  readonly unread_at_ms: number
  readonly last_active_ms: number
  readonly rank: number
  readonly total: number
  readonly warm: boolean
  readonly kept: boolean
}

export type IdleEvent = {
  readonly state: string
  readonly created_at_ms: number
  readonly answered_at_ms?: number | null
  readonly answer_seq?: number
  readonly unpolled?: boolean
  readonly claim?: { readonly id: string; readonly label?: string; readonly chat?: string }
  readonly question?: { readonly chosen?: number }
}

export type IdleMessage = {
  readonly created_at_ms: number
  readonly author?: { readonly id: string }
}

// Derive one agent's activity and safety flags directly from its board's events, messages,
// connected viewers, and read marks.
export function agent_activity(input: {
  readonly board: string
  readonly member: BoardMember
  readonly joined_ms: number
  readonly viewers: number
  readonly events: readonly IdleEvent[]
  readonly messages: readonly IdleMessage[]
  readonly read_seq: number | null
}): AgentActivity {
  assert(board_id_pattern.test(input.board), 'activity belongs to one board')
  assert(member_id_valid(input.member.id), 'activity belongs to one member')
  assert(Number.isSafeInteger(input.joined_ms) && input.joined_ms >= 0, 'join time is valid')
  assert(Number.isSafeInteger(input.viewers) && input.viewers >= 0, 'viewer count is valid')

  const lane = member_chat(input.member)
  let last_active_ms = input.joined_ms
  let busy = false
  let unread_seq = 0
  let unread_at_ms = 0

  for (const event of input.events) {
    const holder = event.unpolled ? null : (event.claim?.id ?? 'initial')

    if (holder === input.member.id) {
      const touched = Math.max(event.created_at_ms, event.answered_at_ms ?? 0)
      if (touched > last_active_ms) last_active_ms = touched
      const open_question = event.question !== undefined && event.question.chosen === undefined
      if (event.state === 'working' || event.state === 'received' || open_question) busy = true
    }

    const claim = event.claim
    const event_lane = claim === undefined ? null : (claim.chat ?? claim.id)

    if (event_lane === lane && event.answer_seq !== undefined && event.answer_seq > unread_seq) {
      unread_seq = event.answer_seq
      unread_at_ms = event.answered_at_ms ?? event.created_at_ms
    }
  }

  for (const message of input.messages) {
    if (message.author?.id === input.member.id && message.created_at_ms > last_active_ms) {
      last_active_ms = message.created_at_ms
    }
  }

  const unread = input.read_seq !== null && unread_seq > input.read_seq
  return {
    board: input.board,
    member: input.member.id,
    last_active_ms,
    board_open: input.viewers > 0,
    busy,
    unread,
    unread_at_ms: unread ? unread_at_ms : 0,
  }
}

// Rank all listening agents across boards, newest first, and return one agent's verdict.
export function idle_verdict_for(
  all: readonly AgentActivity[],
  board: string,
  member: string,
  warm_min = warm_agents_min,
  kept_min = kept_agents_min,
): IdleVerdict | null {
  assert(board_id_pattern.test(board), 'verdict asks for one board')
  assert(member_id_valid(member), 'verdict asks for one member')
  assert(warm_min >= 0 && kept_min >= warm_min, 'keep floor covers the warm floor')

  const ordered = [...all].sort(
    (a, b) =>
      b.last_active_ms - a.last_active_ms ||
      a.board.localeCompare(b.board) ||
      a.member.localeCompare(b.member),
  )
  const index = ordered.findIndex((one) => one.board === board && one.member === member)

  if (index < 0) return null

  const found = ordered[index]!
  const rank = index + 1
  assert(rank >= 1 && rank <= ordered.length, 'rank lies within all listening agents')
  return {
    board_open: found.board_open,
    busy: found.busy,
    unread: found.unread,
    unread_at_ms: found.unread_at_ms,
    last_active_ms: found.last_active_ms,
    rank,
    total: ordered.length,
    warm: rank <= warm_min,
    kept: rank <= kept_min,
  }
}

export function idle_verdict_valid(value: unknown): value is IdleVerdict {
  const v = value as Partial<IdleVerdict> | null
  const ok =
    !!v &&
    typeof v === 'object' &&
    typeof v.board_open === 'boolean' &&
    typeof v.busy === 'boolean' &&
    typeof v.unread === 'boolean' &&
    Number.isSafeInteger(v.unread_at_ms) &&
    v.unread_at_ms! >= 0 &&
    Number.isSafeInteger(v.last_active_ms) &&
    v.last_active_ms! >= 0 &&
    Number.isSafeInteger(v.rank) &&
    v.rank! >= 1 &&
    Number.isSafeInteger(v.total) &&
    v.total! >= v.rank! &&
    typeof v.warm === 'boolean' &&
    typeof v.kept === 'boolean'
  assert(!ok || (v!.rank! <= v!.total! && v!.last_active_ms! >= 0), 'valid verdicts are consistent')
  return ok
}

export type IdleHostState = {
  readonly now_ms: number
  readonly idle_ms: number
  readonly local_busy: boolean
  readonly live_jobs: boolean
  readonly has_thinker: boolean
  readonly can_resume: boolean
  readonly verdict: IdleVerdict | null
}

export type IdleDecision = 'keep' | 'hibernate' | 'retire'

// Decide whether a locally idle agent should stay as is, hibernate its thinker, or retire.
export function idle_decide(
  state: IdleHostState,
  policy: IdlePolicy = idle_policy_default,
): IdleDecision {
  assert(Number.isSafeInteger(state.now_ms) && state.now_ms >= 0, 'now is a valid timestamp')
  assert(state.idle_ms >= 0, 'idle duration is non-negative')

  if (state.local_busy || state.live_jobs || state.verdict === null) return 'keep'

  const { verdict } = state

  if (verdict.board_open || verdict.busy) return 'keep'

  const unread_age_ms =
    verdict.unread && verdict.unread_at_ms > 0
      ? Math.max(0, state.now_ms - verdict.unread_at_ms)
      : 0
  const unread_blocks_retire = verdict.unread && unread_age_ms < policy.unread_stale_ms

  if (state.idle_ms >= policy.retire_idle_ms && !verdict.kept && !unread_blocks_retire) {
    return 'retire'
  }

  const unread_blocks_sleep = verdict.unread && unread_age_ms < policy.unread_warm_ms

  if (
    state.has_thinker &&
    state.can_resume &&
    state.idle_ms >= policy.hibernate_idle_ms &&
    !verdict.warm &&
    !unread_blocks_sleep
  ) {
    return 'hibernate'
  }

  return 'keep'
}
