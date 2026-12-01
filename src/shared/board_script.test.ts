import { expect, test } from 'bun:test'
import {
  budget_full,
  budget_spend,
  script_edit_changes_max,
  script_edit_read,
  script_edits_burst_max,
  script_read,
  script_request_read,
  script_source_bytes_max,
} from './board_script'

test('a shape carries a script as its text, known by its content', () => {
  const script = script_read({ script: { source: 'board.on("tap", () => {})' } })!
  expect(script.source).toBe('board.on("tap", () => {})')
  expect(script_read({ script: { source: 'board.on("tap", () => {})' } })!.hash).toBe(script.hash)
  expect(script_read({ script: { source: 'board.on("tap", () => 1)' } })!.hash).not.toBe(
    script.hash,
  )

  for (const meta of [
    null,
    'script',
    {},
    { script: null },
    { script: 'code' },
    { script: { source: 7 } },
    { script: { source: '  ' } },
    { script: { source: 'x'.repeat(script_source_bytes_max + 1) } },
  ]) {
    expect(script_read(meta)).toBeNull()
  }
})

test('an edit is taken whole and within bounds, or not at all', () => {
  expect(script_edit_read({ update: [{ id: 'shape:a', x: 1, text: 'Hi' }] })).toEqual({
    update: [{ id: 'shape:a', x: 1, text: 'Hi' }],
    remove: [],
    add: [],
  })
  const add = { type: 'geo' as const, x: 0, y: 0, w: 40, h: 40, text: 'New' }
  expect(script_edit_read({ add: [add], remove: ['shape:b'] })?.add).toEqual([add])
  const many = Array.from({ length: script_edit_changes_max + 1 }, (_, n) => `shape:s${n}`)

  for (const edit of [
    null,
    [],
    {},
    { update: [] },
    { remove: many },
    { remove: ['circle'] },
    { remove: ['shape:a', 'shape:a'] },
    { update: [{ id: 'shape:a' }], remove: ['shape:a'] },
    { update: [{ id: 'shape:a', x: Infinity }] },
    { update: [{ id: 'shape:a', opacity: 2 }] },
    { update: [{ id: 'shape:a', meta: { script: { source: 'x' } } }] },
    { update: [{ id: 'shape:a', props: {} }] },
    { update: [{ id: 'shape:a', text: 'x'.repeat(2001) }] },
    { add: [{ type: 'draw', x: 0, y: 0 }] },
    { add: [{ type: 'geo', x: 0 }] },
    { add: [{ type: 'geo', x: 0, y: 0, w: 0 }] },
    { update: [{ id: 'shape:a', x: 1 }], extra: true },
  ]) {
    expect(script_edit_read(edit)).toBeNull()
  }
})

test('only the requests a page knows are read from a script', () => {
  expect(script_request_read({ kind: 'hide', ids: ['shape:a'] })).toEqual({
    kind: 'hide',
    ids: ['shape:a'],
  })
  expect(script_request_read({ kind: 'label', id: 'shape:a', text: null })).toEqual({
    kind: 'label',
    id: 'shape:a',
    text: null,
  })
  expect(script_request_read({ kind: 'choose', control: 'topic', value: 'tips' })).toEqual({
    kind: 'choose',
    control: 'topic',
    value: 'tips',
  })
  const edit = { kind: 'edit', call: 3, edit: { remove: ['shape:a'] } }
  expect(script_request_read(edit)).toMatchObject({ kind: 'edit', call: 3 })
  expect(script_request_read({ kind: 'failed', message: 7 })).toEqual({
    kind: 'failed',
    message: '7',
  })

  for (const sent of [
    null,
    'hide',
    { kind: 'fetch', url: 'http://example.com' },
    { kind: 'hide', ids: 'shape:a' },
    { kind: 'look', ids: ['page:page'] },
    { kind: 'label', id: 'shape:a', text: 'x'.repeat(201) },
    { kind: 'choose', control: 'topic' },
    { kind: 'edit', call: 1.5, edit: { remove: ['shape:a'] } },
    { kind: 'edit', call: 1, edit: {} },
  ]) {
    expect(script_request_read(sent)).toBeNull()
  }
})

test('a script that edits without pause is refused until time has passed', () => {
  let budget = budget_full(0)

  for (let edit = 0; edit < script_edits_burst_max; edit++) budget = budget_spend(budget, 0)!

  expect(budget_spend(budget, 0)).toBeNull()
  expect(budget_spend(budget, 50)).toBeNull()
  const later = budget_spend(budget, 100)!
  expect(later.tokens).toBeCloseTo(0)
  expect(budget_spend(later, 100)).toBeNull()
  expect(budget_spend(budget, 60_000)!.tokens).toBe(script_edits_burst_max - 1)
})
