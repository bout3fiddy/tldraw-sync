import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BoardRegistry } from './board_registry'
import { idle_verdict_route } from './http_idle'
import { disk_open, session_storage } from './storage'
import { machine_key } from './whiteboard_keys'
import { idle_verdict_valid, type IdleVerdict } from '../shared/agent_idle'
import type { TimerHandle } from '../shared/time'

let root = ''
let registry: BoardRegistry | null = null

afterEach(() => {
  registry?.close()
  registry = null
  if (root !== '') fs.rmSync(root, { recursive: true, force: true })
  root = ''
})

function open_registry(clock: { now: number }) {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'idle-route-'))
  const disk = disk_open(root)
  const storage = session_storage(root)
  let seq = 1
  registry = BoardRegistry.open({
    time: {
      now_ms: () => clock.now,
      timeout_set: (fn, ms) => setTimeout(fn, ms) as unknown as TimerHandle,
      timeout_clear: (id) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
    },
    disk,
    ...storage,
    id_create: () => String(seq++).padStart(16, '1'),
  })
  return { registry, key: machine_key(disk) }
}

function add_agent(reg: BoardRegistry, key: string, board: string, label: string) {
  const rev = reg.membership_revision(key, board)
  const added = reg.change_members(key, board, label, undefined, rev)
  if (typeof added === 'string' || added.member === null) throw new Error(String(added))
  const unsub = reg.subscribe(board, () => {}, added.member.id)
  if (unsub === null) throw new Error('subscribe failed')
  return { member: added.member, unsub }
}

function answer_one(
  reg: BoardRegistry,
  board_id: string,
  member: { id: string; label: string },
  at_ms: number,
) {
  const opened = reg.board(board_id)
  if (opened.kind !== 'board') throw new Error('board open failed')
  const event_id = Bun.randomUUIDv7()
  const req_id = Bun.randomUUIDv7()
  const hash = opened.board.document_state().hash
  const queued = opened.board.events.queue('sketch_notify', hash, at_ms, event_id, {
    text: 'hello',
    request_id: req_id,
    include_sketch: false,
  })
  if (typeof queued === 'string') throw new Error(queued)
  opened.board.events.stream_next(new Set(), member)
  opened.board.events.ack(event_id, 'received', undefined, undefined, member.id)
  opened.board.events.ack(event_id, 'working', undefined, undefined, member.id)
  const done = opened.board.events.ack(
    event_id,
    'updated',
    'Done.',
    { revision: 0, now_ms: at_ms + 1000 },
    member.id,
  )
  expect(typeof done).toBe('object')
  return opened.board
}

describe('idle_verdict_route', () => {
  test('ranks agents across boards and tracks viewers and unread answers', async () => {
    const base_ms = Date.now()
    const clock = { now: base_ms }
    const { registry: reg, key } = open_registry(clock)
    const a = reg.create('One')
    const b = reg.create('Two')
    if (a.kind !== 'created' || b.kind !== 'created') throw new Error('create failed')

    const first = add_agent(reg, key, a.session.id, 'Finch')
    clock.now = base_ms + 10_000
    const second = add_agent(reg, key, b.session.id, 'Alder')
    const board_a = answer_one(reg, a.session.id, first.member, base_ms + 5_000)
    reg.follow.apply({
      kind: 'read',
      board: b.session.id,
      lanes: { [second.member.id]: 1 },
      writer: 'device-1234',
    })

    const r1 = idle_verdict_route(reg, a.session.id, first.member.id, { warm_min: 1, kept_min: 1 })
    expect(r1.status).toBe(200)
    const v1 = (await r1.json()) as IdleVerdict
    expect(idle_verdict_valid(v1)).toBe(true)
    expect(v1).toMatchObject({
      board_open: false,
      busy: false,
      unread: true,
      rank: 2,
      total: 2,
      warm: false,
      kept: false,
    })

    const r2 = idle_verdict_route(reg, b.session.id, second.member.id, { warm_min: 1, kept_min: 1 })
    const v2 = (await r2.json()) as IdleVerdict
    expect(v2).toMatchObject({ rank: 1, total: 2, warm: true, kept: true, unread: false })

    const fake_socket = { send() {}, close() {}, readyState: 1 }
    expect(board_a.session_open('viewer-1', 'draw', fake_socket)).toBe(true)
    const r3 = idle_verdict_route(reg, a.session.id, first.member.id, { warm_min: 1, kept_min: 1 })
    expect(((await r3.json()) as IdleVerdict).board_open).toBe(true)

    board_a.session_close('viewer-1', fake_socket)
    first.unsub()
    expect(idle_verdict_route(reg, a.session.id, first.member.id).status).toBe(409)
    second.unsub()
  })
})
