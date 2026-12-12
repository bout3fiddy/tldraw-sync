// A native board through the routes a host and a paired iPad use: one shared scene, edited by
// the agent with its binding and taken back by the iPad's Undo through its pairing. Boards run
// on simulated disks in virtual time, so every crash point below is replayed exactly.

import { record_packed, segment_points, segments_free } from '../shared/ink_points'
import { afterEach, expect, test } from 'bun:test'
import {
  createTLSchema,
  PageRecordType,
  TLDOCUMENT_ID,
  toRichText as schema_text,
} from '@tldraw/tlschema'
import { assert } from '../shared/assert'
import { native_view_controls_bytes_max, native_view_mark_bytes_max } from '../shared/constants'
import { document_hash } from '../shared/document_hash'
import { wake_frame } from './local_wake'
import { request_frame, request_line } from '../shared/request_stream'
import {
  native_marker_read,
  native_trail_key,
  native_trail_max,
  native_trail_read,
} from '../shared/native_scene'
import { whiteboard_protocol } from '../shared/whiteboard'
import {
  registry_environment_simulated,
  type SimulatedRegistryEnvironment,
} from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import type { Board } from './board'
import { BoardRegistry } from './board_registry'
import { whiteboard_route } from './http_whiteboard'
import { record_canonical, type SceneRecord } from './native_room_view'
import { journal_read } from './native_scene'
import { edit_defaults_load } from './native_edit_fill'
import { revisions_retained_max } from './native_edit_revision'
import { createHmac } from 'node:crypto'
import schema_4_2_3 from '../../tests/fixtures/legacy/room_schema_4_2_3.json'
import { envelope_decode, envelope_encode } from './storage'

const key = '2'.repeat(64)
const owner = 'native-owner'
const page_id = PageRecordType.createId('page')
const schema = createTLSchema()
const sync_protocol_version = 8

type Point = { x: number; y: number; z: number }
type Json = Record<string, any>

const rough_points: Point[] = [
  { x: 0, y: 0, z: 0.31 },
  { x: 98, y: 3, z: 0.47 },
  { x: 101, y: 77, z: 0.52 },
  { x: 2, y: 80, z: 0.29 },
  { x: 1, y: 2, z: 0.44 },
]
const tidy_points: Point[] = [
  { x: 0, y: 0, z: 0.5 },
  { x: 100, y: 0, z: 0.5 },
  { x: 100, y: 80, z: 0.5 },
  { x: 0, y: 80, z: 0.5 },
  { x: 0, y: 0, z: 0.5 },
]

function stroke(id: string, points: Point[], x = 100): SceneRecord {
  return {
    id,
    typeName: 'shape',
    type: 'draw',
    x,
    y: 100,
    rotation: 0,
    index: 'a1',
    parentId: page_id,
    isLocked: false,
    opacity: 1,
    meta: {},
    props: {
      color: 'black',
      fill: 'none',
      dash: 'draw',
      size: 'm',
      segments: segments_free(points),
      isComplete: true,
      isClosed: false,
      isPen: true,
      scale: 1,
      scaleX: 1,
      scaleY: 1,
    },
  }
}

function request(
  action: string,
  token: string,
  data?: object,
  origin?: string,
  speaker = owner,
): Request {
  const body = data ? JSON.stringify(data) : undefined
  return new Request(`http://127.0.0.1/api/whiteboard/${action}`, {
    method: data ? 'POST' : 'GET',
    body,
    headers: {
      authorization: `Bearer ${token}`,
      'x-board-owner': speaker,
      ...(body
        ? { 'content-type': 'application/json', 'content-length': `${Buffer.byteLength(body)}` }
        : {}),
      ...(origin ? { origin } : {}),
    },
  })
}

type Native = {
  readonly env: SimulatedRegistryEnvironment
  registry: BoardRegistry
  session: string
  host: string
  pad: string
  run: (request: Request) => Promise<Response>
}

const registries: BoardRegistry[] = []

afterEach(() => {
  for (const registry of registries.splice(0)) registry.destroy()
})

async function native_linked(name = owner): Promise<Native> {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  registries.push(registry)
  env.disk.write_atomic('whiteboard.key', Buffer.from(key))
  const fields = { owner: name, protocol: whiteboard_protocol }
  const response = await whiteboard_route(
    request('link', key, fields),
    registry,
    'default',
    key,
    true,
  )
  const binding = (await response.json()) as Json
  expect(binding.native).toBe(true)
  const session = String(binding.session)

  // The chat credential earlier boards issued: retired, it is only a stray bearer now.
  const pad = createHmac('sha256', key).update(`event:${session}:${name}`).digest('hex')
  const native: Native = { env, registry, session, host: String(binding.token), pad, run: null! }
  native.run = (request: Request) => whiteboard_route(request, native.registry, session, key, true)
  return native
}

function board_of(native: Native): Board {
  const lookup = native.registry.board(native.session)
  assert(lookup.kind === 'board', 'the native board opens')
  return lookup.board
}

// An orderly stop saves everything; a crash keeps only what was on disk.
function restart(native: Native, orderly: boolean): void {
  const index = registries.indexOf(native.registry)
  assert(index >= 0, 'the registry is open')
  registries.splice(index, 1)

  if (orderly) native.registry.close()
  else native.registry.destroy()

  native.registry = BoardRegistry.open(native.env)
  registries.push(native.registry)
}

// Runs the board's timers, such as its debounced save, until none is due.
function timers_settle(native: Native): void {
  const time = native.env.time as VirtualTime
  let ran = 0

  while (ran < 100 && time.run_next(time.now_ms() + 60_000)) ran += 1

  assert(ran < 100, 'the timers settle')
}

// The iPad's sync connection, as the room sees one: a connect, then whole-record pushes.
function human(board: Board) {
  const socket = { readyState: 1, send: (_data: string) => {}, close: () => {} }
  let clock = 0
  const send = (message: object) =>
    board.session_message('ipad-test', socket as never, JSON.stringify(message))
  assert(board.session_open('ipad-test', 'draw', socket as never), 'the iPad connects')
  send({
    type: 'connect',
    connectRequestId: 'connect',
    lastServerClock: 0,
    protocolVersion: sync_protocol_version,
    schema: schema.serialize(),
  })
  return (record: SceneRecord) => {
    clock += 1
    send({ type: 'push', clientClock: clock, diff: { [record.id]: ['put', record] } })
  }
}

function record(board: Board, id: string): SceneRecord | undefined {
  return board.shapes().find((shape) => shape.id === id) as SceneRecord | undefined
}

// A stroke's samples as the board keeps them, and what plain points become once kept.
const kept_points = (record: unknown) =>
  segment_points(((record as { props: Json }).props as Json).segments[0])
const packed = (points: { x: number; y: number; z: number }[]) =>
  segment_points(segments_free(points)[0]!)

async function scene(native: Native): Promise<Json> {
  const response = await native.run(request(`native/scene`, native.host))
  expect(response.status).toBe(200)
  return (await response.json()) as Json
}

async function tidy_edit(native: Native, request_id = 'tidy-request-1'): Promise<Json> {
  const read = await scene(native)
  const rough = read.records.find((r: SceneRecord) => r.id === 'shape:rough') as SceneRecord
  const props = rough.props as Json
  const tidied = {
    ...rough,
    props: { ...props, segments: [{ type: 'free', points: tidy_points }] },
  }
  return {
    request_id,
    base_sequence: read.base_sequence,
    adds: [],
    updates: [{ record: tidied, base_hash: read.hashes['shape:rough'] }],
    deletes: [],
  }
}

test('selected sends survive changes and restart without sharing other shapes', async () => {
  const native = await native_linked()
  const { session } = native
  const push = human(board_of(native))
  const chosen = stroke('shape:selected', tidy_points)
  push(chosen)
  push(stroke('shape:private', rough_points))
  const selection = { session, ids: [chosen.id], hash: document_hash([chosen]) }
  const send = {
    kind: 'sketch_notify',
    request_id: '00000000-0000-7000-8000-000000000001',
    include_sketch: false,
    selection,
  }
  const submit = (body: object) => native.run(request(`event/v2?session=${session}`, '', body))

  for (const bad of [
    null,
    { ...selection, session: 'default' },
    { ...selection, ids: [] },
    { ...selection, ids: [chosen.id, chosen.id] },
    { ...selection, ids: Array(17).fill(chosen.id) },
    { ...selection, ids: ['page:page'] },
  ]) {
    expect((await submit({ ...send, selection: bad })).status).toBe(400)
  }

  const gone = { ...selection, ids: ['shape:gone'] }
  expect((await submit({ ...send, selection: gone })).status).toBe(409)
  const huge = { ...chosen, meta: { note: 'x'.repeat(12288) } }
  push(huge)
  expect((await submit(send)).status).toBe(413)
  expect(board_of(native).events.latest()).toBeUndefined()
  push(chosen)
  const receipt = await (await submit(send)).json()
  expect(receipt).toMatchObject({ selection })
  expect(receipt).not.toHaveProperty('selected_shapes')
  push({ ...chosen, x: 450 })
  restart(native, true)
  expect(await (await submit(send)).json()).toEqual(receipt)
  expect(
    (await submit({ ...send, request_id: '00000000-0000-7000-8000-000000000002' })).status,
  ).toBe(409)
  const changed = { ...selection, ids: ['shape:private'] }
  expect((await submit({ ...send, selection: changed })).status).toBe(409)
  const [event] = board_of(native).events.poll()
  const binding = { session, token: native.host, owner }
  expect(JSON.parse(wake_frame(session, event!))).toEqual({
    version: 1,
    session,
    id: event!.id,
    kind: send.kind,
    request_id: send.request_id,
    include_sketch: false,
    selection,
    selected_shapes: [chosen],
  })
  const frame = request_frame(session, owner, event!)
  const line = request_line(frame, binding)!
  expect(JSON.parse(line)).toMatchObject({
    selected_shapes: [chosen],
    selection,
    include_sketch: false,
  })
  expect(line).not.toContain('shape:private')
  expect(JSON.parse(line).text).toContain('Do not fetch')
  expect(
    request_line(JSON.stringify({ ...JSON.parse(line), selected_shapes: [huge] }), binding),
  ).toBeNull()
})

test('an ordinary link is native and the older host alias reopens it', async () => {
  const native = await native_linked()
  const again = request('link', key, { owner, protocol: whiteboard_protocol, native: true })
  again.headers.set('x-binding-session', native.session)
  again.headers.set('x-binding-proof', `Bearer ${native.host}`)
  const relinked = await whiteboard_route(again, native.registry, 'default', key, true)
  expect(((await relinked.json()) as Json).session).toBe(native.session)
  expect(board_of(native).native).not.toBe(null)

  for (const retired of ['publish', 'preview', 'snapshot', 'preview-image']) {
    const body = retired === 'publish' || retired === 'preview' ? {} : undefined
    expect((await native.run(request(retired, native.host, body))).status).toBe(404)
  }
})

test('a host edit awaiting its body cannot write a deleted room', async () => {
  const native = await native_linked()
  const add = stroke('shape:new-box', rough_points)
  const edit = { base_sequence: 1, adds: [add], updates: [], deletes: [], request_id: 'late_edit' }
  const waiting = native.run(request('native/edit', native.host, edit))
  expect(native.registry.remove(native.session)).toBe('removed')
  expect((await waiting).status).toBe(404)
  expect(native.env.disk_exists(native.session)).toBe(false)
})

test('a page on the board takes an agent tidy of a stroke back exactly', async () => {
  const native = await native_linked()
  const push = human(board_of(native))
  push(stroke('shape:rough', rough_points))
  const original = record_canonical(record(board_of(native), 'shape:rough')!)
  const edit = await tidy_edit(native)

  // Only the host's binding edits: not a visitor's stray bearer, nor a page of another origin.
  expect((await native.run(request('native/edit', native.pad, edit))).status).toBe(403)
  const crossing = request('native/edit', native.host, edit, 'http://elsewhere')
  expect((await native.run(crossing)).status).toBe(403)
  const written = (await (
    await native.run(request('native/edit', native.host, edit))
  ).json()) as Json
  expect([written.result, written.sequence, written.reverts]).toEqual(['written', 1, null])
  const tidied = record(board_of(native), 'shape:rough')!
  expect(kept_points(tidied)).toEqual(packed(tidy_points))
  const document = board_of(native)['room'].getRecord(TLDOCUMENT_ID)
  expect(native_marker_read(document?.meta)).toEqual({ sequence: 1, reverts: null })

  // A page on this board reverts by naming it, with or without a bearer of any kind. Not a
  // page of another origin, one naming another board, or one naming none.
  const address = `native/revert?session=${native.session}`
  const revert = (token: string, sequence: number, route = address, origin?: string) =>
    native.run(request(route, token, { sequence }, origin))
  expect((await revert(native.pad, 1, address, 'http://elsewhere')).status).toBe(403)
  expect((await revert(native.pad, 1, 'native/revert?session=abcdabcdabcdabcd')).status).toBe(403)
  expect((await revert(native.pad, 1, 'native/revert')).status).toBe(403)
  expect(record(board_of(native), 'shape:rough')).toEqual(tidied)

  const undone = (await (await revert('3'.repeat(64), 1)).json()) as Json
  expect([undone.sequence, undone.reverts]).toEqual([2, 1])
  expect(record_canonical(record(board_of(native), 'shape:rough')!)).toBe(original)
  const redone = (await (await revert(native.pad, 2)).json()) as Json
  expect([redone.sequence, redone.reverts]).toEqual([3, 2])
  expect(record(board_of(native), 'shape:rough')).toEqual(tidied)
  expect(((await (await revert(native.pad, 1)).json()) as Json).code).toBe('already_reverted')

  // A stale read is refused whole: the person moved the stroke since the agent read it.
  const stale = await tidy_edit(native, 'tidy-request-2')
  push({ ...record(board_of(native), 'shape:rough')!, x: 140 })
  const conflict = (await (
    await native.run(request('native/edit', native.host, stale))
  ).json()) as Json
  expect(conflict.code).toBe('conflict')
  expect(conflict.conflicts).toEqual([
    { id: 'shape:rough', reason: 'stale_base', related_id: null },
  ])
  expect(record(board_of(native), 'shape:rough')!.x).toBe(140)
})

test('a retried edit is answered from the journal across a restart, never twice', async () => {
  const native = await native_linked()
  const read = await scene(native)
  const box = { ...stroke('shape:new-box', tidy_points, 400) }
  const edit = {
    request_id: 'add-box-0001',
    base_sequence: read.base_sequence,
    adds: [box],
    updates: [],
    deletes: [],
  }
  const first = (await (await native.run(request('native/edit', native.host, edit))).json()) as Json
  expect(first.result).toBe('written')
  const minted = first.minted

  // An orderly restart: the same request is a replay, naming the same box.
  restart(native, true)
  const replay = (await (
    await native.run(request('native/edit', native.host, edit))
  ).json()) as Json
  expect([replay.result, replay.sequence, replay.minted]).toEqual(['replayed', 1, minted])
  expect(board_of(native).shapes()).toHaveLength(1)
  const reused = { ...edit, adds: [{ ...box, x: 9 }] }
  const reuse = (await (
    await native.run(request('native/edit', native.host, reused))
  ).json()) as Json
  expect(reuse.code).toBe('request_id_reused')

  // Once the revision has expired, the board cannot tell whether the request ran: it refuses.
  for (let index = 0; index < revisions_retained_max; index += 1) {
    const base = (await scene(native)).base_sequence
    const other = {
      ...edit,
      request_id: `other-${index}-0000`,
      base_sequence: base,
      adds: [{ ...box, x: index * 10 }],
    }
    expect((await native.run(request('native/edit', native.host, other))).status).toBe(200)
  }

  const shapes_count = board_of(native).shapes().length
  const late = (await (await native.run(request('native/edit', native.host, edit))).json()) as Json
  expect(late.code).toBe('replay_expired')
  expect(board_of(native).shapes()).toHaveLength(shapes_count)
})

// Every save an edit makes, crashed in turn: the intent, the room, the settled journal, and
// last a crash just after the acknowledgement. After the restart the edit is either applied and
// remembered, or absent and unacknowledged; a retry lands it exactly once.
test('a crash at any save leaves the edit acknowledged or absent; a retry lands once', async () => {
  for (let crash_at = 0; crash_at <= 3; crash_at += 1) {
    const native = await native_linked()
    const push = human(board_of(native))
    push(stroke('shape:rough', rough_points))
    timers_settle(native)
    const edit = await tidy_edit(native)
    const config = (await scene(native)).view_controls
    const controls = [{ id: 'labels', label: 'Labels', kind: 'toggle' }]
    edit.view_controls = { ...config, controls }
    edit.updates[0].record.meta = { view: { on_tap: { control: 'labels', value: 'on' } } }
    const disk = native.env.disks.get(native.session)!
    let writes = 0
    disk.on_write = () => {
      writes += 1
      disk.write_fault_armed = writes === crash_at
    }
    disk.write_fault_armed = crash_at === 0
    const answer = await native.run(request('native/edit', native.host, edit))
    expect(answer.status).toBe(crash_at === 3 ? 200 : 503)
    disk.on_write = () => undefined
    disk.write_fault_armed = false

    // The process dies; everything in memory is lost, the disk is what is left.
    restart(native, false)
    const points = kept_points(record(board_of(native), 'shape:rough')!)
    const landed = crash_at >= 2
    expect(points).toEqual(packed(landed ? tidy_points : rough_points))
    expect((await scene(native)).view_controls.controls).toEqual(landed ? controls : [])
    const retry = (await (
      await native.run(request('native/edit', native.host, edit))
    ).json()) as Json
    expect([retry.result, retry.sequence]).toEqual([landed ? 'replayed' : 'written', 1])
    expect(kept_points(record(board_of(native), 'shape:rough')!)).toEqual(packed(tidy_points))
    expect(board_of(native).shapes()).toHaveLength(1)
    const reverted = await native.run(
      request(`native/revert?session=${native.session}`, native.pad, { sequence: 1 }),
    )
    expect(reverted.status).toBe(200)
    expect((await scene(native)).view_controls).toEqual(config)
  }
})

// A delete leaves no record at the write clock, and a restart empties the room's tombstones, so
// the only evidence of a delete-only edit that crashed before its settle is the document marker
// its push wrote. Each crash point is replayed; the retry is answered once and never reapplied.
test('a delete-only edit crashed before its settle is still known after a restart', async () => {
  for (let crash_at = 0; crash_at <= 3; crash_at += 1) {
    const native = await native_linked()
    human(board_of(native))(stroke('shape:rough', rough_points))
    timers_settle(native)
    const read = await scene(native)
    const edit = {
      request_id: 'delete-rough-1',
      base_sequence: read.base_sequence,
      adds: [],
      updates: [],
      deletes: [{ id: 'shape:rough', base_hash: read.hashes['shape:rough'] }],
    }
    const disk = native.env.disks.get(native.session)!
    let writes = 0
    disk.on_write = () => {
      writes += 1
      disk.write_fault_armed = writes === crash_at
    }
    disk.write_fault_armed = crash_at === 0
    const answer = await native.run(request('native/edit', native.host, edit))
    expect(answer.status).toBe(crash_at === 3 ? 200 : 503)
    disk.on_write = () => undefined
    disk.write_fault_armed = false
    restart(native, false)

    // The room on disk decides: the delete landed exactly when the room was saved with it.
    const landed = crash_at >= 2
    expect(record(board_of(native), 'shape:rough') === undefined).toBe(landed)
    const retry = (await (
      await native.run(request('native/edit', native.host, edit))
    ).json()) as Json
    expect([retry.result, retry.sequence]).toEqual([landed ? 'replayed' : 'written', 1])
    expect(board_of(native).shapes()).toHaveLength(0)

    // A restart forgets when the stroke was deleted, so the board cannot prove nobody drew it
    // again since: that revert is refused and nothing is resurrected. A delete made in this
    // lifetime still reverts, under the next sequence, so no sequence is ever named twice.
    const undone = (await (
      await native.run(
        request(`native/revert?session=${native.session}`, native.pad, { sequence: 1 }),
      )
    ).json()) as Json
    const changed_since = [{ id: 'shape:rough', reason: 'changed_since', related_id: null }]
    expect(landed ? [undone.code, undone.conflicts] : [undone.sequence, undone.reverts]).toEqual(
      landed ? ['conflict', changed_since] : [2, 1],
    )
    expect(board_of(native).shapes()).toHaveLength(landed ? 0 : 1)
    const marker = native_marker_read(board_of(native)['room'].getRecord(TLDOCUMENT_ID)?.meta)
    expect(marker).toEqual(landed ? { sequence: 1, reverts: null } : { sequence: 2, reverts: 1 })
  }
})

test('only the guarded controls field is editable; a later human tap pins its option', async () => {
  const native = await native_linked()
  const board = board_of(native)
  const push = human(board)
  const document = board['room'].getRecord(TLDOCUMENT_ID)!
  push({ ...document, meta: { private_note: 'keep' } })
  const blank = await scene(native)
  expect(JSON.stringify(blank)).not.toContain('private_note')
  const controls = [{ kind: 'toggle', id: 'extra', label: 'Extra' }]
  const edit = {
    request_id: 'add-extra',
    base_sequence: blank.base_sequence,
    adds: [],
    updates: [],
    deletes: [],
    view_controls: { ...blank.view_controls, controls },
  }
  const send = (body: Json, token = native.host) => native.run(request('native/edit', token, body))

  for (const extra of [
    { document },
    { view_controls: { ...edit.view_controls, meta: { bad: true } } },
    { updates: [{ record: document, base_hash: blank.view_controls.base_hash }] },
    { deletes: [{ id: TLDOCUMENT_ID, base_hash: blank.view_controls.base_hash }] },
  ]) {
    expect((await send({ ...edit, ...extra })).status).toBe(400)
  }

  expect((await send(edit, native.pad)).status).toBe(403)
  expect(await scene(native)).toEqual(blank)
  expect((await send(edit)).status).toBe(200)
  const changed = await scene(native)
  expect(changed.view_controls.controls).toEqual(controls)
  const read_meta = () => board['room'].getRecord(TLDOCUMENT_ID)!.meta
  expect(read_meta().private_note).toBe('keep')
  expect(native_marker_read(read_meta())).toEqual({ sequence: 1, reverts: null })
  const revert = () =>
    native.run(
      request(`native/revert?session=${native.session}`, '', {
        sequence: 1,
      }),
    )
  const shape = stroke('shape:new-tap', rough_points)
  push({ ...shape, meta: { view: { on_tap: { control: 'extra', value: 'on' } } } })
  const pinned = await scene(native)
  expect((await (await revert()).json()).conflicts[0].reason).toBe('invalid_view')
  expect(await scene(native)).toEqual(pinned)
  push(shape)
  expect((await revert()).status).toBe(200)
  expect(read_meta().private_note).toBe('keep')
  expect(read_meta()).not.toHaveProperty('view_controls')
  expect(native_marker_read(read_meta())).toEqual({ sequence: 2, reverts: 1 })
})

test('native controls at the byte limit scope ink; one extra byte rejects the edit', async () => {
  const native = await native_linked()
  const blank = await scene(native)
  const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v))
  const flag = { id: 'f'.repeat(40), kind: 'toggle', label: '界' }
  const count = Math.floor((native_view_controls_bytes_max - 1) / (bytes(flag) + 1))
  const controls = Array.from({ length: count }, (_, i) => ({
    ...flag,
    id: `f${String(i).padStart(39, '0')}`,
  }))
  let spare = native_view_controls_bytes_max - bytes(controls)

  for (const control of controls) {
    const pad = Math.min(59, spare)
    control.label += 'x'.repeat(pad)
    spare -= pad

    if (spare === 0) break
  }

  expect(bytes(controls)).toBe(native_view_controls_bytes_max)
  const visible_when = controls.map(({ id }) => ({ control: id, values: ['off'] }))
  expect(bytes({ visible_when })).toBeLessThanOrEqual(native_view_mark_bytes_max)
  const ink = { ...stroke('shape:new-ink', rough_points), meta: { view: { visible_when } } }
  const send = () =>
    native.run(
      request('native/edit', native.host, {
        request_id: 'byte-boundary',
        base_sequence: blank.base_sequence,
        view_controls: { ...blank.view_controls, controls },
        adds: [ink],
        updates: [],
        deletes: [],
      }),
    )
  const last = controls[count - 1]!
  last.label += 'x'
  const refused = await send()
  expect(refused.status).toBe(400)
  expect((await refused.json()).errors.join(' ')).toContain(`${native_view_controls_bytes_max}`)
  expect(await scene(native)).toEqual(blank)
  last.label = flag.label
  expect((await send()).status).toBe(200)
  restart(native, true)
  const saved = await scene(native)
  expect(saved.view_controls.controls).toEqual(controls)
  expect(saved.records.find((r: Json) => r.type === 'draw').meta.view).toEqual({ visible_when })
})

test('malformed page-authored controls cannot crash undo or leak document fields', async () => {
  const native = await native_linked()
  const board = board_of(native)
  const read = await scene(native)
  const edit = {
    request_id: 'add-toggle',
    base_sequence: read.base_sequence,
    adds: [],
    updates: [],
    deletes: [],
    view_controls: {
      ...read.view_controls,
      controls: [{ kind: 'toggle', id: 'extra', label: 'Extra' }],
    },
  }
  expect((await native.run(request('native/edit', native.host, edit))).status).toBe(200)
  const document = board['room'].getRecord(TLDOCUMENT_ID)!
  human(board)({ ...document, meta: { view_controls: { private_note: 'keep' } } })
  const broken = await scene(native)
  expect(broken.view_controls).toBeNull()
  expect(JSON.stringify(broken)).not.toContain('private_note')
  const revert = request(`native/revert?session=${native.session}`, '', { sequence: 1 })
  expect((await native.run(revert)).status).toBe(409)
  expect(await scene(native)).toEqual(broken)
})

// An agent wrote an update as the bare record, and the board's process stopped on it.
test('an update without its record is refused, and the board stays up', async () => {
  const native = await native_linked()
  human(board_of(native))(stroke('shape:rough', rough_points))
  const read = await scene(native)
  const rough = read.records.find((r: SceneRecord) => r.id === 'shape:rough') as SceneRecord
  const send = (update: unknown) =>
    native.run(
      request('native/edit', native.host, {
        request_id: 'malformed-update',
        base_sequence: read.base_sequence,
        adds: [],
        updates: [update],
        deletes: [],
      }),
    )

  for (const update of [rough, { base_hash: read.hashes['shape:rough'] }, null, 7]) {
    expect((await send(update)).status).toBe(400)
  }

  expect(await scene(native)).toEqual(read)
  const tidy = request('native/edit', native.host, await tidy_edit(native))
  expect((await native.run(tidy)).status).toBe(200)
})

test('independent writers share CAS and Undo but not their edit replay keys', async () => {
  const native = await native_linked()
  const { session, registry } = native
  const joined = registry.change_members(key, session, 'Second')

  if (typeof joined === 'string' || !joined.member) throw Error('join failed')

  const member = joined.member
  const token = registry.credential(key, session, member.id)
  const second = (edit: Json) =>
    native.run(request('native/edit', token, edit, undefined, member.id))
  const initial = stroke('shape:rough', rough_points)
  human(board_of(native))(initial)
  const a = await tidy_edit(native)

  // Inject an operator action at the WAL write, after auth but before the room commit.
  const disk = native.env.disks.get(session)!
  const proof = registry.membership_revision(key, session)
  const refusals: unknown[] = []
  disk.on_write = (name) => {
    if (name === 'native.journal') {
      refusals.push(registry.change_members(key, session, null, 'initial', proof))
    }
  }
  expect((await native.run(request('native/edit', native.host, a))).status).toBe(200)
  expect(refusals).toEqual(['member_writing', 'member_writing'])
  disk.on_write = () => {}

  // Even identical request bytes from the second member are a new transaction, not a replay.
  expect((await second(a)).status).toBe(409)
  const b = await tidy_edit(native)
  b.updates[0].record.x = 500
  expect(await (await second(b)).json()).toMatchObject({ sequence: 2 })
  restart(native, false)
  expect(await (await second(b)).json()).toMatchObject({ sequence: 2 })
  const journal = journal_read(native.env.disk_board(session))!
  expect(journal.entries.map((entry) => entry.author?.id)).toEqual(['initial', member.id])
  expect(record(board_of(native), initial.id)?.x).toBe(500)
  const revert = (sequence: number) =>
    native.run(request(`native/revert?session=${session}`, '', { sequence }))
  expect((await revert(2)).status).toBe(200)
  expect(record(board_of(native), initial.id)).toEqual(record_packed(a.updates[0].record))
  expect((await revert(1)).status).toBe(200)
  expect(record(board_of(native), initial.id)).toEqual(initial)
  expect(board_of(native).events.outstanding()).toEqual([])
})

test('two edits read from the same bytes: one lands, the other is refused whole', async () => {
  const native = await native_linked()
  const push = human(board_of(native))
  push(stroke('shape:rough', rough_points))
  const first = await tidy_edit(native, 'concurrent-a')
  const second = await tidy_edit(native, 'concurrent-b')
  const moved = { ...second.updates[0].record, x: 600 }
  second.updates = [{ ...second.updates[0], record: moved }]
  const [a, b] = await Promise.all([
    native.run(request('native/edit', native.host, first)),
    native.run(request('native/edit', native.host, second)),
  ])
  expect([a.status, b.status]).toEqual([200, 409])
  expect(((await b.json()) as Json).conflicts[0].reason).toBe('stale_base')
  expect(record(board_of(native), 'shape:rough')!.x).toBe(100)
})

// A page that was away sees only the newest marker, so each revision's push also lists the
// retained revisions that lead to it. Checked on the room's own document, across a restart
// and past the retention bound, where the oldest are no longer named.
test('every revision writes the trail of retained revisions beside its marker', async () => {
  const native = await native_linked()
  const push = human(board_of(native))
  push(stroke('shape:rough', rough_points))
  const trail = () => {
    const meta = board_of(native)['room'].getRecord(TLDOCUMENT_ID)?.meta
    const marker = native_marker_read(meta)
    assert(marker !== null, 'a revision left its marker')
    return native_trail_read(meta, marker)
  }
  const revert = (sequence: number) =>
    native.run(request(`native/revert?session=${native.session}`, '', { sequence }))
  const edit = await tidy_edit(native)
  expect((await native.run(request('native/edit', native.host, edit))).status).toBe(200)
  expect(trail()).toEqual([{ sequence: 1, reverts: null }])
  expect((await revert(1)).status).toBe(200)
  const three = [
    { sequence: 1, reverts: null },
    { sequence: 2, reverts: 1 },
    { sequence: 3, reverts: 2 },
  ]
  restart(native, true)
  expect((await revert(2)).status).toBe(200)
  expect(trail()).toEqual(three)

  // A refused revert writes nothing: the trail still ends at the last revision applied.
  expect((await revert(1)).status).toBe(409)
  expect(trail()).toEqual(three)

  for (let sequence = 3; sequence <= native_trail_max + 1; sequence += 1) {
    expect((await revert(sequence)).status).toBe(200)
  }

  const full = trail()
  expect(full).toHaveLength(native_trail_max)
  expect([full![0], full!.at(-1)]).toEqual([
    { sequence: 3, reverts: 2 },
    { sequence: native_trail_max + 2, reverts: native_trail_max + 1 },
  ])
  const journal = journal_read(native.env.disk_board(native.session))!
  expect(journal.entries.map((entry) => entry.sequence)).toEqual(full!.map((r) => r.sequence))

  // A page may overwrite meta: a trail that no longer leads to the marker is not relied on.
  const meta = board_of(native)['room'].getRecord(TLDOCUMENT_ID)!.meta
  const marker = native_marker_read(meta)!
  const cut = { ...meta, [native_trail_key]: full!.filter((r) => r.sequence !== 5) }
  const long = { ...meta, [native_trail_key]: [{ sequence: 2, reverts: 1 }, ...full!] }
  const stale = { ...meta, [native_trail_key]: full!.slice(0, -1) }
  const forged = { ...meta, [native_trail_key]: full!.map((r) => ({ ...r, reverts: r.sequence })) }
  expect([cut, long, stale, forged, {}].map((m) => native_trail_read(m, marker))).toEqual([
    null,
    null,
    null,
    null,
    null,
  ])
})

// A board saved by the canvas library the app used before (4.2.3): strokes as lists of points,
// a room clock beside the document's, shapes without the fields added since. It opens, is
// brought up to date once, and is the same drawing; an agent still reads and writes points.
test('a board saved by the earlier canvas library opens as the same drawing', async () => {
  const native = await native_linked()
  const disk = native.env.disks.get(native.session)!
  restart(native, true)
  const decoded = envelope_decode(disk.read('board.snapshot')!, 'board')
  assert(decoded.ok, 'the saved board decodes')
  const saved = JSON.parse(new TextDecoder().decode(decoded.envelope.payload))
  const old_stroke = stroke('shape:rough', rough_points) as unknown as Json
  delete old_stroke.props.scaleX
  delete old_stroke.props.scaleY
  old_stroke.props.segments = [{ type: 'free', points: rough_points }]
  const earlier = {
    ...saved,
    clock: saved.documentClock + 7,
    schema: schema_4_2_3,
    documents: [...saved.documents, { state: old_stroke, lastChangedClock: saved.documentClock }],
  }
  const payload = new TextEncoder().encode(JSON.stringify(earlier))
  disk.write_atomic('board.snapshot', envelope_encode({ kind: 'board', label: '-', payload }))

  for (let opening = 0; opening < 2; opening += 1) {
    restart(native, true)
    const kept = record(board_of(native), 'shape:rough')!
    const props = kept.props as Json
    expect(typeof props.segments[0].path).toBe('string')
    expect([props.scaleX, props.scaleY]).toEqual([1, 1])
    expect(kept_points(kept)).toHaveLength(rough_points.length)
    expect(board_of(native).shapes()).toHaveLength(1)

    for (const [index, point] of kept_points(kept).entries()) {
      expect(Math.abs(point.x - rough_points[index]!.x)).toBeLessThan(0.5)
      expect(Math.abs(point.y - rough_points[index]!.y)).toBeLessThan(0.5)
    }
  }

  // The agent's side of the board is unchanged: points out, points in.
  const read = await scene(native)
  const seen = read.records.find((r: SceneRecord) => r.id === 'shape:rough') as Json
  expect(seen.props.segments[0].points).toHaveLength(rough_points.length)
  expect(seen.props.segments[0].path).toBeUndefined()
  const written = await native.run(request('native/edit', native.host, await tidy_edit(native)))
  expect(((await written.json()) as Json).result).toBe('written')
  expect(kept_points(record(board_of(native), 'shape:rough')!)).toEqual(packed(tidy_points))
})

// An agent can try an edit before making it, and write a shape's words plainly.
test('a dry run decides an edit and writes nothing; plain words become rich text', async () => {
  const native = await native_linked()
  const read = await scene(native)
  const box = (text: unknown) => ({
    ...stroke('shape:new-box', rough_points),
    type: 'geo',
    props: {
      geo: 'rectangle', dash: 'draw', url: '', w: 120, h: 60, growY: 0, scale: 1,
      flipX: false, flipY: false, labelColor: 'black', color: 'black', fill: 'none',
      size: 'm', font: 'draw', align: 'middle', verticalAlign: 'middle', text,
    },
  })
  const edit = (text: unknown, dry_run?: unknown) => ({
    request_id: 'boxed-request-1',
    base_sequence: read.base_sequence,
    adds: [box(text)],
    updates: [],
    deletes: [],
    ...(dry_run !== undefined && { dry_run }),
  })
  const run = async (body: object): Promise<Json> => {
    const response = await native.run(request('native/edit', native.host, body))
    return { status: response.status, ...((await response.json()) as Json) }
  }
  const before = board_of(native).native.revision
  expect(await run(edit('Gateway', true))).toMatchObject({ status: 200, result: 'checked' })
  expect(await run(edit('Gateway', true))).toMatchObject({ status: 200, result: 'checked' })

  // A record the room would refuse, and a flag that is not one, are refused the same way dry.
  expect(await run(edit(7, true))).toMatchObject({ status: 400, code: 'invalid_records' })
  expect((await run(edit('Gateway', 'yes'))).status).toBe(400)
  expect(board_of(native).native.revision).toBe(before)
  expect(board_of(native).shapes()).toEqual([])
  expect((await scene(native)).base_sequence).toBe(read.base_sequence)

  // The same request, not dry, is written once: the dry runs did not use its id up.
  const written = await run(edit('Gateway'))
  expect(written).toMatchObject({ status: 200, result: 'written' })
  const kept = record(board_of(native), written.minted[0].id)!.props as Json
  expect(kept.text).toBeUndefined()
  expect(kept.richText).toEqual(schema_text('Gateway'))
  expect(await run(edit('Gateway', true))).toMatchObject({ status: 200, result: 'replayed' })
})

// Each shape tldraw makes has its defaults without an editor, so a tldraw that changed that
// fails here, not on the first edit an agent sends.
test('tldraw gives the default props of every shape and binding it makes', async () => {
  const defaults = await edit_defaults_load()
  const shapes = ['group', 'text', 'draw', 'geo', 'note', 'line', 'frame', 'arrow', 'highlight']

  for (const type of [...shapes, 'image', 'bookmark', 'embed', 'video']) {
    expect([type, defaults.props('shape', type)]).not.toEqual([type, null])
  }

  expect(defaults.props('binding', 'arrow')).toMatchObject({ isPrecise: false, snap: 'none' })
  expect(defaults.props('shape', 'nonsense')).toBeNull()
  expect(defaults.indices_above('a1', 2)).toEqual(['a2', 'a3'])
})

// The routes' answer to an edit, with its status.
const edit_run = (native: Native) => async (body: object): Promise<Json> => {
  const response = await native.run(request('native/edit', native.host, body))
  return { status: response.status, ...((await response.json()) as Json) }
}

// An agent sends what it means, the board fills in the rest from tldraw, and answers with what
// the next edit needs: the hashes it wrote and the base to give. No scene read in between.
test('an edit is filled in from tldraw and answers with its hashes and the next base', async () => {
  const native = await native_linked()
  human(board_of(native))(stroke('shape:rough', rough_points))
  const read = await scene(native)
  const run = edit_run(native)
  const box = {
    typeName: 'shape', id: 'shape:new-a', type: 'geo', x: 0, y: 0,
    props: { w: 100, h: 60, text: 'hi' },
  }
  const line = {
    id: 'shape:new-line', type: 'line', x: 10, y: 10,
    props: { points: [{ x: 0, y: 0 }, { x: 100, y: 0 }] },
  }
  const label = { id: 'shape:new-b', type: 'text', props: { text: 'Gateway' } }
  const edit = {
    request_id: 'filled-request-1', base_sequence: read.base_sequence,
    adds: [box, line, label], updates: [], deletes: [],
  }
  const written = await run(edit)
  expect(written).toMatchObject({ status: 200, result: 'written', sequence: 1 })
  const ids = written.minted.map((pair: Json) => pair.id) as string[]
  const [a, l, b] = ids.map((id) => record(board_of(native), id)!) as Json[]

  // tldraw's own defaults, on the page, stacked above the stroke in the order given.
  const based = { parentId: page_id, rotation: 0, opacity: 1, isLocked: false, meta: {} }
  expect(a).toMatchObject(based)
  expect(a!.props).toMatchObject({ geo: 'rectangle', dash: 'draw', w: 100, h: 60, growY: 0 })
  expect(a!.props.richText).toEqual(schema_text('hi'))
  expect(b).toMatchObject({ x: 0, y: 0, props: { autoSize: true, font: 'draw' } })
  expect(['a1' < a!.index, a!.index < l!.index, l!.index < b!.index]).toEqual([true, true, true])
  const points = Object.values(l!.props.points as Json) as Json[]
  expect(points.map(({ x, y }) => ({ x, y }))).toEqual([{ x: 0, y: 0 }, { x: 100, y: 0 }])
  expect(points.every((point) => point.id === point.index)).toBe(true)
  expect(points[0]!.index < points[1]!.index).toBe(true)

  // The hashes are the scene's, and its base is the one to give next. A retry is the same.
  const after = await scene(native)
  expect(written.base_sequence).toBe(after.base_sequence)
  expect(written.hashes).toEqual(Object.fromEntries(ids.map((id) => [id, after.hashes[id]])))
  const replayed = await run(edit)
  expect(replayed).toMatchObject({ status: 200, result: 'replayed', sequence: 1 })
  expect([replayed.minted, replayed.hashes]).toEqual([written.minted, written.hashes])

  // An update names only what changes, from the hashes the edit gave; props merge.
  const box_id = ids[0]!
  const moved = await run({
    request_id: 'filled-request-2', base_sequence: written.base_sequence, adds: [], deletes: [],
    updates: [{
      record: { id: box_id, type: 'geo', x: 300, props: { w: 200 } },
      base_hash: written.hashes[box_id],
    }],
  })
  expect(moved).toMatchObject({ status: 200, result: 'written', sequence: 2 })
  const kept = record(board_of(native), box_id) as Json
  expect(kept).toMatchObject({ x: 300, y: 0, index: a!.index, props: { w: 200, h: 60 } })
  expect(kept.props.richText).toEqual(schema_text('hi'))
  expect(moved.hashes).toEqual({ [box_id]: (await scene(native)).hashes[box_id] })

  // A base behind the scene is fine while the records it names are as read.
  const behind = await run({
    request_id: 'filled-request-3', base_sequence: read.base_sequence, adds: [], deletes: [],
    updates: [{ record: { id: box_id, type: 'geo', y: 40 }, base_hash: moved.hashes[box_id] }],
  })
  expect(behind).toMatchObject({ status: 200, result: 'written', sequence: 3 })
})

// The room refuses a record with tldraw's own message, which names the field to fix.
test('a record the schema refuses is named with its field, written or tried', async () => {
  const native = await native_linked()
  const read = await scene(native)
  const run = edit_run(native)
  const edit = (dry_run: boolean) => ({
    request_id: 'zigzag-request', base_sequence: read.base_sequence, updates: [], deletes: [],
    adds: [{ id: 'shape:new-z', type: 'geo', props: { dash: 'zigzag' } }], dry_run,
  })

  for (const dry of [true, false]) {
    const refused = await run(edit(dry))
    expect(refused).toMatchObject({ status: 400, code: 'invalid_records' })
    expect(refused.reason).toContain('props.dash')
    expect(refused.reason).toContain('zigzag')
    expect(refused.reason.length).toBeLessThanOrEqual(400)
  }

  expect(board_of(native).shapes()).toEqual([])
})

// A delete names every record it would leave behind, nearest first, each with the hash its own
// delete needs, so one retry holds together. A delete is never carried on to them.
test('a delete that leaves records behind names each of them, and one retry lands', async () => {
  const native = await native_linked()
  const read = await scene(native)
  const run = edit_run(native)
  const group = (id: string, parentId?: string) => ({ id, type: 'group', ...(parentId && {
    parentId }) })
  const box = (id: string, parentId: string) => ({ id, type: 'geo', parentId })
  const drawn = await run({
    request_id: 'nested-request', base_sequence: read.base_sequence, updates: [], deletes: [],
    adds: [
      group('shape:new-outer'), box('shape:new-near', 'shape:new-outer'),
      group('shape:new-inner', 'shape:new-outer'), box('shape:new-deep', 'shape:new-inner'),
    ],
  })
  expect(drawn).toMatchObject({ status: 200, result: 'written' })
  const [outer, near, inner, deep] = drawn.minted.map((pair: Json) => pair.id) as string[]
  const removal = (id: string) => ({ id, base_hash: drawn.hashes[id] })
  const alone = {
    request_id: 'delete-request', base_sequence: drawn.base_sequence, adds: [], updates: [],
    deletes: [removal(outer!)],
  }
  const refused = await run(alone)
  expect(refused).toMatchObject({ status: 409, code: 'conflict', missing_count: 3 })
  expect(refused.message).toContain('missing')
  expect(refused.missing).toEqual([near, inner, deep].map((id) => removal(id!)))
  expect(board_of(native).shapes().length).toBe(4)

  const whole = { ...alone, deletes: [removal(outer!), ...refused.missing] }
  expect(await run(whole)).toMatchObject({ status: 200, result: 'written', hashes: {} })
  expect(board_of(native).shapes()).toEqual([])
})

// With more than one page, an added shape names the page it goes on.
test('an added shape without parentId needs one when the scene has two pages', async () => {
  const native = await native_linked()
  const second = PageRecordType.create({ name: 'Two', index: 'a2' as never })
  human(board_of(native))(second as unknown as SceneRecord)
  const read = await scene(native)
  expect(read.records.filter((r: SceneRecord) => r.typeName === 'page').length).toBe(2)
  const body = {
    request_id: 'paged-request', base_sequence: read.base_sequence, updates: [], deletes: [],
    adds: [{ id: 'shape:new-a', type: 'geo' }],
  }
  const refused = await edit_run(native)(body)
  expect(refused).toMatchObject({ status: 409, code: 'conflict' })
  expect(refused.conflicts.map((c: Json) => c.reason)).toEqual(['parent_required'])
  const named = { ...body, adds: [{ id: 'shape:new-a', type: 'geo', parentId: page_id }] }
  expect(await edit_run(native)(named)).toMatchObject({ status: 200, result: 'written' })
})

// An agent puts work on a page of its own: it adds the page, named, and moves shapes onto it in
// one edit, renames it later, and the iPad's Undo takes both back. Nobody's screen is turned.
test('an edit adds a named page, moves shapes to it, renames it; Undo takes it back', async () => {
  const native = await native_linked()
  human(board_of(native))(stroke('shape:rough', rough_points))
  const read = await scene(native)
  const run = edit_run(native)
  const page_of = async (id: string) =>
    ((await scene(native)).records as SceneRecord[]).find((r) => r.id === id) as Json | undefined
  const added = await run({
    request_id: 'page-request-1', base_sequence: read.base_sequence, deletes: [],
    adds: [
      { id: 'page:new-flow', name: 'Login flow' },
      { id: 'shape:new-note', type: 'text', parentId: 'page:new-flow', props: { text: 'Start' } },
    ],
    updates: [{
      record: { id: 'shape:rough', type: 'draw', parentId: 'page:new-flow' },
      base_hash: read.hashes['shape:rough'],
    }],
  })
  expect(added).toMatchObject({ status: 200, result: 'written', sequence: 1 })
  const [page, note] = added.minted.map((pair: Json) => pair.id) as string[]
  expect(page).toMatch(/^page:edit-/)
  const made = (await page_of(page!))!
  const started = { started_ms: expect.any(Number) }
  expect(made).toMatchObject({ typeName: 'page', name: 'Login flow', meta: started })
  const first = (await page_of(page_id))!
  expect(made.index > first.index).toBe(true)
  expect(record(board_of(native), 'shape:rough')!.parentId).toBe(page)
  expect(record(board_of(native), note!)!.parentId).toBe(page)

  const renamed = await run({
    request_id: 'page-request-2', base_sequence: added.base_sequence, adds: [], deletes: [],
    updates: [{ record: { id: page, name: 'Sign-in flow' }, base_hash: added.hashes[page!] }],
  })
  expect(renamed).toMatchObject({ status: 200, result: 'written', sequence: 2 })
  expect(await page_of(page!)).toMatchObject({ name: 'Sign-in flow', index: made.index })

  // The board opens again over a journal that holds pages: one that did not kept every board
  // from starting.
  restart(native, true)
  expect(await page_of(page!)).toMatchObject({ name: 'Sign-in flow', index: made.index })

  // A page is named on one line, has no type, and is not deleted by an edit.
  const wrong = async (body: Json) => {
    const base = { base_sequence: renamed.base_sequence, adds: [], updates: [], deletes: [] }
    return (await run({ ...base, ...body })).status
  }
  const hash = renamed.hashes[page!]
  expect(await wrong({ adds: [{ id: 'page:new-x', name: '' }] })).toBe(400)
  expect(await wrong({ adds: [{ id: 'page:new-x' }] })).toBe(400)
  expect(await wrong({ adds: [{ id: 'page:new-x', name: 'Two\nlines' }] })).toBe(400)
  expect(await wrong({ adds: [{ id: 'page:new-x', name: 'x'.repeat(61) }] })).toBe(400)
  expect(await wrong({ adds: [{ id: 'page:new-x', type: 'geo', name: 'Typed' }] })).toBe(400)
  expect(await wrong({ deletes: [{ id: page, base_hash: hash }] })).toBe(400)
  expect(await wrong({ adds: [{ id: 'binding:new-b', type: 'arrow', fromId: 'page:new-x',
    toId: 'shape:rough' }, { id: 'page:new-x', name: 'Bound' }] })).toBe(400)

  const revert = (sequence: number) =>
    native.run(request(`native/revert?session=${native.session}`, '', { sequence }))
  expect((await revert(2)).status).toBe(200)
  expect(await page_of(page!)).toMatchObject({ name: 'Login flow' })
  expect((await revert(1)).status).toBe(200)
  expect(await page_of(page!)).toBeUndefined()
  expect(record(board_of(native), 'shape:rough')!.parentId).toBe(page_id)
  expect(record(board_of(native), note!)).toBeUndefined()
})

// A board holds no more pages than tldraw's editor makes.
test('an edit that would put more than forty pages on a board is refused', async () => {
  const native = await native_linked()
  const read = await scene(native)
  const pages = (count: number, from = 0) =>
    Array.from({ length: count }, (_, n) => ({ id: `page:new-p${from + n}`, name: `P${from + n}` }))
  const run = edit_run(native)
  const body = {
    request_id: 'pages-full', base_sequence: read.base_sequence, updates: [], deletes: [],
  }
  const full = await run({ ...body, adds: pages(40) })
  expect(full).toMatchObject({ status: 409, code: 'conflict' })
  expect(full.conflicts.map((c: Json) => c.reason)).toEqual(['pages_full'])
  expect(full.message).toContain('40 pages')
  expect(await run({ ...body, request_id: 'pages-fit', adds: pages(39) })).toMatchObject({
    status: 200, result: 'written',
  })
})

test('a chat link keeps its page past undo expiry and restart', async () => {
  const native = await native_linked()
  const board = board_of(native)
  const second = PageRecordType.create({ name: 'Two', index: 'a2' as never })
  human(board)(second as unknown as SceneRecord)
  const sent = board.queue_event(null, {
    request_id: '00000000-0000-7000-8000-000000000001',
    include_sketch: false,
    text: 'Draw on Two.',
    page: page_id,
  })
  if (typeof sent === 'string') throw Error(sent)

  const id = board.events.poll()[0]!.id
  expect(board.event_ack(id, 'received')).toMatchObject({ state: 'received' })
  const run = edit_run(native)
  const draw = (base_sequence: number, parentId: string) => run({
    request_id: `draw-page-${base_sequence}`, base_sequence, updates: [], deletes: [],
    adds: [{ id: 'shape:new-box', type: 'geo', parentId }],
  })
  expect(await draw(1, second.id)).toMatchObject({ result: 'written' })
  const answer = board.event_ack(id, 'updated', 'Done.')
  expect(answer).toMatchObject({ page: page_id, canvas_page: second.id, revision_answered: 1 })

  // An older answer lacking the new field uses the edit while retained, then its request page.
  const older = { ...board.events.latest()!, canvas_page: undefined }
  expect(board.native.answer_page(older)).toBe(second.id)
  for (let i = 0; i < revisions_retained_max; i++) {
    expect(await draw(i + 2, page_id)).toMatchObject({ result: 'written' })
  }
  restart(native, true)
  expect(board_of(native).native.answer_page(older)).toBe(page_id)
  const chat = await native.run(request(`chat?session=${native.session}`, ''))
  expect((await chat.json()).items[0]).toMatchObject({ canvas_revision: 1, canvas_page: second.id })
})
