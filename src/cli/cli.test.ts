// Exercise the deployed process interface against private temporary storage and a harmless opener.
import { afterEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { whiteboard_protocol } from '../shared/whiteboard'
import { test_pen_draw } from '../simulation/test_pen'
import { port_any, port_free } from './board_process'
import { port_pick } from './commands'

const entry = path.join(import.meta.dir, 'main.ts')
const directories: string[] = []
const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 7, 7, 7])
const protocol = String(whiteboard_protocol)
type Json = Record<string, any>

async function cli(directory: string, ...args: string[]) {
  const child = Bun.spawn([process.execPath, entry, ...args], {
    env: {
      ...process.env,
      BOARD_DATA_DIR: directory,
      TMPDIR: directory,
      PATH: `${directory}:${process.env.PATH}`,
    },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
  })
  const stdout = await new Response(child.stdout).text()
  const exit_code = await child.exited
  const json = args.includes('--json') ? (JSON.parse(stdout) as Json) : {}
  return { exit_code, json, stdout }
}

function directory_create() {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-cli-')))
  directories.push(directory)

  for (const opener of ['open', 'xdg-open']) {
    fs.writeFileSync(path.join(directory, opener), '#!/bin/sh\nexit 0\n', { mode: 0o700 })
  }

  return directory
}

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await cli(directory, 'stop', '--json')
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('help describes native operations; retired commands and unsupported flags fail', async () => {
  const dir = directory_create()
  const top = (await cli(dir, '--help')).stdout
  expect(top).toContain('tldraw-sync fetch --json')
  expect(top).toContain('next_action')
  expect((await cli(dir, 'help', 'start')).stdout).toContain('--port <n>')
  expect((await cli(dir, 'whiteboard-edit', '--help')).stdout).toContain('base_hash')
  expect((await cli(dir, 'whiteboard-link', '--help')).stdout).toContain(`--protocol ${protocol}`)

  for (const name of [
    'whiteboard-publish',
    'whiteboard-preview',
    'whiteboard-snapshot',
    'cleanup-restore',
    'cleanup-snapshot',
    'cleanup-compose',
    'cleanup-publish',
  ]) {
    expect(top).not.toContain(name)
    const rejected = await cli(dir, name, '--json')
    expect(rejected.exit_code).toBe(1)
    expect(rejected.json).toMatchObject({
      code: 'usage_error',
      next_action: { action: 'fix_usage' },
    })
  }

  for (const args of [
    ['start', '--port', 'abc'],
    ['fetch', '--colour'],
    ['fetch', '--session', '../x'],
  ]) {
    expect((await cli(dir, ...args, '--json')).json.code).toBe('usage_error')
  }
})

async function daemon() {
  const dir = directory_create()
  const port = port_any()
  const run = async (...args: string[]) => (await cli(dir, ...args, '--json')).json
  expect((await run('status')).exit_code).toBe(2)
  const start = () => run('start', '--no-open', '--port', String(port))
  const started = await start()
  expect(started).toMatchObject({ code: 'started', port, stage_opened: false })
  expect(started.draw_url).toEndWith(`:${port}/draw`)
  return { dir, port, run, start, started, origin: `http://127.0.0.1:${port}` }
}

async function draw(board: Awaited<ReturnType<typeof daemon>>, session: string) {
  const status = () => board.run('status', '--session', session)
  await test_pen_draw(
    board.port,
    'shape:one',
    async () => (await status()).shapes_count === 1,
    session,
  )
  expect((await board.run('fetch', '--session', session, '--no-open')).code).toBe('stage_closed')
  const { document_hash } = await status()
  const url = `${board.origin}/api/drawing.png?document_hash=${document_hash}&session=${session}`
  expect((await fetch(url, { method: 'PUT', body: png })).status).toBe(204)
  return document_hash
}

test('start, fetch and stop are idempotent and ink and PNG survive restart', async () => {
  const board = await daemon()
  const { dir, run, start, started } = board
  expect(await start()).toMatchObject({ code: 'already_running', pid: started.pid })
  expect(await run('fetch', '--no-open')).toMatchObject({ exit_code: 3, code: 'board_empty' })
  const document_hash = await draw(board, 'default')
  const out = path.join(dir, 'out', 'drawing.png')
  expect(await run('fetch', '--no-open', '--out', out)).toMatchObject({ path: out, document_hash })
  expect(fs.readFileSync(out)).toEqual(Buffer.from(png))
  expect((await cli(dir, 'fetch', '--no-open', '--quiet', '--out', out)).stdout).toBe(`${out}\n`)
  expect((await run('stop')).code).toBe('stopped')
  expect(fs.existsSync(path.join(dir, 'server.json'))).toBe(false)
  expect((await run('stop')).code).toBe('already_stopped')
  await start()
  expect(await run('fetch', '--no-open')).toMatchObject({ code: 'image_saved', document_hash })
}, 30_000)

test('a stale process file permits startup and a busy port is never selected', async () => {
  const dir = directory_create()
  const port = port_any()
  fs.writeFileSync(path.join(dir, 'server.json'), JSON.stringify({ pid: 999_999, port }))
  expect((await cli(dir, 'status', '--json')).exit_code).toBe(2)
  expect((await cli(dir, 'start', '--no-open', '--json', '--port', String(port))).json.code).toBe(
    'started',
  )
  expect(await port_free(port)).toBe(false)
  const picked = await port_pick(port)
  expect(typeof picked === 'number' ? picked : picked.code).toBe('port_busy')
  expect(await port_pick(null)).toBeGreaterThan(0)
  await cli(dir, 'stop', '--json')
  expect(await port_free(port)).toBe(true)
}, 30_000)

test('capture follows home, but explicit retired targets never do', async () => {
  const board = await daemon()
  const { dir, run, origin } = board
  const created = await run('session-create')
  const id = created.session.id
  expect(created.stage_url).toEndWith(`/s/${id}`)
  expect((await run('session-list')).sessions.map((s: Json) => s.id)).toEqual(['default', id])
  const document_hash = await draw(board, id)
  expect(await run('status')).toMatchObject({ session: 'default', shapes_count: 0 })
  expect(await run('session-rename', '--session', id, '--name', 'Mine')).toMatchObject({
    code: 'session_renamed',
    session: { name: 'Mine' },
  })
  const remove = async (session: string) => {
    const response = await fetch(`${origin}/api/sessions/delete`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session }),
    })
    expect(response.status).toBe(200)
  }
  await remove('default')
  await run('stop')
  await board.start()
  expect(await run('status')).toMatchObject({ session: id, session_name: 'Mine', linked: false })
  const captured = await run('fetch', '--no-open')
  expect(captured).toMatchObject({ code: 'image_saved', session: id, document_hash })
  expect(captured.path).toContain(path.join('sessions', id))
  const out = path.join(dir, 'absent.png')
  expect((await run('fetch', '--session', 'default', '--out', out)).code).toBe('unknown_session')
  expect(fs.existsSync(out)).toBe(false)
  await remove(id)
  expect((await run('session-list')).sessions).toEqual([])
  expect((await run('status')).code).toBe('no_boards')
  expect((await run('status', '--session', id)).code).toBe('unknown_session')
  const next = (await run('session-create')).session.id
  expect(next).not.toBe(id)
  expect((await run('status')).session).toBe(next)
}, 60_000)

async function host_link() {
  const { dir, run, origin, start } = await daemon()
  const file = path.join(dir, 'private', 'binding.json')
  const args = ['whiteboard-link', '--protocol', protocol, '--owner', 'cli-test', '--out', file]
  const linked = await run(...args)
  expect(linked).toMatchObject({ code: 'linked', native: true, protocol: whiteboard_protocol })
  const { session } = linked
  const binding = fs.readFileSync(file, 'utf8')
  expect(JSON.stringify(linked)).not.toContain(JSON.parse(binding).token)
  expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  const bound = (action: string, ...fields: string[]) =>
    run(`whiteboard-${action}`, '--binding', file, ...fields)
  return { dir, run, origin, start, file, args, session, binding, bound }
}

test('explicit relink distinguishes a deleted board from a rejected host key', async () => {
  const { file, args, run, session, binding, origin, bound } = await host_link()
  const wrong = JSON.stringify({ ...JSON.parse(binding), token: '0'.repeat(64) })
  fs.writeFileSync(file, wrong)
  expect((await run(...args)).code).toBe('not_authorized')
  expect(fs.readFileSync(file, 'utf8') === wrong).toBe(true)
  fs.writeFileSync(file, binding)

  const removed = await fetch(`${origin}/api/sessions/delete`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ session }),
  })
  expect(removed.status).toBe(200)
  expect((await bound('poll', '--protocol', protocol)).code).toBe('not_authorized')

  const result = await run(...args)
  expect(result).toMatchObject({
    status: 'failure',
    code: 'binding_session_missing',
    session,
    exit_code: 1,
    next_action: { action: 'ask_human' },
  })
  expect(result.next_action.message).toContain('new private binding path')
  expect(JSON.stringify(result).includes(JSON.parse(binding).token)).toBe(false)
  expect(fs.readFileSync(file, 'utf8') === binding).toBe(true)
  expect((await run('session-list')).sessions.map((s: Json) => s.id)).toEqual(['default'])
}, 30_000)

test('protocol 4 host links, polls, answers and reopens its private native room', async () => {
  const { dir, run, origin, start, file, args, session, binding, bound } = await host_link()
  const poll = () => bound('poll', '--protocol', protocol)
  const base = `${origin}/api/whiteboard`
  const { token } = await (
    await fetch(`${base}/stage?session=${session}`, {
      headers: { 'x-board-stage': 'chat' },
    })
  ).json()
  const pad = (action: string, body?: Json) =>
    fetch(`${base}/${action}?session=${session}`, {
      method: body ? 'POST' : 'GET',
      body: JSON.stringify(body),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    })
  const text = 'Say the gateway times out instead'
  const kind = 'sketch_notify'
  expect(
    (
      await pad('event/v2', {
        kind,
        text,
        include_sketch: false,
        request_id: '00000000-0001-7aaa-8000-000000000001',
      })
    ).status,
  ).toBe(200)
  const { document_hash } = await run('status', '--session', session)
  expect(
    (
      await pad('event/v2', {
        kind,
        sketch_hash: document_hash,
        include_sketch: true,
        request_id: '00000000-0002-7aaa-8000-000000000002',
      })
    ).status,
  ).toBe(200)
  const events = (await poll()).events
  expect(events).toMatchObject([{ include_sketch: false, text }, { include_sketch: true }])
  const ack = (state: string, ...message: string[]) =>
    bound('ack', '--event', events[0].id, '--state', state, ...message)
  expect((await ack('received')).code).toBe('acknowledged')
  expect((await ack('working', '--message', 'Reading')).state).toBe('working')
  expect((await ack('working', '--message', 'x'.repeat(281))).code).toBe('usage_error')
  expect((await ack('updated', '--message', '🌱'.repeat(4001))).code).toBe('usage_error')
  const answer = 'The lower path loses fewer orders.\nI drew nothing.'
  expect((await ack('updated', '--message', answer)).state).toBe('updated')
  await run('stop')
  await start()
  expect(await run(...args, '--native')).toMatchObject({ code: 'linked', native: true, session })
  expect(fs.readFileSync(file, 'utf8')).toBe(binding)
  expect((await poll()).events.map((e: Json) => e.id)).toEqual([events[1].id])
  expect((await (await pad('chat')).json()).items[0]).toMatchObject({ text, reply: answer })
  expect(await bound('scene', '--out', path.join(dir, 'scene'))).toMatchObject({
    code: 'scene_read',
    session,
  })
  const wrong = path.join(dir, 'private', 'wrong')
  fs.writeFileSync(wrong, JSON.stringify({ ...JSON.parse(binding), token: '0'.repeat(64) }), {
    mode: 0o600,
  })
  const out = path.join(dir, 'must-not-exist')
  expect((await run('whiteboard-scene', '--binding', wrong, '--out', out)).code).toBe(
    'not_authorized',
  )
  expect(fs.existsSync(out)).toBe(false)
}, 60_000)
