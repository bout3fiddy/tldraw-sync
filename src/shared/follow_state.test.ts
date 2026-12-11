// Shared follow state: bounds, monotonic read merging, idempotent place/draft patches, eviction
// and board pruning.

import { expect, test } from 'bun:test'
import { agents_shown_max } from './addressed'
import {
  follow_apply,
  follow_draft_key,
  follow_drafts_max,
  follow_empty,
  follow_patch_valid,
  follow_prune,
  follow_state_valid,
  follow_text_length_max,
} from './follow_state'

const writer_a = 'tab_aaaaaaaa11111111'
const writer_b = 'tab_bbbbbbbb22222222'
const board_a = '0000000000000001'
const board_b = '0000000000000002'

test('place updates advance version once and ignore identical writes', () => {
  const start = follow_empty()
  const first = follow_apply(start, {
    kind: 'place',
    board: board_a,
    page: 'page:page',
    chat_open: true,
    lane: 'Cairn',
    writer: writer_a,
  })
  expect(first.changed).toBe(true)
  expect(first.state.version).toBe(1)
  expect(first.state.place).toMatchObject({
    board: board_a,
    page: 'page:page',
    chat_open: true,
    lane: 'Cairn',
    seq: 1,
    writer: writer_a,
  })

  // Identical write from another tab does not bump version or echo.
  const same = follow_apply(first.state, {
    kind: 'place',
    board: board_a,
    page: 'page:page',
    chat_open: true,
    lane: 'Cairn',
    writer: writer_b,
  })
  expect(same.changed).toBe(false)
  expect(same.state.version).toBe(1)

  // Switching boards resets omitted page/lane instead of carrying board_a's page over.
  const moved = follow_apply(first.state, { kind: 'place', board: board_b, writer: writer_b })
  expect(moved.changed).toBe(true)
  expect(moved.state.place.board).toBe(board_b)
  expect(moved.state.place.page).toBeNull()
  expect(moved.state.place.lane).toBeNull()
  expect(moved.state.place.chat_open).toBe(true)
})

test('read marks merge monotonically and stay bounded per board', () => {
  let state = follow_empty()
  state = follow_apply(state, { kind: 'read', board: board_a, all: 3, writer: writer_a }).state
  state = follow_apply(state, {
    kind: 'read',
    board: board_a,
    chat: 'm-0000000000000001-1',
    seq: 5,
    writer: writer_a,
  }).state

    // Lower marks never move backward.
  const stale = follow_apply(state, { kind: 'read', board: board_a, all: 2, writer: writer_b })
  expect(stale.changed).toBe(false)

  // Whole-board lanes map merges monotonically across multiple lanes in one patch.
  const bulk = follow_apply(state, {
    kind: 'read',
    board: board_a,
    all: 4,
    lanes: { 'm-0000000000000001-1': 3, 'm-0000000000000001-2': 9 },
    writer: writer_b,
  })
  expect(bulk.changed).toBe(true)
  expect(bulk.state.reads[board_a]).toEqual({
    all: 4,
    lanes: { 'm-0000000000000001-2': 9, 'm-0000000000000001-1': 5 },
  })
  state = bulk.state

  // Lane marks stay capped at agents_shown_max, keeping the newest marks.
  for (let i = 1; i <= agents_shown_max + 4; i++) {
    state = follow_apply(state, {
      kind: 'read',
      board: board_a,
      chat: `lane-${i}`,
      seq: i * 10,
      writer: writer_a,
    }).state
  }
  expect(Object.keys(state.reads[board_a]!.lanes).length).toBe(agents_shown_max)
  expect(follow_state_valid(state)).toBe(true)
})

test('drafts sync text, clear cleanly, and evict past follow_drafts_max', () => {
  let state = follow_empty()
  const typed = follow_apply(state, {
    kind: 'draft',
    board: board_a,
    chat: 'Cairn',
    text: 'Hello there',
    writer: writer_a,
  })
  expect(typed.changed).toBe(true)
  const key = follow_draft_key(board_a, 'Cairn')
  expect(typed.state.drafts[key]).toEqual({ text: 'Hello there', seq: 1, writer: writer_a })

  const cleared = follow_apply(typed.state, {
    kind: 'draft',
    board: board_a,
    chat: 'Cairn',
    text: '',
    writer: writer_a,
  })
  expect(cleared.changed).toBe(true)
  expect(cleared.state.drafts[key]?.text).toBe('')
  expect(cleared.state.drafts[key]?.seq).toBe(2)

  // Fill beyond follow_drafts_max: non-empty drafts survive and total stays bounded.
  state = cleared.state
  for (let i = 0; i < follow_drafts_max + 3; i++) {
    const id = i.toString(16).padStart(16, '0')
    state = follow_apply(state, {
      kind: 'draft',
      board: id,
      text: `draft ${i}`,
      writer: writer_a,
    }).state
  }
  expect(Object.keys(state.drafts).length).toBe(follow_drafts_max)
  expect(key in state.drafts).toBe(false)
  expect(follow_state_valid(state)).toBe(true)
})

test('pruning a deleted board removes its reads, drafts and active place', () => {
  let state = follow_empty()
  state = follow_apply(state, {
    kind: 'place',
    board: board_a,
    page: 'page:page',
    chat_open: true,
    lane: 'Cairn',
    writer: writer_a,
  }).state
  state = follow_apply(state, { kind: 'read', board: board_a, all: 4, writer: writer_a }).state
  state = follow_apply(state, {
    kind: 'draft',
    board: board_a,
    chat: 'Cairn',
    text: 'unsent',
    writer: writer_a,
  }).state
  state = follow_apply(state, {
    kind: 'draft',
    board: board_b,
    text: 'kept',
    writer: writer_a,
  }).state

  const pruned = follow_prune(state, board_a)
  expect(pruned.changed).toBe(true)
  expect(pruned.state.place.board).toBeNull()
  expect(pruned.state.reads[board_a]).toBeUndefined()
  expect(Object.keys(pruned.state.drafts)).toEqual([board_b])
})

test('validator refuses malformed patches and oversized text', () => {
  expect(follow_patch_valid(null)).toBe(false)
  expect(follow_patch_valid({ kind: 'place', board: 'bad!', writer: writer_a })).toBe(false)
  expect(follow_patch_valid({ kind: 'read', board: board_a, writer: writer_a })).toBe(false)
  expect(
    follow_patch_valid({
      kind: 'draft',
      board: board_a,
      text: 'x'.repeat(follow_text_length_max + 1),
      writer: writer_a,
    }),
  ).toBe(false)
  expect(follow_patch_valid({ kind: 'place', board: null, place: 'home', writer: writer_a })).toBe(
    true,
  )
  expect(
    follow_patch_valid({
      kind: 'place',
      board: null,
      place: 'project-0123456789abcdef',
      writer: writer_a,
    }),
  ).toBe(true)
})
