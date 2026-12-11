import { expect, test } from 'bun:test'
import {
  days_left_label,
  due_label,
  due_tone,
  todo_skip_mute_ms,
  todo_suggest_ttl_ms,
  todos_add,
  todos_board_mute,
  todos_delete,
  todos_empty,
  todos_keep,
  todos_prune_expired,
  todos_skip,
  todos_sort_open,
  todos_state_valid,
  todos_suggest,
  todos_update,
} from './todos'

const t0 = Date.UTC(2026, 11, 11, 12, 0, 0)
const b1 = '1111111111111111'
const b2 = '2222222222222222'
const b3 = '3333333333333333'
const b4 = '4444444444444444'
const p1 = 'aaaaaaaaaaaaaaaa'
const id = (group: number, n: number) =>
  `0000000${group}-0000-0000-0000-00000000000${n}`
const ev = (n: number) => `aaaaaaaa-0000-0000-0000-00000000000${n}`

test('anti-flood gate 2a & 2b: enforces 1 per turn and 2 per board with replace', () => {
  let state = todos_empty()
  const s1 = todos_suggest(
    state,
    { id: id(1, 1), title: 'First', board: b1, project: p1, who: 'Sage', event: ev(1) },
    t0,
  )
  expect(s1.ok).toBe(true)
  state = s1.ok ? s1.state : state

  const dup = todos_suggest(
    state,
    { id: id(1, 2), title: 'Same turn', board: b1, project: p1, who: 'Sage', event: ev(1) },
    t0,
  )
  expect(dup.ok).toBe(false)
  if (!dup.ok) expect(dup.code).toBe('turn_limit')

  const s2 = todos_suggest(
    state,
    { id: id(1, 3), title: 'Second', board: b1, project: p1, who: 'Sage', event: ev(2) },
    t0,
  )
  expect(s2.ok).toBe(true)
  state = s2.ok ? s2.state : state

  const full = todos_suggest(
    state,
    { id: id(1, 4), title: 'Third', board: b1, project: p1, who: 'Sage', event: ev(3) },
    t0,
  )
  expect(full.ok).toBe(false)
  if (!full.ok) {
    expect(full.code).toBe('board_slots_full')
    expect(full.existing?.length).toBe(2)
  }

  const swapped = todos_suggest(
    state,
    {
      id: id(1, 4),
      title: 'Swapped in',
      board: b1,
      project: p1,
      who: 'Sage',
      event: ev(3),
      replace: id(1, 1),
    },
    t0,
  )
  expect(swapped.ok).toBe(true)
  expect(todos_state_valid(swapped.ok ? swapped.state : state)).toBe(true)
})

test('anti-flood gate 2c: enforces 6 pending suggestions across Home', () => {
  let state = todos_empty()
  for (const [idx, b] of [
    [1, b1],
    [2, b1],
    [3, b2],
    [4, b2],
    [5, b3],
    [6, b3],
  ] as const) {
    const r = todos_suggest(
      state,
      { id: id(1, idx), title: `Item ${idx}`, board: b, who: 'Flint' },
      t0,
    )
    expect(r.ok).toBe(true)
    if (r.ok) state = r.state
  }
  const full = todos_suggest(
    state,
    { id: id(1, 9), title: 'Seventh', board: b4, who: 'Wren' },
    t0,
  )
  expect(full.ok).toBe(false)
  if (!full.ok) expect(full.code).toBe('home_slots_full')
  expect(todos_state_valid(state)).toBe(true)
})

test('anti-flood gate 3 & 4: dedupe by key, 30-day cool-off on skip, and 7-day auto-clear', () => {
  let state = todos_empty()
  const base = { board: b1, project: p1, who: 'Flint', key: 'flag:follow' }
  const r1 = todos_suggest(state, { id: id(2, 1), title: 'Check follow flag', ...base }, t0)
  expect(r1.ok).toBe(true)
  state = r1.ok ? r1.state : state

  const r2 = todos_suggest(
    state,
    { id: id(2, 2), title: 'Decide on the follow flag', due_date: '2026-12-12', ...base },
    t0 + 1000,
  )
  expect(r2.ok).toBe(true)
  if (r2.ok) {
    expect(r2.deduped).toBe(true)
    expect(r2.state.items.length).toBe(1)
    expect(r2.state.items[0]!.title).toBe('Decide on the follow flag')
    state = r2.state
  }

  const skipped = todos_skip(state, id(2, 1), t0 + 2000)
  expect(skipped.ok).toBe(true)
  state = skipped.ok ? skipped.state : state
  expect(state.items.length).toBe(0)

  const blocked = todos_suggest(state, { id: id(2, 3), title: 'Nag again', ...base }, t0 + 3000)
  expect(blocked.ok).toBe(false)
  if (!blocked.ok) expect(blocked.code).toBe('previously_skipped')

  const after_ms = t0 + todo_skip_mute_ms + 5000
  const after = todos_suggest(state, { id: id(2, 4), title: 'Flag again', ...base }, after_ms)
  expect(after.ok).toBe(true)
  state = after.ok ? after.state : state
  const pruned = todos_prune_expired(state, after_ms + todo_suggest_ttl_ms + 1)
  expect(pruned.changed).toBe(true)
  expect(pruned.state.items.length).toBe(0)
})

test('anti-flood gate 5: 3 skips in a row offers mute, and muting blocks board', () => {
  let state = todos_empty()
  let last_offer = false
  for (let i = 1; i <= 3; i++) {
    const item_id = id(3, i)
    const added = todos_suggest(
      state,
      { id: item_id, title: `Idea ${i}`, board: b1, who: 'Wren' },
      t0 + i,
    )
    expect(added.ok).toBe(true)
    if (added.ok) state = added.state
    const skipped = todos_skip(state, item_id, t0 + i + 10)
    expect(skipped.ok).toBe(true)
    if (skipped.ok) {
      state = skipped.state
      last_offer = skipped.offer_mute === true
    }
  }
  expect(last_offer).toBe(true)

  const muted = todos_board_mute(state, b1, true, t0 + 100)
  state = muted.state
  const refused = todos_suggest(
    state,
    { id: id(3, 9), title: 'Muted idea', board: b1, who: 'Wren' },
    t0 + 200,
  )
  expect(refused.ok).toBe(false)
  if (!refused.ok) expect(refused.code).toBe('board_muted')
})

test('keep, add, update, delete, sorting, and due labels', () => {
  let state = todos_empty()
  const s = todos_suggest(
    state,
    { id: id(4, 1), title: 'Follow flag', board: b1, who: 'Flint', due_date: '2026-12-12' },
    t0,
  )
  if (s.ok) state = s.state

  const kept = todos_keep(state, id(4, 1), t0 + 10)
  expect(kept.ok).toBe(true)
  if (kept.ok) {
    expect(kept.item?.status).toBe('open')
    expect(kept.item?.expires_at_ms).toBeNull()
    state = kept.state
  }

  const personal = todos_add(
    state,
    { id: id(4, 2), title: 'Buy cake', due_date: '2026-12-10' },
    t0 + 20,
  )
  if (personal.ok) state = personal.state

  const undated = todos_add(state, { id: id(4, 3), title: 'Someday' }, t0 + 30)
  if (undated.ok) state = undated.state

  const sorted = todos_sort_open(state.items)
  expect(sorted.map((one) => one.title)).toEqual(['Buy cake', 'Follow flag', 'Someday'])

  const done = todos_update(state, { id: id(4, 2), status: 'done' }, t0 + 40)
  expect(done.ok).toBe(true)
  if (done.ok) {
    expect(done.item?.status).toBe('done')
    expect(done.item?.done_at_ms).toBe(t0 + 40)
    state = done.state
  }

  const deleted = todos_delete(state, id(4, 3), t0 + 50)
  expect(deleted.ok).toBe(true)
  if (deleted.ok) expect(deleted.state.items.length).toBe(2)

  expect(due_label('2026-12-10', '2026-12-11')).toBe('Yesterday')
  expect(due_label('2026-12-11', '2026-12-11')).toBe('Today')
  expect(due_label('2026-12-12', '2026-12-11')).toBe('Tomorrow')
  expect(due_label('2026-12-18', '2026-12-11')).toBe('18 Dec')
  expect(due_tone('2026-12-10', '2026-12-11')).toBe('overdue')
  expect(due_tone('2026-12-12', '2026-12-11')).toBe('soon')
  expect(due_tone('2026-12-18', '2026-12-11')).toBe('later')
  expect(days_left_label(t0 + 5 * 24 * 60 * 60_000, t0)).toBe('5 days left')
})
