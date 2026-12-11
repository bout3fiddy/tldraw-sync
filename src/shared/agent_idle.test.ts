import { describe, expect, test } from 'bun:test'
import {
  agent_activity,
  idle_decide,
  idle_policy_default,
  idle_verdict_for,
  idle_verdict_valid,
  type AgentActivity,
  type IdleVerdict,
} from './agent_idle'

const board_a = '1111111111111111'
const board_b = '2222222222222222'
const m1 = { id: 'm-1111111111111111-1', label: 'Finch' }
const m2 = { id: 'm-2222222222222222-1', label: 'Alder' }

const base_verdict = (over: Partial<IdleVerdict> = {}): IdleVerdict => ({
  board_open: false,
  busy: false,
  unread: false,
  unread_at_ms: 0,
  last_active_ms: 1000,
  rank: 6,
  total: 6,
  warm: false,
  kept: false,
  ...over,
})

describe('agent_activity', () => {
  test('derives last activity from join time, events, and messages', () => {
    const a = agent_activity({
      board: board_a,
      member: m1,
      joined_ms: 1000,
      viewers: 0,
      events: [{ state: 'updated', created_at_ms: 1500, answered_at_ms: 2000, claim: m1 }],
      messages: [{ created_at_ms: 2500, author: m1 }],
      read_seq: null,
    })
    expect(a.last_active_ms).toBe(2500)
    expect(a.busy).toBe(false)
    expect(a.board_open).toBe(false)
    expect(a.unread).toBe(false)
  })

  test('detects busy working requests, unanswered questions, viewers, and unread answers', () => {
    const a = agent_activity({
      board: board_a,
      member: m1,
      joined_ms: 1000,
      viewers: 1,
      events: [
        {
          state: 'updated',
          created_at_ms: 1200,
          answered_at_ms: 1500,
          answer_seq: 4,
          claim: m1,
        },
        {
          state: 'working',
          created_at_ms: 2000,
          claim: m1,
          question: {},
        },
      ],
      messages: [],
      read_seq: 3,
    })
    expect(a.board_open).toBe(true)
    expect(a.busy).toBe(true)
    expect(a.unread).toBe(true)
    expect(a.unread_at_ms).toBe(1500)
  })

  test('marks answers read when read_seq reaches latest answer_seq', () => {
    const a = agent_activity({
      board: board_a,
      member: m1,
      joined_ms: 1000,
      viewers: 0,
      events: [
        { state: 'updated', created_at_ms: 1200, answered_at_ms: 1500, answer_seq: 4, claim: m1 },
      ],
      messages: [],
      read_seq: 4,
    })
    expect(a.unread).toBe(false)
    expect(a.unread_at_ms).toBe(0)
  })
})

describe('idle_verdict_for', () => {
  test('ranks listening agents newest first and marks warm and kept floors', () => {
    const all: AgentActivity[] = [1, 2, 3, 4, 5, 6].map((n) => ({
      board: board_a,
      member: `m-1111111111111111-${n}`,
      last_active_ms: n * 1000,
      board_open: false,
      busy: false,
      unread: false,
      unread_at_ms: 0,
    }))
    const newest = idle_verdict_for(all, board_a, 'm-1111111111111111-6', 3, 5)!
    const fourth = idle_verdict_for(all, board_a, 'm-1111111111111111-3', 3, 5)!
    const oldest = idle_verdict_for(all, board_a, 'm-1111111111111111-1', 3, 5)!
    expect(idle_verdict_valid(newest)).toBe(true)
    expect(newest).toMatchObject({ rank: 1, total: 6, warm: true, kept: true })
    expect(fourth).toMatchObject({ rank: 4, total: 6, warm: false, kept: true })
    expect(oldest).toMatchObject({ rank: 6, total: 6, warm: false, kept: false })
    expect(idle_verdict_for(all, board_b, m2.id)).toBeNull()
  })
})

describe('idle_decide', () => {
  const now_ms = 10_000_000_000
  const base = {
    now_ms,
    idle_ms: idle_policy_default.hibernate_idle_ms,
    local_busy: false,
    live_jobs: false,
    has_thinker: true,
    can_resume: true,
    verdict: base_verdict(),
  }

  test('hibernates past threshold when unblocked and outside warm floor', () => {
    expect(idle_decide(base)).toBe('hibernate')
    expect(idle_decide({ ...base, idle_ms: idle_policy_default.hibernate_idle_ms - 1 })).toBe(
      'keep',
    )
  })

  test('respects every safety veto before hibernating', () => {
    expect(idle_decide({ ...base, local_busy: true })).toBe('keep')
    expect(idle_decide({ ...base, live_jobs: true })).toBe('keep')
    expect(idle_decide({ ...base, can_resume: false })).toBe('keep')
    expect(idle_decide({ ...base, has_thinker: false })).toBe('keep')
    expect(idle_decide({ ...base, verdict: null })).toBe('keep')
    expect(idle_decide({ ...base, verdict: base_verdict({ board_open: true }) })).toBe('keep')
    expect(idle_decide({ ...base, verdict: base_verdict({ busy: true }) })).toBe('keep')
    expect(idle_decide({ ...base, verdict: base_verdict({ warm: true }) })).toBe('keep')
  })

  test('holds fresh unread answers warm, then allows hibernation without retiring', () => {
    const fresh = base_verdict({ unread: true, unread_at_ms: now_ms - 30 * 60_000 })
    expect(idle_decide({ ...base, verdict: fresh })).toBe('keep')

    const older = base_verdict({ unread: true, unread_at_ms: now_ms - 3 * 60 * 60_000 })
    expect(idle_decide({ ...base, verdict: older })).toBe('hibernate')

    // Even past retire_idle_ms, an unread answer younger than 7 days blocks retirement.
    const unread_retire = {
      ...base,
      has_thinker: false,
      idle_ms: idle_policy_default.retire_idle_ms + 1000,
      verdict: older,
    }
    expect(idle_decide(unread_retire)).toBe('keep')
  })

  test('retires past retire threshold only outside keep floor and with no vetoes', () => {
    const dormant = {
      ...base,
      has_thinker: false,
      idle_ms: idle_policy_default.retire_idle_ms,
    }
    expect(idle_decide(dormant)).toBe('retire')
    expect(idle_decide({ ...dormant, verdict: base_verdict({ kept: true }) })).toBe('keep')
    expect(idle_decide({ ...dormant, verdict: base_verdict({ board_open: true }) })).toBe('keep')
    expect(idle_decide({ ...dormant, live_jobs: true })).toBe('keep')
    expect(idle_decide({ ...dormant, local_busy: true })).toBe('keep')
  })

  test('validates untrusted verdict objects safely', () => {
    expect(idle_verdict_valid(null)).toBe(false)
    expect(idle_verdict_valid(undefined)).toBe(false)
    expect(idle_verdict_valid({ ...base_verdict(), rank: 0 })).toBe(false)
    expect(idle_verdict_valid({ ...base_verdict(), rank: 7, total: 6 })).toBe(false)
    expect(idle_verdict_valid(base_verdict())).toBe(true)
  })
})
