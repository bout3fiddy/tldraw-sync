import { expect, test } from 'bun:test'
import {
  budget_full,
  budget_spend,
  pose_back,
  script_edit_changes_max,
  script_props_bytes_max,
  script_edit_read,
  script_edits_burst_max,
  script_meta,
  script_meta_bytes_max,
  script_poses_max,
  script_read,
  script_request_read,
  script_scale_max,
  script_source_bytes_max,
  script_tone_read,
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
  const coloured = { id: 'shape:a', props: { color: 'red', points: [{ x: 0, y: 0 }] } }
  expect(script_edit_read({ update: [coloured] })?.update).toEqual([coloured])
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
    { update: [{ id: 'shape:a', props: { text: 'words go as text' } }] },
    { update: [{ id: 'shape:a', props: { richText: {} } }] },
    { update: [{ id: 'shape:a', props: [] }] },
    { update: [{ id: 'shape:a', props: { note: 'x'.repeat(script_props_bytes_max) } }] },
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
  expect(script_request_read({ kind: 'look', ids: ['shape:a'] })).toEqual({
    kind: 'look',
    ids: ['shape:a'],
  })
  expect(script_request_read({ kind: 'look', ids: ['shape:a'], line: 120 })).toEqual({
    kind: 'look',
    ids: ['shape:a'],
    line: 120,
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
    { kind: 'look', ids: ['shape:a'], line: 0 },
    { kind: 'look', ids: ['shape:a'], line: 2.5 },
    { kind: 'look', ids: ['shape:a'], line: '12' },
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

test('a tone is taken as asked with what was left out filled in, or not at all', () => {
  expect(script_tone_read({ hz: 440 })).toEqual({
    hz: 440,
    at: 0,
    for: 0.25,
    gain: 0.5,
    wave: 'sine',
  })
  const whole = { hz: 262, at: 1.5, for: 2, gain: 0, wave: 'square' as const }
  expect(script_tone_read(whole)).toEqual(whole)
  expect(script_request_read({ kind: 'tone', tone: { hz: 440 } })).toMatchObject({
    kind: 'tone',
    tone: { hz: 440, for: 0.25 },
  })
  expect(script_request_read({ kind: 'hush', ids: ['x'] })).toEqual({ kind: 'hush' })
  expect(script_request_read({ kind: 'end', ids: ['x'] })).toEqual({ kind: 'end' })

  // Nothing out of bounds is bent to fit, and nothing beside a tone rides along.
  for (const tone of [
    null,
    [],
    {},
    { hz: '440' },
    { hz: 19 },
    { hz: 20001 },
    { hz: Infinity },
    { hz: 440, at: -1 },
    { hz: 440, at: 601 },
    { hz: 440, for: 0 },
    { hz: 440, for: 31 },
    { hz: 440, gain: 1.1 },
    { hz: 440, wave: 'noise' },
    { hz: 440, url: 'https://example.com/a.mp3' },
  ]) {
    expect(script_tone_read(tone)).toBeNull()
    expect(script_request_read({ kind: 'tone', tone })).toBeNull()
  }
})

test('a pose says where and how shapes are shown, and nothing else about them', () => {
  const poses = [
    { id: 'shape:a', x: 1, y: -2.5, rotation: 0.5 },
    { id: 'shape:b' },
    { id: 'shape:c', scale: 2, opacity: 0 },
    { id: 'shape:d', scale: { x: -1, y: 0.5 }, opacity: 1 },
  ]
  expect(script_request_read({ kind: 'pose', poses })).toEqual({ kind: 'pose', poses })
  expect(poses.map(pose_back)).toEqual([false, true, false, false])
  expect(pose_back({ id: 'shape:a', x: undefined, scale: undefined })).toBe(true)
  expect(script_request_read({ kind: 'pose', poses: [] })).toEqual({ kind: 'pose', poses: [] })
  const many = (count: number) => Array.from({ length: count }, (_, n) => ({ id: `shape:s${n}` }))
  expect(script_request_read({ kind: 'pose', poses: many(script_poses_max) })).not.toBeNull()

  for (const refused of [
    undefined,
    { id: 'shape:a' },
    many(script_poses_max + 1),
    [null],
    [{ x: 1 }],
    [{ id: 'page:page', x: 1 }],
    [{ id: 'shape:a', x: Number.NaN }],
    [{ id: 'shape:a', y: 1e8 }],
    [{ id: 'shape:a', rotation: 'half' }],
    [{ id: 'shape:a', opacity: 1.5 }],
    [{ id: 'shape:a', opacity: -0.1 }],
    [{ id: 'shape:a', scale: 'twice' }],
    [{ id: 'shape:a', scale: Number.NaN }],
    [{ id: 'shape:a', scale: script_scale_max + 1 }],
    [{ id: 'shape:a', scale: { x: 2 } }],
    [{ id: 'shape:a', scale: { x: 2, y: 2, z: 2 } }],
    [{ id: 'shape:a', scale: { x: 2, y: -script_scale_max - 1 } }],
    [{ id: 'shape:a', scale: null }],
    [{ id: 'shape:a', text: 'words are the drawing’s' }],
    [{ id: 'shape:a', color: 'red' }],
  ]) {
    expect(script_request_read({ kind: 'pose', poses: refused })).toBeNull()
  }
})

test('a script grabs a bounded number of shapes', () => {
  const ids = Array.from({ length: 256 }, (_, n) => `shape:s${n}`)
  expect(script_request_read({ kind: 'grab', ids })).toEqual({ kind: 'grab', ids })
  expect(script_request_read({ kind: 'grab', ids: [] })).toEqual({ kind: 'grab', ids: [] })
  expect(script_request_read({ kind: 'grab', ids: [...ids, 'shape:more'] })).toBeNull()
  expect(script_request_read({ kind: 'grab' })).toBeNull()
})

test("a script is told a shape's meta, all but its script, within bounds", () => {
  const meta = { name: 'knob', script: { source: 'board.end()' }, view: { on_tap: null } }
  expect(script_meta(meta)).toEqual({ name: 'knob', view: { on_tap: null } })
  expect(script_meta(meta).view).not.toBe(meta.view)

  for (const none of [null, undefined, 'knob', ['knob'], 7]) expect(script_meta(none)).toEqual({})

  // A key that does not fit is left out, and those after it are still told when they fit.
  const fits = 'x'.repeat(script_meta_bytes_max - 20)
  const big = { name: 'knob', notes: 'x'.repeat(script_meta_bytes_max), after: 1 }
  expect(script_meta(big)).toEqual({ name: 'knob', after: 1 })
  expect(script_meta({ notes: fits, name: 'knob' })).toEqual({ notes: fits })
  expect(new TextEncoder().encode(JSON.stringify(script_meta({ a: fits, b: fits }))).length)
    .toBeLessThanOrEqual(script_meta_bytes_max)
  expect(script_meta({ ok: 'é'.repeat(script_meta_bytes_max / 2) })).toEqual({})
})
