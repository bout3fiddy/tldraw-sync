// A script tried on the Mac before it goes on the board. Goal: it runs in the harness a screen
// uses, on a clock of its own, against the scene with the agent's edit laid over it, hears taps
// and drags as a screen tells them, and every call, refusal and error comes back in order. A
// script that is only in the scene is never run.

import { afterAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { help_commands, help_top } from './help'
import { Drawing, script_try, type Touch } from './script_try'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'script-try-test-')))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

type Json = Record<string, any>

const worded = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})
const shape = (id: string, x: number, meta: Json = {}, extra: Json = {}): Json => ({
  id,
  typeName: 'shape',
  type: 'geo',
  parentId: 'page:page',
  index: 'a1',
  x,
  y: 100,
  rotation: 0,
  isLocked: false,
  opacity: 1,
  props: { geo: 'rectangle', w: 80, h: 40, richText: worded(id.slice(6)) },
  meta,
  ...extra,
})
const page = { id: 'page:page', typeName: 'page', name: 'Page 1', index: 'a1', meta: {} }

// The knob has no words: it is found by the name the agent gave it.
const knob_drag = `
let knob
board.on('scene', (shapes) => {
  knob = shapes.find((s) => s.meta.name === 'knob')
  board.grab(knob.id)
  board.label(knob.id, 'at ' + knob.x)
})
board.on('drag', async ({ phase, x }) => {
  board.pose({ id: knob.id, x, scale: { x: 2, y: 1 }, opacity: 0.5 })
  if (phase !== 'end') return
  const done = await board.edit({ update: [{ id: knob.id, x }] })
  board.label(knob.id, done.ok ? 'kept' : done.reason)
})
board.on('tap', async ({ id }) => {
  await null
  if (id === knob.id) throw new Error('tapped')
})`

function drawing_of(records: Json[]): Drawing {
  return new Drawing(new Map(records.map((record) => [record.id, record])), 'page:page')
}

test('a script finds a shape by its name, answers a drag, poses, edits and throws', async () => {
  const round = { props: { geo: 'ellipse', w: 40, h: 40 } }
  const knob = shape('shape:new-knob', 100, { name: 'knob' }, round)
  const carrier = shape('shape:new-script', 0, { script: { source: knob_drag } })
  const touches: Touch[] = [
    { at: 0.5, tap: 'shape:new-script' },
    { at: 1, drag: { id: 'shape:new-knob', phase: 'start', x: 100, y: 0 } },
    { at: 1.5, drag: { id: 'shape:new-knob', phase: 'end', x: 160, y: 0 } },
    { at: 2, tap: 'shape:new-knob' },
    { at: 2.5, tap: 'shape:new-knob' },
  ]
  const tried = await script_try(drawing_of([page, knob, carrier]), knob_drag, touches, 3)
  const calls = tried.calls.map(({ ms, kind }) => `${ms} ${kind}`)
  expect(calls).toEqual([
    '0 grab',
    '0 label',
    '1000 pose',
    '1500 pose',
    '1500 edit',
    '1500 label',
    '1560 grab',
    '1560 label',
  ])
  expect(tried.calls[0]).toMatchObject({ kind: 'grab', ids: ['shape:new-knob'] })
  expect(tried.calls[1]).toMatchObject({ text: 'at 100' })
  expect(tried.calls[3]).toMatchObject({ poses: [{ x: 160, scale: { x: 2, y: 1 }, opacity: 0.5 }] })
  expect(tried.calls[4]).toMatchObject({ result: { ok: true } })
  expect(tried.calls[5]).toMatchObject({ text: 'kept' })

  // The scene told after the edit has settled has the knob where it was let go.
  expect(tried.calls[7]).toMatchObject({ text: 'at 160' })
  expect(tried.errors).toEqual([{ ms: 2000, message: 'tapped' }])
  expect(tried.summary.seconds).toBe(2)
  expect(tried.summary).toMatchObject({
    ended: 'failed',
    edits: { kept: 1, refused: 0 },
    calls: { grab: 2, label: 3, pose: 2, edit: 1 },
  })
})

test('seconds of a script run in well under one, as often as it asks', async () => {
  const spin = `
let turn = 0
board.on('scene', (shapes) => {
  const hand = shapes.find((s) => s.meta.name === 'hand')
  setInterval(() => board.pose({ id: hand.id, rotation: (turn += 0.1) }), 1000 / 60)
  setTimeout(() => board.end(), 2500)
})`
  const begun = performance.now()
  const hand = shape('shape:hand', 0, { name: 'hand' })
  const tried = await script_try(drawing_of([page, hand]), spin, [], 5)
  expect(performance.now() - begun).toBeLessThan(1000)
  expect(tried.summary.ended).toBe('end')
  expect(tried.summary.seconds).toBe(2.5)
  expect(tried.summary.poses_per_second).toBeGreaterThan(59)
  expect(tried.summary.poses_per_second).toBeLessThan(61)
  expect(tried.calls.at(-1)).toMatchObject({ ms: 2500, kind: 'end' })
})

test('what a screen refuses is refused here, and says why', async () => {
  const locked = shape('shape:locked', 0, { name: 'locked' }, { isLocked: true })
  const free = shape('shape:free', 200, { name: 'free' })
  const refusing = `
board.on('scene', async (shapes) => {
  const named = (name) => shapes.find((s) => s.meta.name === name)
  board.pose({ id: named('free').id, opacity: 2 })
  board.grab([])
  const done = await board.edit({ update: [{ id: named('locked').id, x: 5 }] })
  console.log('edit', done)
})`
  const touches: Touch[] = [
    { at: 0.1, drag: { id: 'shape:free', phase: 'start', x: 0, y: 0 } },
    { at: 0.2, tap: 'shape:gone' },
  ]
  const tried = await script_try(drawing_of([page, locked, free]), refusing, touches, 1)
  expect(tried.refused.map((entry) => entry.why)).toEqual([
    expect.stringContaining('a pose is {id, x, y, rotation, scale, opacity}'),
    expect.stringContaining('not grabbed'),
    expect.stringContaining('no shape of that id'),
  ])
  expect(tried.calls.find((call) => call.kind === 'edit')).toMatchObject({
    result: { ok: false, reason: 'a shape is missing, locked or a script' },
  })
  expect(tried.logs).toEqual([
    { ms: 0, text: 'edit {"ok":false,"reason":"a shape is missing, locked or a script"}' },
  ])
  expect(tried.summary).toMatchObject({ ended: null, seconds: 1, refused: 3 })
})

// Whole records, as a scene file has them: tldraw checks a shape whole once its props change.
const whole = (id: string, type: string, props: Json): Json => ({
  ...shape(id, 0, { name: id.slice(6) }),
  type,
  props,
})
const geo_props = {
  geo: 'rectangle', w: 80, h: 40, growY: 0, dash: 'solid', fill: 'none', color: 'black',
  labelColor: 'black', size: 'm', font: 'draw', align: 'middle', verticalAlign: 'middle',
  richText: worded('box'), url: '', scale: 1, flipX: false, flipY: false,
}
const line_props = {
  color: 'black', dash: 'solid', size: 'm', spline: 'line', scale: 1,
  points: { a1: { id: 'a1', index: 'a1', x: 0, y: 0 }, a2: { id: 'a2', index: 'a2', x: 50, y: 0 } },
}

test('a script edit sets props, tldraw checks them, and one it refuses makes nothing', async () => {
  const box = whole('shape:box', 'geo', geo_props)
  const records = [page, box, whole('shape:arm', 'line', line_props)]
  const colouring = `
let once = false
board.on('scene', async (shapes) => {
  const named = (name) => shapes.find((s) => s.meta.name === name)
  if (once) return
  once = true
  const points = [{ x: 0, y: 0 }, { x: 120, y: 30 }]
  const kept = await board.edit({ update: [
    { id: named('box').id, props: { color: 'red', w: 200 } },
    { id: named('arm').id, props: { points } },
  ] })
  const refused = await board.edit({ update: [{ id: named('box').id, props: { color: 'plaid' } }] })
  console.log(JSON.stringify([kept, refused.ok, refused.reason.slice(0, 20)]))
  board.edit({ update: [{ id: named('box').id, props: { text: 'words go as text' } }] })
})`
  const drawing = drawing_of(records)
  const tried = await script_try(drawing, colouring, [], 0.5)
  const [kept, refused_ok, reason] = JSON.parse(String(tried.logs[0]!.text))
  expect(kept).toEqual({ ok: true })
  expect([refused_ok, reason]).toEqual([false, 'props tldraw refuses'])
  expect(tried.refused.map((entry) => entry.why)).toEqual([expect.stringContaining('an edit is')])
  expect(drawing.records.get('shape:box')!.props).toMatchObject({ color: 'red', w: 200 })
  expect(Object.values(drawing.records.get('shape:arm')!.props.points)).toEqual([
    { id: 'a0', index: 'a0', x: 0, y: 0 },
    { id: 'a1', index: 'a1', x: 120, y: 30 },
  ])
})

test('the scene tells each shape its meta, without its script and within bounds', async () => {
  const big = { name: 'big', notes: 'x'.repeat(4000), after: 'kept' }
  const told = `board.on('scene', (shapes) => {
  for (const s of shapes) board.label(s.id, JSON.stringify([s.text, s.w, s.h, s.meta]))
})`
  const own = shape('shape:own', 0, { script: { source: told } })
  const records = [page, shape('shape:big', 0, big), own]
  const tried = await script_try(drawing_of(records), told, [], 0.1)
  const labels = tried.calls.map((call) => JSON.parse(String(call.text)))
  expect(labels).toEqual([
    ['big', 80, 40, { name: 'big', after: 'kept' }],
    ['own', 80, 40, {}],
  ])
})

const cli = async (...args: string[]) => {
  const entry = path.join(import.meta.dir, 'main.ts')
  const child = Bun.spawn([process.execPath, entry, 'script-try', ...args, '--json'], {
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const stdout = await new Response(child.stdout).text()
  return { code: await child.exited, json: JSON.parse(stdout) as Json }
}
const file = (name: string, value: unknown) => {
  const written = path.join(root, name)
  fs.writeFileSync(written, JSON.stringify(value))
  return written
}

test('the command tries the script in an edit file, and never one only in the scene', async () => {
  const carried = shape('shape:old', 0, { script: { source: "board.label('shape:old', 'ran')" } })
  const scene = file('scene.json', { session: 'x', base_sequence: 1, records: [page, carried] })
  const source = "board.on('scene', () => { throw new Error('boom') })"
  const adds = [
    shape('shape:new-script', 0, { script: { source } }),
    shape('shape:new-dial', 50, { name: 'dial' }, { props: { geo: 'ellipse', text: 'Dial' } }),
  ]
  const edit = file('edit.json', { base_sequence: 1, adds, updates: [], deletes: [] })

  const threw = await cli('--scene', scene, '--edit', edit, '--shape', 'shape:new-script')
  expect(threw.code).toBe(1)
  expect(threw.json).toMatchObject({
    status: 'failure',
    code: 'script_threw',
    message: 'The program threw: boom.',
    errors: [{ ms: 0, message: 'boom' }],
    summary: { ended: 'failed' },
  })

  const refused = await cli('--scene', scene, '--edit', edit, '--shape', 'shape:old')
  expect(refused.code).toBe(1)
  expect(refused.json).toMatchObject({ code: 'usage_error' })
  expect(refused.json.message).toContain('is not run here')
  expect(refused.json.calls).toBeUndefined()

  // The same program from a file of the agent's own, on the shape that carries the old one.
  const own = path.join(root, 'own.js')
  fs.writeFileSync(own, "board.on('scene', (s) => board.label('shape:old', s.length + ' shapes'))")
  const ran = await cli('--scene', scene, '--edit', edit, '--shape', 'shape:old', '--source', own)
  expect(ran.code).toBe(0)
  expect(ran.json).toMatchObject({ code: 'script_tried', calls: [{ text: '3 shapes' }] })
})

// An agent writes the edit file once, for both commands: what whiteboard-edit takes, a record
// with only what it needs and an update of only what changes, is what is tried here.
test('the edit file is read as whiteboard-edit reads it: short and partial records', async () => {
  const kept = shape('shape:kept', 0, { name: 'kept' })
  const scene = file('short-scene.json', { session: 'x', base_sequence: 1, records: [page, kept] })
  const source = `board.on('scene', (shapes) => {
    const kept = shapes.find((s) => s.meta.name === 'kept')
    const dial = shapes.find((s) => s.meta.name === 'dial')
    board.label(kept.id, kept.x + ' ' + kept.w + ' ' + dial.type + ' ' + dial.parent)
  })`
  const adds = [
    { id: 'shape:new-script', type: 'geo', meta: { script: { source } } },
    { id: 'shape:new-dial', type: 'geo', x: 50, meta: { name: 'dial' }, props: { text: 'Dial' } },
  ]
  const updates = [{ record: { id: 'shape:kept', type: 'geo', x: 30 }, base_hash: 'a'.repeat(64) }]
  const edit = file('short-edit.json', { base_sequence: 1, adds, updates, deletes: [] })

  const ran = await cli('--scene', scene, '--edit', edit, '--shape', 'shape:new-script')
  expect(ran.code).toBe(0)
  expect(ran.json).toMatchObject({ code: 'script_tried', calls: [{ text: '30 80 geo page:page' }] })

  // One whiteboard-edit refuses is refused here with the same words, naming the update.
  const unhashed = { adds: [], updates: [{ record: { id: 'shape:kept' } }], deletes: [] }
  const no_hash = file('no-hash.json', unhashed)
  const refused = await cli('--scene', scene, '--edit', no_hash, '--shape', 'shape:kept')
  expect(refused.json.message).toContain('update 1 (shape:kept) needs a record and a base_hash')
})

test('agents are told how to name shapes, try a script, and pose with scale and opacity', () => {
  const edit = help_commands['whiteboard-edit']
  expect(help_top).toContain('script-try')
  expect(help_commands['script-try']).toContain('never run here')
  expect(edit).toContain("s.meta.name === 'knob'")
  expect(edit).toContain('board.pose([{id, x, y, rotation, scale, opacity}])')
  expect(edit).toContain('with script-try')
  expect(edit).toContain('dashed one piece at a time')
})
