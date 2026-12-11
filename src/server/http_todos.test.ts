// The `/api/todos` route and durable TodoStore: gated behind the `todos` flag, persists across
// restarts, authenticates bound agents, enforces anti-flood gates, and wakes long-pollers.

import { afterAll, afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { feature_switch } from '../cli/features_kept'
import { path_todos } from '../shared/todos'
import { time_real } from '../shared/time'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { server_start, static_files_load } from './http'
import { settings_serve } from './http_settings'
import { pairing_create } from './pairing'

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'todos-http-'))
const statics = path.join(root, 'static')
fs.mkdirSync(statics)
const page_html = '<!doctype html><html><title>Board</title></html>'
fs.writeFileSync(path.join(statics, 'index.html'), page_html)

let server: Awaited<ReturnType<typeof server_start>> | null = null
let registry: BoardRegistry | null = null
const machine_key = 'a'.repeat(64)

async function setup(enabled: boolean) {
  const home = path.join(fs.mkdtempSync(path.join(root, 'run-')), 'home')
  settings_serve(home)
  if (enabled) feature_switch(home, 'todos', true)
  const env = registry_environment_simulated(time_real)
  registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', new TextEncoder().encode(machine_key))
  server = await server_start({
    registry,
    port: 0,
    hostname: '127.0.0.1',
    machine_key,
    static_files: static_files_load(statics),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => {
      throw error
    },
  })
  return { origin: `http://127.0.0.1:${server.port}`, env }
}

function post(origin: string, body: unknown, query = '', extra: Record<string, string> = {}) {
  return fetch(`${origin}${path_todos}${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, ...extra },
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

test('refuses /api/todos with 404 when the todos flag is off', async () => {
  const { origin } = await setup(false)
  const response = await fetch(`${origin}${path_todos}`)
  expect(response.status).toBe(404)
  expect(await response.json()).toMatchObject({ code: 'feature_off' })
})

async function setup_agent_board() {
  const { origin, env } = await setup(true)
  const project = registry!.project_create('tldraw-sync')
  expect(project.kind).toBe('project')
  const project_id = project.kind === 'project' ? project.project.id : ''
  const created = registry!.create('Mechanics', undefined, project_id)
  expect(created.kind).toBe('created')
  const board = created.kind === 'created' ? created.session.id : ''
  const joined = registry!.change_members(machine_key, board, 'Flint')
  expect(typeof joined).toBe('object')
  const owner = typeof joined === 'object' && joined.member ? joined.member.id : ''
  const token = registry!.credential(machine_key, board, owner)
  const agent_headers = { 'x-board-owner': owner, authorization: `Bearer ${token}` }
  return { origin, env, project_id, board, agent_headers }
}

test('authenticates bound agents and enforces anti-flood caps on /api/todos', async () => {
  const { origin, project_id, board, agent_headers } = await setup_agent_board()

  const unauth = await post(origin, { action: 'suggest', title: 'Nope' })
  expect(unauth.status).toBe(403)

  const s1 = await post(
    origin,
    {
      action: 'suggest',
      title: 'Decide on the follow flag',
      note: 'Passed on main.',
      due_date: '2026-12-12',
      key: 'flag:follow',
    },
    `?session=${board}`,
    agent_headers,
  )
  expect(s1.status).toBe(200)
  const s1_body = (await s1.json()) as { item: { id: string; project: string; who: string } }
  expect(s1_body.item.project).toBe(project_id)
  expect(s1_body.item.who).toBe('Flint')

  const s2 = await post(
    origin,
    { action: 'suggest', title: 'Check storage folder', key: 'issue:5' },
    `?session=${board}`,
    agent_headers,
  )
  expect(s2.status).toBe(200)

  const s3 = await post(
    origin,
    { action: 'suggest', title: 'Third suggestion' },
    `?session=${board}`,
    agent_headers,
  )
  expect(s3.status).toBe(409)
  expect(await s3.json()).toMatchObject({ error: 'board_slots_full' })

  const bypass = await post(
    origin,
    { action: 'add', title: 'Sneaky', requested_by: 'aaaaaaaa-0000-0000-0000-000000000001' },
    `?session=${board}`,
    agent_headers,
  )
  expect(bypass.status).toBe(403)
  expect(await bypass.json()).toMatchObject({ code: 'unknown_human_event' })
})

test('persists keep, skip, and personal add and wakes long-pollers', async () => {
  const { origin, env, board, agent_headers } = await setup_agent_board()
  const s1 = await post(
    origin,
    { action: 'suggest', title: 'Decide on the follow flag', key: 'flag:follow' },
    `?session=${board}`,
    agent_headers,
  )
  const s1_body = (await s1.json()) as { item: { id: string } }
  const s2 = await post(
    origin,
    { action: 'suggest', title: 'Check storage folder', key: 'issue:5' },
    `?session=${board}`,
    agent_headers,
  )
  const s2_body = (await s2.json()) as { item: { id: string } }

  expect((await post(origin, { action: 'keep', id: s1_body.item.id })).status).toBe(200)
  expect((await post(origin, { action: 'skip', id: s2_body.item.id })).status).toBe(200)

  const before = (await (await fetch(`${origin}${path_todos}`)).json()) as { version: number }
  const waiting = fetch(`${origin}${path_todos}?since=${before.version}`)
  const added = await post(origin, {
    action: 'add',
    title: 'Order birthday cake',
    due_date: '2026-12-10',
  })
  expect(added.status).toBe(200)
  const woke = (await (await waiting).json()) as { version: number; items: unknown[] }
  expect(woke.version).toBeGreaterThan(before.version)
  expect(woke.items.length).toBe(2)

  const reopened = BoardRegistry.open(env)
  const persisted = reopened.todos.read(reopened.now_ms())
  expect(persisted.items.length).toBe(2)
  expect(persisted.items.map((one) => one.status)).toEqual(['open', 'open'])
  reopened.destroy()
})
