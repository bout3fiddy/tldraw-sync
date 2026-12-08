// What the sync socket puts on the wire. A board's opening message holds every record, so a
// large board's is sent deflated; small messages, as a pen stroke's are, go as they are.

import { segments_free } from '../shared/ink_points'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createTLSchema } from '@tldraw/tlschema'
import type { TLRecord } from 'tldraw'
import { board_default_id } from '../shared/board_session'
import { time_real } from '../shared/time'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { test_pen_draw } from '../simulation/test_pen'
import type { Board } from './board'
import { BoardRegistry } from './board_registry'
import { index_key } from './canvas_records'
import { compress_from_chars, server_start, socket_minimal, static_files_load } from './http'
import { pairing_create } from './pairing'
import { wire_frames } from './socket_wire'

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-wire-'))
let registry: BoardRegistry
let board: Board
let server: Awaited<ReturnType<typeof server_start>>

// The pinned sync library's protocol, as the other raw-socket tests name it.
const sync_protocol_version = 8

const connect = JSON.stringify({
  type: 'connect',
  connectRequestId: 'wire',
  lastServerClock: 0,
  protocolVersion: sync_protocol_version,
  schema: createTLSchema().serialize(),
})
// As the test pen connects: a registry made for a test has no generation to name.
const sync = (page: string) =>
  `/sync?role=stage&sessionId=${page}&session=${board_default_id}`

beforeAll(async () => {
  const page = '<!doctype html><html><title>Board</title></html>'
  fs.writeFileSync(path.join(directory, 'index.html'), page)
  registry = BoardRegistry.open(registry_environment_simulated(time_real))
  board = registry.board_open(board_default_id) as Board
  server = await server_start({
    registry,
    port: 0,
    hostname: '127.0.0.1',
    static_files: static_files_load(directory),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => {
      throw error
    },
  })
})

afterAll(() => {
  server.stop(true)
  registry.destroy()
  fs.rmSync(directory, { recursive: true })
})

test('a small board opens with its message as it is', async () => {
  const opened = await wire_frames(server.port as number, sync('small'), connect, 1)
  expect(opened.agreed).toBe(true)
  expect(opened.frames[0]!.compressed).toBe(false)
  expect(opened.frames[0]!.bytes).toBeLessThan(compress_from_chars)
})

test('a large board opens with its message deflated, for a page that can read it', async () => {
  const port = server.port as number

  // Eighty strokes of eighty points: more than the bound, and not one repeated byte run.
  for (let i = 0; i < 80; i++) {
    const id = `shape:stroke${i}`
    await test_pen_draw(port, id, () => board.shapes().length > i, board_default_id, stroke(id, i))
  }

  const plain = await wire_frames(port, sync('plain'), connect, 1, false)
  expect(plain.agreed).toBe(false)
  expect(plain.frames[0]!.compressed).toBe(false)
  expect(plain.frames[0]!.bytes).toBeGreaterThan(compress_from_chars)

  const deflated = await wire_frames(port, sync('deflated'), connect, 1)
  expect(deflated.agreed).toBe(true)
  expect(deflated.frames[0]!.compressed).toBe(true)
  expect(deflated.frames[0]!.bytes).toBeLessThan(plain.frames[0]!.bytes / 2)
})

test('the room is given one socket for each connection, and only large sends compress', () => {
  const sent: [number, boolean | undefined][] = []
  const socket = {
    readyState: 1,
    send: (data: string, compress?: boolean) => void sent.push([data.length, compress]),
    close: () => {},
  }
  const minimal = socket_minimal(socket)
  expect(socket_minimal(socket)).toBe(minimal)
  expect(socket_minimal({ ...socket })).not.toBe(minimal)
  minimal.send('x'.repeat(compress_from_chars - 1))
  minimal.send('x'.repeat(compress_from_chars))
  expect(sent).toEqual([
    [compress_from_chars - 1, false],
    [compress_from_chars, true],
  ])
  expect(minimal.readyState).toBe(1)
})

test('only a page that asked is sent a drawing in parts', () => {
  const sent: string[] = []
  const socket = { readyState: 1, send: (data: string) => void sent.push(data), close: () => {} }
  const control = { id: 'season', kind: 'choice', label: 'Season', options: [] as object[] }
  control.options.push({ value: 'summer', label: 'Summer' }, { value: 'winter', label: 'Winter' })
  const winter = { view: { visible_when: [{ control: 'season', values: ['winter'] }] } }
  const shape = (id: string, index: string, meta: object) =>
    ['put', { id, typeName: 'shape', parentId: 'page:page', index, meta }] as const
  const opening = JSON.stringify({
    type: 'connect',
    hydrationType: 'wipe_all',
    serverClock: 3,
    diff: {
      'document:document': ['put', { typeName: 'document', meta: { view_controls: [control] } }],
      'shape:low': shape('shape:low', 'a1', {}),
      'shape:winter': shape('shape:winter', 'a2', winter),
      'shape:high': shape('shape:high', 'a3', {}),
    },
  })
  socket_minimal(socket).send(opening)
  expect(sent).toEqual([opening])
  socket_minimal({ ...socket }, true).send(opening)
  expect(sent).toHaveLength(3)
  expect(JSON.parse(sent[1]!)).toMatchObject({ type: 'connect', parts: 1 })
  expect(Object.keys(JSON.parse(sent[2]!).data.diff)).toEqual(['shape:winter'])
})

function stroke(id: string, n: number): TLRecord {
  const points = Array.from({ length: 80 }, (_, i) => ({
    x: Math.round(Math.sin(i * 0.37 + n) * 9000) / 100,
    y: Math.round(Math.cos(i * 0.53 + n * 1.7) * 9000) / 100,
    z: 0.5,
  }))
  return {
    id,
    typeName: 'shape',
    type: 'draw',
    x: n,
    y: n,
    rotation: 0,
    index: index_key(n),
    parentId: 'page:page',
    isLocked: false,
    opacity: 1,
    meta: {},
    props: {
      color: 'black',
      fill: 'none',
      dash: 'draw',
      size: 's',
      segments: segments_free(points),
      isComplete: true,
      isClosed: false,
      isPen: true,
      scale: 1,
      scaleX: 1,
      scaleY: 1,
    },
  } as unknown as TLRecord
}
