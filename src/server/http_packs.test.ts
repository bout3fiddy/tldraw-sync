// The packs routes on a real server and port, against a list and a pack that are real git
// repositories in a temporary folder: nothing here reaches GitHub or the person's ~/tldraw-sync.

import { afterAll, afterEach, beforeEach, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { folder_find } from '../cli/board_context'
import { time_real } from '../shared/time'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { server_start, static_files_load } from './http'
import { settings_serve } from './http_settings'
import { pairing_create } from './pairing'

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-packs-'))
const statics = path.join(directory, 'static')
const list_before = process.env.TLDRAW_SYNC_PACKS
const machine_key = '02'.repeat(32)
const mac = { authorization: `Bearer ${machine_key}` }
const about = 'Designs true to the app'
let home = ''
let pack_repo = ''
let registry: BoardRegistry
let server: Awaited<ReturnType<typeof server_start>>
let origin: string

const sh = (cwd: string, ...argv: string[]) =>
  execFileSync('git', argv, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })

function repo_make(root: string, name: string): string {
  const repo = path.join(root, name)
  fs.mkdirSync(repo, { recursive: true })
  sh(repo, 'init', '--quiet', '--initial-branch', 'main')
  sh(repo, 'config', 'user.email', 'test@example.invalid')
  sh(repo, 'config', 'user.name', 'Test')
  return repo
}

function commit(repo: string, files: Record<string, string>, tag: string | null): void {
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(repo, file), text)

  sh(repo, 'add', '--all')
  sh(repo, 'commit', '--quiet', '--message', tag ?? 'work')

  if (tag !== null) sh(repo, 'tag', tag)
}

function release(version: string, page: string): void {
  const pack_json = JSON.stringify({ name: 'design', about, version })
  commit(pack_repo, { 'pack.json': pack_json, 'PACK.md': page }, `v${version}`)
}

fs.mkdirSync(statics)
const page = '<!doctype html><html><title>Board</title></html>'
fs.writeFileSync(path.join(statics, 'index.html'), page)

beforeEach(async () => {
  const root = fs.mkdtempSync(path.join(directory, 'run-'))
  home = path.join(root, 'home')
  pack_repo = repo_make(root, 'pack-design')
  const list = repo_make(root, 'list')
  const packs = [{ name: 'design', about, repo: pack_repo }]
  commit(list, { 'packs.json': JSON.stringify({ packs }) }, null)
  process.env.TLDRAW_SYNC_PACKS = list
  settings_serve(home)
  registry = BoardRegistry.open(registry_environment_simulated(time_real))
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
  origin = `http://127.0.0.1:${server.port}`
})

afterEach(() => {
  server.stop(true)
  registry.destroy()
  settings_serve(null)
})

afterAll(() => {
  if (list_before === undefined) delete process.env.TLDRAW_SYNC_PACKS
  else process.env.TLDRAW_SYNC_PACKS = list_before

  fs.rmSync(directory, { recursive: true })
})

const post = (pathname: string, body: unknown, asker: Record<string, string> = mac) =>
  fetch(`${origin}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...asker },
    body: JSON.stringify(body),
  })
const json = async (response: Response) => (await response.json()) as Record<string, unknown>
const refused = async (response: Response, status: number, code: string) => {
  expect(response.status).toBe(status)
  expect((await json(response)).code).toBe(code)
}
const packs = async (response: Response | Promise<Response>) => {
  const answer = await response
  expect(answer.status).toBe(200)
  return (await json(answer)).packs
}

function board_new(name: string): string {
  const made = registry.create(name)

  if (made.kind !== 'created') throw new Error('the board was not made')

  return made.session.id
}

test('a pack is listed, fetched, given to a board, updated and taken back', async () => {
  const id = board_new('Posters')
  const address = `/api/packs?session=${id}`
  const none = { version: null, latest: null, on: false, boards: 0 }
  const design = { name: 'design', title: 'Design', about, ...none }
  expect(await json(await fetch(`${origin}${address}`))).toEqual({ packs: [], checked_ms: null })

  release('0.1.0', 'Look first.')
  expect(await packs(post(`/api/packs/check?session=${id}`, {}))).toEqual([
    { ...design, latest: '0.1.0' },
  ])
  await refused(await post(address, { name: 'design', on: true }), 404, 'unknown_pack')

  const kept = { ...design, version: '0.1.0', latest: '0.1.0' }
  expect(await packs(post(`/api/packs/get?session=${id}`, { name: 'design' }))).toEqual([kept])
  expect(folder_find(home, id)).toBeNull()

  const given = { ...kept, on: true, boards: 1 }
  expect(await packs(post(address, { name: 'design', on: true }))).toEqual([given])
  const folder = folder_find(home, id)!
  expect(fs.readFileSync(path.join(folder, 'packs.json'), 'utf8')).toBe('["design"]\n')

  // Another board is given nothing by that.
  const other = board_new('Tides')
  expect(await packs(fetch(`${origin}/api/packs?session=${other}`))).toEqual([
    { ...kept, boards: 1 },
  ])

  release('0.2.0', 'Look first, then draw.')
  const newer = { ...given, latest: '0.2.0' }
  expect(await packs(post(`/api/packs/check?session=${id}`, {}))).toEqual([newer])
  expect(await packs(post(`/api/packs/get?session=${id}`, { name: 'design' }))).toEqual([
    { ...newer, version: '0.2.0' },
  ])
  const page = path.join(home, 'packs', 'design', 'PACK.md')
  expect(fs.readFileSync(page, 'utf8')).toBe('Look first, then draw.')

  expect(await packs(post(address, { name: 'design', on: false }))).toEqual([
    { ...newer, version: '0.2.0', on: false, boards: 0 },
  ])
  expect(fs.readFileSync(path.join(folder, 'packs.json'), 'utf8')).toBe('[]\n')

  // Removed, it is off this computer, and the list still names it.
  await post(address, { name: 'design', on: true })
  expect(await packs(post(`/api/packs/remove?session=${id}`, { name: 'design' }))).toEqual([
    { ...design, latest: '0.2.0' },
  ])
  expect(fs.existsSync(path.join(home, 'packs', 'design'))).toBe(false)
  await refused(await post('/api/packs/remove', { name: 'design' }), 404, 'unknown_pack')
  await refused(await post('/api/packs/remove', { name: 'design' }, {}), 403, 'unpaired')
})

test('two fetches of one pack at once leave one whole pack', async () => {
  release('0.1.0', 'Look first.')
  await post('/api/packs/check', {})
  const both = await Promise.all([
    post('/api/packs/get', { name: 'design' }),
    post('/api/packs/get', { name: 'design' }),
  ])
  expect(both.map((answer) => answer.status)).toEqual([200, 200])
  expect(fs.readdirSync(path.join(home, 'packs')).sort()).toEqual(['.list.json', 'design'])
})

test('only a paired device or the computer changes a pack, and only a named one', async () => {
  const id = board_new('Posters')
  const address = `/api/packs?session=${id}`
  release('0.1.0', 'Look first.')
  await refused(await post('/api/packs/check', {}, {}), 403, 'unpaired')
  await refused(await post('/api/packs/get', { name: 'design' }, {}), 403, 'unpaired')
  await refused(await post(address, { name: 'design', on: true }, {}), 403, 'unpaired')
  expect(fs.existsSync(path.join(home, 'packs', '.list.json'))).toBe(false)

  await refused(await post('/api/packs/get', { name: 'design' }), 404, 'unknown_pack')
  await post('/api/packs/check', {})
  await refused(await post('/api/packs/get', { name: '../up' }), 400, 'malformed_pack')
  await refused(await post('/api/packs/get', { name: 'ship' }), 404, 'unknown_pack')
  await refused(await post('/api/packs', { name: 'design', on: true }), 400, 'malformed_pack')
  await refused(await post(address, { name: 'design', on: 'yes' }), 400, 'malformed_pack')
  await refused(await fetch(`${origin}/api/packs?session=00000000000000aa`), 404, 'unknown_session')
  await refused(await fetch(`${origin}/api/packs/check`), 405, 'method_not_allowed')
})

test('a list or a pack that cannot be reached says so, and changes nothing', async () => {
  release('0.1.0', 'Look first.')
  await post('/api/packs/check', {})
  await post('/api/packs/get', { name: 'design' })
  fs.rmSync(pack_repo, { recursive: true })
  await refused(await post('/api/packs/get', { name: 'design' }), 502, 'pack_unreached')
  process.env.TLDRAW_SYNC_PACKS = path.join(directory, 'nowhere')
  await refused(await post('/api/packs/check', {}), 502, 'pack_unreached')
  const kept = { version: '0.1.0', latest: '0.1.0', on: false, boards: 0 }
  const design = { name: 'design', title: 'Design', about, ...kept }
  expect(await packs(fetch(`${origin}/api/packs`))).toEqual([design])
})

test('a board under test serves no packs', async () => {
  settings_serve(null)
  await refused(await fetch(`${origin}/api/packs`), 503, 'packs_unserved')
})

test('a board full of packs, or a shelf with strays on it, is still answered', async () => {
  const id = board_new('Posters')
  const address = `/api/packs?session=${id}`
  release('0.1.0', 'Look first.')
  await post('/api/packs/check', {})
  await post('/api/packs/get', { name: 'design' })
  fs.writeFileSync(path.join(home, 'packs', 'notes'), 'a stray file')
  expect(await packs(fetch(`${origin}${address}`))).toHaveLength(1)

  await post(address, { name: 'design', on: true })
  const folder = folder_find(home, id)!
  const full = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
  fs.writeFileSync(path.join(folder, 'packs.json'), JSON.stringify(full))
  await refused(await post(address, { name: 'design', on: true }), 409, 'packs_full')
  expect(JSON.parse(fs.readFileSync(path.join(folder, 'packs.json'), 'utf8'))).toEqual(full)
})

test('many readings of the list asked at once are one reading', async () => {
  release('0.1.0', 'Look first.')
  const answers = await Promise.all([1, 2, 3, 4].map(() => post('/api/packs/check', {})))
  expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200, 200])
  expect(fs.readdirSync(path.join(home, 'packs'))).toEqual(['.list.json'])
})
