// The rules of whiteboard-render decided before a stage is asked anything, and the board's
// list of requests waiting for a stage. Goal: a request names shapes or one area within
// bounds, an answer is read only as one of the shapes it may take, and no host waits without
// bound or past its board.

import { expect, test } from 'bun:test'
import {
  area_parse,
  render_answer_read,
  render_ask_read,
  render_ids_count_max,
  render_requests_count_max,
  render_scale,
  render_shapes_listed_max,
  render_wait_ms_max,
  shape_ids_parse,
  type RenderRequest,
} from '../shared/board_render'
import { BoardRenders, type RenderResult } from '../server/board_renders'
import { VirtualTime } from '../simulation/virtual_time'
import type { Options } from './commands'
import { render_ask_of } from './whiteboard_render'

const ask_of = (flags: Partial<Options>) => render_ask_of(flags as Options)
const ids = (count: number) => Array.from({ length: count }, (_, n) => `shape:s${n}`)

test('the flags name shapes or one area, never both or neither', () => {
  expect(ask_of({ shapes: 'shape:a,shape:b' })).toEqual({ shapes: ['shape:a', 'shape:b'] })
  expect(ask_of({ area: '-100,50.5,300,200' })).toEqual({
    area: { x: -100, y: 50.5, w: 300, h: 200 },
  })

  for (const flags of [
    {},
    { shapes: 'shape:a', area: '0,0,10,10' },
    { shapes: '' },
    { shapes: 'a' },
    { shapes: 'shape:a,shape:a' },
    { shapes: 'shape:a,,shape:b' },
    { shapes: 'shape:a b' },
    { shapes: ids(render_ids_count_max + 1).join(',') },
    { area: '0,0,10' },
    { area: '0,0,10,10,10' },
    { area: '0,0,0,10' },
    { area: '0,0,10,-1' },
    { area: '0,0,1e3,10' },
    { area: 'x,0,10,10' },
    { area: '0,0,100001,10' },
    { area: '2000000,0,10,10' },
  ]) {
    const outcome = ask_of(flags)
    expect('kind' in outcome && outcome.code, JSON.stringify(flags)).toBe('usage_error')
  }

  expect(shape_ids_parse(ids(render_ids_count_max).join(','))).toHaveLength(render_ids_count_max)
  expect(area_parse(' 1 , 2 , 3 , 4 ')).toEqual({ x: 1, y: 2, w: 3, h: 4 })
  expect(area_parse(`${'1,'.repeat(70)}1`)).toBeNull()
})

test('a host body is read as exactly one ask', () => {
  expect(render_ask_read({ shapes: ['shape:a'] })).toEqual({ shapes: ['shape:a'] })
  expect(render_ask_read({ area: { x: 0, y: 0, w: 1, h: 1 } })).toEqual({
    area: { x: 0, y: 0, w: 1, h: 1 },
  })
  expect(render_ask_read({ area: { x: 0, y: 0, w: 1, h: 1 }, page: 'page:b' })).toEqual({
    area: { x: 0, y: 0, w: 1, h: 1 },
    page: 'page:b',
  })

  for (const body of [
    null,
    [],
    'shapes',
    {},
    { shapes: [] },
    { shapes: ['shape:a'], area: { x: 0, y: 0, w: 1, h: 1 } },
    { shapes: ['shape:a'], scale: 4 },
    { area: { x: 0, y: 0, w: 1 } },
    { area: { x: 0, y: 0, w: 1, h: 1, z: 1 } },
    { area: { x: 0, y: 0, w: 1, h: Infinity } },
    { area: { x: '0', y: 0, w: 1, h: 1 } },
    { shapes: ids(render_ids_count_max + 1) },
    { shapes: ['shape:a'], page: 'page:b' },
    { area: { x: 0, y: 0, w: 1, h: 1 }, page: 'shape:b' },
  ]) {
    expect(render_ask_read(body), JSON.stringify(body)).toBeNull()
  }
})

test('a picture is sharp for a small box and capped for a large one', () => {
  expect(render_scale({ x: 0, y: 0, w: 300, h: 200 })).toBe(2)
  expect(render_scale({ x: 0, y: 0, w: 3072, h: 10 })).toBe(1)
  expect(render_scale({ x: 0, y: 0, w: 10, h: 30720 })).toBeCloseTo(0.1)
})

const picture = {
  document_hash: 'a'.repeat(16),
  bounds: { x: 0, y: 0, w: 100, h: 50 },
  scale: 2,
  shapes: [{ id: 'shape:t', type: 'text', x: 1, y: 2, w: 80, h: 40 }],
  shapes_count: 1,
  png: 'iVBORw0KGgo=',
}

test('a stage answer is a picture with its boxes, or why there is none', () => {
  expect(render_answer_read(picture)).toEqual(picture)
  expect(render_answer_read({ error: 'nothing_there' })).toEqual({ error: 'nothing_there' })
  expect(render_answer_read({ error: 'unknown_shapes', missing: ['shape:x'] })).toEqual({
    error: 'unknown_shapes',
    missing: ['shape:x'],
  })
  const listed = Array(render_shapes_listed_max + 1).fill(picture.shapes[0])

  for (const answer of [
    { error: 'unknown_shapes', missing: [] },
    { error: 'other' },
    { ...picture, scale: 3 },
    { ...picture, png: '' },
    { ...picture, document_hash: 'nope' },
    { ...picture, shapes_count: 0 },
    { ...picture, shapes: listed, shapes_count: listed.length },
    { ...picture, shapes: [{ ...picture.shapes[0], h: -1 }] },
    { ...picture, shapes: [{ ...picture.shapes[0], id: 'x' }] },
    { ...picture, bounds: { x: 0, y: 0, w: 0, h: 1 } },
  ]) {
    expect(render_answer_read(answer), JSON.stringify(answer).slice(0, 80)).toBeNull()
  }
})

const request = (id: string): RenderRequest => ({
  type: 'render',
  id,
  document_hash: 'a'.repeat(16),
  shapes: ['shape:a'],
})
const id_of = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

test('a request waits for its first answer, a bounded while, while its board is open', async () => {
  const time = new VirtualTime()
  const renders = new BoardRenders(time)
  expect(await renders.ask(request(id_of(0)), () => 0)).toEqual({ kind: 'stage_absent' })

  // Sent to two stages: the first answer settles it, and a second finds nothing waiting.
  const sent: RenderRequest[] = []
  const answered = renders.ask(request(id_of(1)), (message) => sent.push(message, message))
  expect(sent.map((message) => message.id)).toEqual([id_of(1), id_of(1)])
  expect(renders.idle()).toBe(false)
  expect(renders.answer(id_of(1), { error: 'nothing_there' })).toBe(true)
  expect(renders.answer(id_of(1), { error: 'render_failed' })).toBe(false)
  expect(await answered).toEqual({ kind: 'answer', answer: { error: 'nothing_there' } })
  expect(renders.idle()).toBe(true)

  // Nobody answers: slow, once the wait is over and not before.
  const slow = renders.ask(request(id_of(2)), () => 1)
  let settled: RenderResult | null = null
  void slow.then((result) => (settled = result))
  time.run_next(time.now_ms() + render_wait_ms_max - 1)
  await Promise.resolve()
  expect(settled).toBeNull()
  time.run_next(time.now_ms() + 1)
  expect(await slow).toEqual({ kind: 'stage_slow' })

  // Too many at once are refused, and a closing board settles those still waiting.
  const count = render_requests_count_max
  const asked = (n: number) => renders.ask(request(id_of(10 + n)), () => 1)
  const waiting = Array.from({ length: count }, (_, n) => asked(n))
  expect(await renders.ask(request(id_of(99)), () => 1)).toEqual({ kind: 'busy' })
  renders.close()
  expect(await Promise.all(waiting)).toEqual(Array(count).fill({ kind: 'busy' }))
  expect(renders.idle()).toBe(true)
})
