// The `/api/follow` route and durable FollowStore: gated behind the `follow` flag, persists one
// small state across restarts, wakes long-polling readers immediately, and prunes deleted boards.

import { afterAll, afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { feature_switch } from '../cli/features_kept'
import { path_follow } from '../shared/follow_state'
import { time_real } from '../shared/time'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { server_start, static_files_load } from './http'
import { settings_serve } from './http_settings'
import { pairing_create } from './pairing'

const writer_a = 'tab_11111111aaaaaaaa'
const writer_b = 'tab_22222222bbbbbbbb'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'follow-http-'))
const statics = path.join(root, 'static')
fs.mkdirSync(statics)
const page_html = '<!doctype html><html><title>Board</title></html>'
fs.writeFileSync(path.join(statics, 'index.html'), page_html)

let server: Awaited<ReturnType<typeof server_start>> | null = null
let registry: BoardRegistry | null = null

async function setup(enabled: boolean) {
  const home = path.join(fs.mkdtempSync(path.join(root, 'run-')), 'home')
  settings_serve(home)
  if (enabled) feature_switch(home, 'follow', true)
  const env = registry_environment_simulated(time_real)
  registry = BoardRegistry.open(env)
  server = await server_start({
    registry,
    port: 0,
    hostname: '127.0.0.1',
    static_files: static_files_load(statics),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => {
      throw error
    },
  })
  return { origin: `http://127.0.0.1:${server.port}`, env }
}

function post(origin: string, body: unknown) {
  return fetch(`${origin}${path_follow}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify(body),
  })
}

afterEach(() => {
  server?.stop(true)
  server = null
  registry?.destroy()
  registry = null
  settings_serve(null)
})

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

test('refuses /api/follow with 404 when the follow flag is off', async () => {
  const { origin } = await setup(false)
  const response = await fetch(`${origin}${path_follow}`)
  expect(response.status).toBe(404)
  expect(await response.json()).toMatchObject({ code: 'feature_off' })
})

test('persists place, reads and drafts, wakes long-pollers, and prunes boards', async () => {
  const { origin, env } = await setup(true)
  const created = registry!.create('Second')
  expect(created.kind).toBe('created')
  const board = created.kind === 'created' ? created.session.id : ''

  const initial = await (await fetch(`${origin}${path_follow}`)).json()
  expect(initial).toMatchObject({ version: 0, place: { board: null, seq: 0 } })

  // Start a long-poll at version 0, then POST from another device and verify instant wake.
  const waited = fetch(`${origin}${path_follow}?since=0`)
  await new Promise((resolve) => setTimeout(resolve, 30))

  const place = {
    board,
    page: 'page:page',
    chat_open: true,
    lane: 'Cairn',
    writer: writer_a,
  }
  expect((await post(origin, { kind: 'place', ...place })).status).toBe(200)
  expect(await (await waited).json()).toMatchObject({ version: 1, place })

  expect(
    (await post(origin, { kind: 'read', board, all: 3, chat: 'Cairn', seq: 4, writer: writer_b }))
      .status,
  ).toBe(200)
  expect(
    (await post(origin, { kind: 'draft', board, text: 'half typed', writer: writer_a })).status,
  ).toBe(200)

  const reopened = BoardRegistry.open(env)
  try {
    expect(reopened.follow.read()).toMatchObject({
      version: 3,
      place: { board, page: 'page:page', chat_open: true, lane: 'Cairn' },
      reads: { [board]: { all: 3, lanes: { Cairn: 4 } } },
      drafts: { [board]: { text: 'half typed' } },
    })
  } finally {
    reopened.destroy()
  }

  expect(registry!.remove(board)).toBe('removed')
  const after = await (await fetch(`${origin}${path_follow}`)).json()
  expect(after.place.board).toBeNull()
  expect(after.reads[board]).toBeUndefined()
  expect(after.drafts[board]).toBeUndefined()
})

test('rejects unknown boards and invalid patches cleanly', async () => {
  const { origin } = await setup(true)
  const bad = await post(origin, {
    kind: 'draft',
    board: 'ffffffffffffffff',
    text: 'hi',
    writer: writer_a,
  })
  expect(bad.status).toBe(404)

  const malformed = await post(origin, { kind: 'nope', writer: writer_a })
  expect(malformed.status).toBe(400)
})
