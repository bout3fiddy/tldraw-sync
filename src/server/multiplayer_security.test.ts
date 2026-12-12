// End-to-end security & isolation tests for board-scoped multiplayer:
// feature flag gate, knock-to-admit, deny-by-default guest gate, sync shape protection + script
// stripping, agent blindfold (native/scene + brief_text), people chat history isolation, frozen
// Draft & Approve (TOCTOU + text extraction + agent queueing), and immediate kick revocation.

import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test'
import { TLSyncClient } from '@tldraw/sync-core'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { atom, createTLSchema, createTLStore, type TLRecord, type TLStore } from 'tldraw'
import { brief_text, type SceneRecord } from '../cli/board_context'
import { feature_switch } from '../cli/features_kept'
import { sleep } from '../runtime/runtime'
import { board_default_id } from '../shared/board_session'
import { script_key } from '../shared/board_script'
import { guest_header, shape_guest_stamp, shape_is_guest } from '../shared/multiplayer'
import { time_real } from '../shared/time'
import { ClientSocket } from '../simulation/simulated_client'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { test_pen_draw } from '../simulation/test_pen'
import type { Board } from './board'
import { BoardRegistry } from './board_registry'
import { server_start, static_files_load } from './http'
import { guests_reset } from './http_guest_gate'
import { settings_serve } from './http_settings'
import { pairing_create } from './pairing'

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-mp-sec-'))
const statics = path.join(directory, 'static')
const machine_key = '07'.repeat(32)
const mac = { authorization: `Bearer ${machine_key}` }
let home = ''
let registry: BoardRegistry
let server: Awaited<ReturnType<typeof server_start>>
let origin = ''

fs.mkdirSync(statics)
fs.writeFileSync(path.join(statics, 'index.html'), '<!doctype html><html><title>B</title></html>')

beforeEach(async () => {
  home = path.join(fs.mkdtempSync(path.join(directory, 'run-')), 'home')
  settings_serve(home)
  guests_reset()
  registry = BoardRegistry.open(registry_environment_simulated(time_real))
  server = await server_start({
    registry,
    port: 0,
    hostname: '127.0.0.1',
    machine_key,
    static_files: static_files_load(statics),
    pairing: pairing_create('127.0.0.1', 5173),
    on_fatal: (error) => {
      throw error
    },
  })
  origin = `http://127.0.0.1:${server.port}`
})

afterEach(() => {
  guests_reset()
  server.stop(true)
  registry.destroy()
  settings_serve(null)
})

afterAll(() => {
  fs.rmSync(directory, { recursive: true })
})

const json_of = async (res: Response) => (await res.json()) as Record<string, unknown>

async function post(url: string, body: unknown, headers: Record<string, string> = {}) {
  return fetch(`${origin}${url}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

async function admit_guest(session: string, name: string) {
  const inv_res = await post(`/api/multiplayer/invite?session=${session}`, {}, mac)
  expect(inv_res.status).toBe(200)
  const { code } = (await json_of(inv_res)) as { code: string }

  const knock_res = await post('/api/multiplayer/knock', { code, name })
  expect(knock_res.status).toBe(200)
  const { id, secret } = (await json_of(knock_res)) as { id: string; secret: string }

  const admit_res = await post(`/api/multiplayer/admit?session=${session}`, { knock_id: id }, mac)
  expect(admit_res.status).toBe(200)
  const { guest } = (await json_of(admit_res)) as { guest: { id: string; name: string } }

  const poll_res = await post('/api/multiplayer/knock/poll', { id, secret })
  expect(poll_res.status).toBe(200)
  const cookie = poll_res.headers.get('set-cookie') ?? ''
  const token = /tldraw-sync-guest=([0-9a-f]{64})/.exec(cookie)?.[1] ?? ''
  expect(token.length).toBe(64)
  return { token, guest, headers: { [guest_header]: token } }
}

function shape_doc(id: string, text: string, meta: Record<string, unknown> = {}): TLRecord {
  return {
    id,
    typeName: 'shape',
    type: 'geo',
    x: 10,
    y: 20,
    rotation: 0,
    index: 'a2',
    parentId: 'page:page',
    isLocked: false,
    opacity: 1,
    meta,
    props: {
      w: 120,
      h: 40,
      geo: 'rectangle',
      color: 'blue',
      labelColor: 'black',
      fill: 'none',
      dash: 'draw',
      size: 'm',
      font: 'draw',
      align: 'middle',
      verticalAlign: 'middle',
      growY: 0,
      flipX: false,
      flipY: false,
      url: '',
      scale: 1,
      richText: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
      },
    },
  } as unknown as TLRecord
}

async function guest_sync_connect(session: string, token: string, sid: string) {
  const store = createTLStore({ schema: createTLSchema() })
  const url = `ws://127.0.0.1:${server.port}/sync?role=draw&session=${session}&sessionId=${sid}`
  const ws = new WebSocket(url, { headers: { [guest_header]: token } } as unknown as string[])
  const socket = new ClientSocket((msg) => ws.send(JSON.stringify(msg)), () => {})
  const closed = Promise.withResolvers<number>()
  ws.onmessage = (e) => socket.message_deliver(JSON.parse(String(e.data)) as object)
  ws.onopen = () => socket.status_set('online')
  ws.onclose = (e) => closed.resolve(e.code)
  const loaded = Promise.withResolvers<void>()
  const client = new TLSyncClient<TLRecord, TLStore>({
    store,
    socket,
    presence: atom('presence', null),
    didCancel: () => false,
    onLoad: () => loaded.resolve(),
    onSyncError: (reason) => loaded.reject(new Error(reason)),
  })
  await loaded.promise
  return {
    store,
    closed: closed.promise,
    close: () => {
      client.close()
      ws.close()
    },
  }
}

async function wait_for(check: () => boolean, limit = 150) {
  for (let i = 0; i < limit; i += 1) {
    if (check()) return
    await sleep(10)
  }
  throw new Error('condition timed out')
}

test('multiplayer returns 404 feature_off on all routes when switched off', async () => {
  feature_switch(home, 'multiplayer', false)
  const res = await fetch(`${origin}/api/multiplayer/name`, { headers: mac })
  expect(res.status).toBe(404)
  expect(await json_of(res)).toMatchObject({ code: 'feature_off' })

  const inv = await post(`/api/multiplayer/invite?session=${board_default_id}`, {}, mac)
  expect(inv.status).toBe(404)
  expect(await json_of(inv)).toMatchObject({ code: 'feature_off' })
})

test('deny-by-default guest gate blocks owner, agent, and cross-board routes', async () => {
  feature_switch(home, 'multiplayer', true)
  const created = registry.create('Second board')
  if (created.kind !== 'created') throw new Error('failed to create board')
  const other_id = created.session.id
  const { headers } = await admit_guest(board_default_id, 'Sam')

  expect((await fetch(`${origin}/api/multiplayer/me`, { headers })).status).toBe(200)
  expect(
    (await fetch(`${origin}/api/multiplayer/chat?session=${board_default_id}`, { headers })).status,
  ).toBe(200)

  const blocked = [
    ['GET', '/api/sessions'],
    ['GET', '/api/settings'],
    ['GET', '/api/devices'],
    ['GET', '/api/packs'],
    ['GET', '/api/multiplayer/name'],
    ['GET', `/api/multiplayer/chat?session=${other_id}`],
    ['POST', `/api/multiplayer/invite?session=${board_default_id}`],
    ['POST', `/api/multiplayer/kick?session=${board_default_id}`],
    ['POST', `/api/multiplayer/draft/decide?session=${board_default_id}`],
    ['POST', `/api/whiteboard/event/v2?session=${board_default_id}`],
    ['POST', `/api/whiteboard/agent/start?session=${board_default_id}`],
    ['GET', `/api/whiteboard/native/scene?session=${board_default_id}`],
  ] as const

  for (const [method, route] of blocked) {
    const res = await fetch(`${origin}${route}`, {
      method,
      headers: { ...headers, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
      body: method === 'POST' ? '{}' : undefined,
    })
    expect(res.status).toBe(403)
    expect(await json_of(res)).toMatchObject({ code: 'guest_forbidden' })
  }
})

function board_with_member(): { id: string; board: Board; owner: string; cred: string } {
  const created = registry.create('Shared Arch')
  if (created.kind !== 'created') throw new Error('expected board')
  const id = created.session.id
  const added = registry.change_members(machine_key, id, 'Birch')
  if (typeof added === 'string' || added.member === null) throw new Error('expected member')
  const lookup = registry.board(id)
  if (lookup.kind !== 'board') throw new Error('expected open board')
  const owner = added.member.id
  return { id, board: lookup.board, owner, cred: registry.credential(machine_key, id, owner) }
}

test('guest canvas locks owner shapes, strips scripts, and blindfolds agents', async () => {
  feature_switch(home, 'multiplayer', true)
  const { id, board, owner, cred } = board_with_member()
  await test_pen_draw(
    server.port!,
    'shape:owner1',
    () => board.shapes().some((s) => s.id === 'shape:owner1'),
    id,
    shape_doc('shape:owner1', 'Owner Architecture'),
  )

  const { token, guest, headers } = await admit_guest(id, 'Sam')
  const conn = await guest_sync_connect(id, token, 'g-sync-1')

  conn.store.put([
    shape_doc('shape:guest1', 'Guest idea'),
    shape_doc('shape:evil1', 'Malicious', { [script_key]: 'alert(1)' }),
  ])
  await wait_for(() => board.shapes().some((s) => s.id === 'shape:guest1'))
  await sleep(60)

  const g1 = board.shapes().find((s) => s.id === 'shape:guest1')
  expect(shape_guest_stamp(g1)).toEqual({ id: guest.id, name: 'Sam' })
  expect(board.shapes().find((s) => s.id === 'shape:evil1')).toBeUndefined()

  conn.store.remove(['shape:owner1' as TLRecord['id']])
  conn.store.put([shape_doc('shape:guest1', 'Forged owner', { [script_key]: 'pwn()' })])
  await sleep(80)

  expect(board.shapes().some((s) => s.id === 'shape:owner1')).toBe(true)
  const after = board.shapes().find((s) => s.id === 'shape:guest1') as Record<string, unknown>
  expect(shape_is_guest(after)).toBe(true)
  expect(script_key in ((after.meta as Record<string, unknown>) ?? {})).toBe(false)

  const scene_res = await fetch(`${origin}/api/whiteboard/native/scene?session=${id}`, {
    headers: { authorization: `Bearer ${cred}`, 'x-board-owner': owner },
  })
  expect(scene_res.status).toBe(200)
  const scene = (await json_of(scene_res)) as { records: Array<{ id: string }> }
  expect(scene.records.some((r) => r.id === 'shape:owner1')).toBe(true)
  expect(scene.records.some((r) => r.id === 'shape:guest1')).toBe(false)

  const page_rec: SceneRecord = { id: 'page:page', typeName: 'page', name: 'Page 1' }
  const brief = brief_text(
    {
      board: 'Arch',
      records: [page_rec, ...(board.shapes() as unknown as SceneRecord[])],
      agents: ['Birch'],
      chat: [],
    },
    new Date(0),
  )
  expect(brief).toContain('Owner Architecture')
  expect(brief).not.toContain('Guest idea')

  const kick_res = await post(`/api/multiplayer/kick?session=${id}`, { guest_id: guest.id }, mac)
  expect(kick_res.status).toBe(200)
  expect(await conn.closed).toBe(4002)
  const after_kick = await fetch(`${origin}/api/sessions`, { headers })
  expect(after_kick.status).toBe(401)
  expect(await json_of(after_kick)).toMatchObject({ code: 'guest_ended' })
  conn.close()
})

function open_new_board(name: string): { id: string; board: Board } {
  const created = registry.create(name)
  if (created.kind !== 'created') throw new Error('expected board')
  const id = created.session.id
  const lookup = registry.board(id)
  if (lookup.kind !== 'board') throw new Error('expected open board')
  return { id, board: lookup.board }
}

test('people chat hides prior history from newly admitted guests', async () => {
  feature_switch(home, 'multiplayer', true)
  const { id, board } = open_new_board('Chat Board')
  const pre = await post(`/api/multiplayer/chat?session=${id}`, { text: 'Earlier' }, mac)
  expect(pre.status).toBe(200)
  await sleep(15)

  const { headers } = await admit_guest(id, 'Sam')
  const guest_chat = await json_of(
    await fetch(`${origin}/api/multiplayer/chat?session=${id}`, { headers }),
  )
  expect(guest_chat.messages).toEqual([])
  expect(board.events.chat().events).toEqual([])
})

test('Draft & Approve freezes shapes, verifies hash, and queues only on accept', async () => {
  feature_switch(home, 'multiplayer', true)
  const { id, board } = open_new_board('Draft Board')
  const { token, headers } = await admit_guest(id, 'Sam')
  await test_pen_draw(
    server.port!,
    'shape:owner2',
    () => board.shapes().some((s) => s.id === 'shape:owner2'),
    id,
    shape_doc('shape:owner2', 'Owner box'),
  )
  const conn = await guest_sync_connect(id, token, 'g-sync-2')
  conn.store.put([shape_doc('shape:guest2', 'Hidden box text')])
  await wait_for(() => board.shapes().some((s) => s.id === 'shape:guest2'))

  const bad = await post(
    `/api/multiplayer/draft?session=${id}`,
    { text: 'Check this', shape_ids: ['shape:owner2'] },
    headers,
  )
  expect(bad.status).toBe(403)

  const good = await post(
    `/api/multiplayer/draft?session=${id}`,
    { text: 'Add a retry step here', shape_ids: ['shape:guest2'], agent: 'Birch' },
    headers,
  )
  expect(good.status).toBe(200)
  const { draft } = (await json_of(good)) as {
    draft: { id: string; bundle_hash: string; extracted_texts: string[] }
  }
  expect(draft.extracted_texts).toEqual(['Hidden box text'])

  const decide = (body: unknown) => post(`/api/multiplayer/draft/decide?session=${id}`, body, mac)
  const unlinked = await decide({
    draft_id: draft.id,
    bundle_hash: draft.bundle_hash,
    action: 'accept',
  })
  expect(unlinked.status).toBe(409)
  expect(await json_of(unlinked)).toMatchObject({ code: 'not_linked' })

  registry.change_members(machine_key, id, 'Birch')
  const stale = await decide({
    draft_id: draft.id,
    bundle_hash: '0000000000000000',
    action: 'accept',
  })
  expect(stale.status).toBe(409)
  expect(await json_of(stale)).toMatchObject({ code: 'stale_hash' })
  const accepted = await decide({
    draft_id: draft.id,
    bundle_hash: draft.bundle_hash,
    action: 'accept',
    edited_text: 'Add a bounded retry step here',
  })
  expect(accepted.status).toBe(200)
  expect(board.events.chat().events[0]!.text).toBe('@Birch Add a bounded retry step here')

  const replay = await decide({
    draft_id: draft.id,
    bundle_hash: draft.bundle_hash,
    action: 'accept',
  })
  expect(replay.status).toBe(409)
  expect(await json_of(replay)).toMatchObject({ code: 'settled' })
  conn.close()
})
