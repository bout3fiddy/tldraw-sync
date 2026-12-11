// The shelf against real git: a list and a pack, each a repository in a temporary folder,
// released, fetched, released again and fetched again, as they are from GitHub.

import { afterEach, beforeEach, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  board_pack_set,
  board_packs,
  git,
  list_check,
  list_kept,
  list_repo,
  pack_get,
  pack_remove,
  packs_kept,
  packs_list_repo,
  packs_now_said,
  packs_on,
  packs_said,
  packs_shown,
  type Git,
} from './packs'
import { feature_switch } from './features_kept'

let root = ''
let home = ''
let pack_repo = ''
let list = ''

const sh = (cwd: string, ...argv: string[]) =>
  execFileSync('git', argv, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })

function repo_make(name: string): string {
  const repo = path.join(root, name)
  fs.mkdirSync(repo, { recursive: true })
  sh(repo, 'init', '--quiet', '--initial-branch', 'main')
  sh(repo, 'config', 'user.email', 'test@example.invalid')
  sh(repo, 'config', 'user.name', 'Test')
  return repo
}

function commit(repo: string, files: Record<string, string>, tag: string | null): void {
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true })
    fs.writeFileSync(path.join(repo, file), text)
  }

  sh(repo, 'add', '--all')
  sh(repo, 'commit', '--quiet', '--allow-empty', '--message', tag ?? 'work')

  if (tag !== null) sh(repo, 'tag', tag)
}

const pack_json = (version: string, name = 'design') =>
  JSON.stringify({ name, about: 'Designs true to the app', version })

function release(version: string, page: string, more: Record<string, string> = {}): void {
  commit(pack_repo, { 'pack.json': pack_json(version), 'PACK.md': page, ...more }, `v${version}`)
}

const refusal = (answer: object) => ('refused' in answer ? String(answer.refused) : '')

const got = (version: string, was: string | null) => ({ name: 'design', version, was })

const listed = () => ({ name: 'design', about: 'Designs true to the app', repo: pack_repo })

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'packs-test-'))
  home = path.join(root, 'home')
  pack_repo = repo_make('pack-design')
  list = repo_make('list')
  commit(list, { 'packs.json': JSON.stringify({ packs: [listed()] }) }, null)
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

test('a pack is fetched at its latest release, with its scripts, and nothing of git', async () => {
  release('0.1.0', 'Look first.', { 'scripts/look.sh': 'echo look\n' })
  commit(pack_repo, { 'PACK.md': 'Unreleased work.' }, null)

  expect(await pack_get(home, listed(), git)).toEqual(got('0.1.0', null))

  const [kept] = packs_kept(home)
  expect(kept).toMatchObject({ name: 'design', version: '0.1.0', page: 'Look first.' })
  expect(fs.readdirSync(kept!.folder).sort()).toEqual(['PACK.md', 'pack.json', 'scripts'])
})

test('a new release takes the place of the old, and the same release fetches nothing', async () => {
  release('0.1.0', 'Look first.', { 'old.txt': 'gone in the next' })
  await pack_get(home, listed(), git)
  sh(pack_repo, 'rm', '--quiet', 'old.txt')
  release('0.2.0', 'Look first, then draw.')

  expect(await pack_get(home, listed(), git)).toEqual(got('0.2.0', '0.1.0'))
  expect(packs_kept(home)[0]).toMatchObject({ version: '0.2.0', page: 'Look first, then draw.' })
  expect(fs.existsSync(path.join(home, 'packs', 'design', 'old.txt'))).toBe(false)

  const calls: string[] = []
  const counted: Git = (argv) => (calls.push(argv[0]!), git(argv))
  expect(await pack_get(home, listed(), counted)).toEqual(got('0.2.0', '0.2.0'))
  expect(calls).toEqual(['ls-remote'])
  expect(fs.readdirSync(path.join(home, 'packs'))).toEqual(['design'])
})

test('a release that is not whole is refused, and the pack kept stays', async () => {
  release('0.1.0', 'Look first.')
  await pack_get(home, listed(), git)

  release('0.2.0', 'x'.repeat(8001))
  expect(refusal(await pack_get(home, listed(), git))).toMatch(/longer than 8000/)

  commit(pack_repo, { 'pack.json': pack_json('0.9.0'), 'PACK.md': 'Mislabelled.' }, 'v0.3.0')
  expect(refusal(await pack_get(home, listed(), git))).toMatch(/says it is design 0.9.0/)

  commit(pack_repo, { 'pack.json': pack_json('0.4.0', 'other'), 'PACK.md': 'Another.' }, 'v0.4.0')
  expect(refusal(await pack_get(home, listed(), git))).toMatch(/says it is other 0.4.0/)

  fs.rmSync(path.join(pack_repo, 'PACK.md'))
  fs.symlinkSync('/etc/hosts', path.join(pack_repo, 'PACK.md'))
  commit(pack_repo, { 'pack.json': pack_json('0.5.0') }, 'v0.5.0')
  expect(refusal(await pack_get(home, listed(), git))).toMatch(/no PACK.md/)

  expect(packs_kept(home)[0]).toMatchObject({ version: '0.1.0', page: 'Look first.' })
  expect(fs.readdirSync(path.join(home, 'packs'))).toEqual(['design'])
})

test('a pack with no release, or that cannot be reached, is refused', async () => {
  expect(refusal(await pack_get(home, listed(), git))).toMatch(/No release/)

  const gone = { ...listed(), repo: path.join(root, 'nowhere') }
  expect(refusal(await pack_get(home, gone, git))).toMatch(/No release/)
  expect(packs_kept(home)).toEqual([])
})

test('the list is read with each latest release, and kept for the next look', async () => {
  expect(list_kept(home)).toBeNull()
  release('0.1.0', 'Look first.')
  release('0.2.0', 'Look first, then draw.')

  const checked = await list_check(home, git, list, 1234)
  expect(checked).toEqual({ checked_ms: 1234, packs: [{ ...listed(), latest: '0.2.0' }] })
  expect(list_kept(home)).toEqual(checked as never)
  expect(fs.readdirSync(path.join(home, 'packs'))).toEqual(['.list.json'])

  commit(list, { 'packs.json': '{"packs":[{"name":"design"}]}' }, null)
  expect(refusal(await list_check(home, git, list))).toMatch(/not one this version reads/)
  const nowhere = path.join(root, 'nowhere')
  expect(refusal(await list_check(home, git, nowhere))).toMatch(/could not be reached/)
  expect(list_kept(home)).toEqual(checked as never)
})

test('a board is given packs by name, and its agents are told those on the shelf', async () => {
  const board = path.join(home, 'boards', 'Board (ef9c147c3f000012)')
  fs.mkdirSync(board, { recursive: true })
  expect(board_packs(board)).toEqual([])
  expect(packs_said(packs_on(home, board))).toEqual([])

  expect(board_pack_set(board, 'design', true)).toEqual(['design'])
  expect(board_pack_set(board, 'design', true)).toEqual(['design'])
  expect(packs_on(home, board)).toEqual([])

  release('0.1.0', 'Look first.')
  await pack_get(home, listed(), git)
  const said = packs_said(packs_on(home, board))
  expect(said).toHaveLength(2)
  const folder = path.join(home, 'packs', 'design')
  expect(said[1]).toBe(`The pack "design" 0.1.0, in ${folder}:\nLook first.`)

  expect(board_pack_set(board, 'design', false)).toEqual([])
  expect(packs_on(home, board)).toEqual([])
})

test('with packs switched off on the computer a board has none, then all again', async () => {
  const board = path.join(home, 'boards', 'Board (ef9c147c3f000012)')
  fs.mkdirSync(board, { recursive: true })
  board_pack_set(board, 'design', true)
  release('0.1.0', 'Look first.')
  await pack_get(home, listed(), git)
  const told = packs_now_said(new Map(), packs_on(home, board))
  expect([...told.told.keys()]).toEqual(['design'])

  feature_switch(home, 'packs', false)
  expect(packs_on(home, board)).toEqual([])
  const off = packs_now_said(told.told, packs_on(home, board))
  expect(off.said.join(' ')).toMatch(/switched off/)

  // Nothing kept was touched: the shelf and what the board was given are as they were.
  expect(board_packs(board)).toEqual(['design'])
  feature_switch(home, 'packs', true)
  expect(packs_on(home, board).map((pack) => pack.name)).toEqual(['design'])
})

test('an agent already running is told a pack switched on, renewed or off', async () => {
  const board = path.join(home, 'boards', 'Board (ef9c147c3f000012)')
  const folder = path.join(home, 'packs', 'design')
  fs.mkdirSync(board, { recursive: true })
  release('0.1.0', 'Look first.')
  await pack_get(home, listed(), git)

  // Nothing on, nothing told: a board without packs adds no words to a message.
  const none = packs_now_said(new Map(), packs_on(home, board))
  expect(none).toEqual({ said: [], told: new Map() })

  // Switched on while the agent runs: the page whole, then the line that names what is on.
  board_pack_set(board, 'design', true)
  const on = packs_now_said(none.told, packs_on(home, board))
  expect(on.said).toHaveLength(2)
  expect(on.said[0]).toStartWith('The pack "design" 0.1.0 is switched on for this board now')
  expect(on.said[0]).toEndWith(`It is in ${folder}:\nLook first.`)
  const line = `Packs on for this board now: design 0.1.0 (${folder}/PACK.md).`
  expect(on.said[1]).toBe(`${line} A pack not named here is off.`)
  expect(on.told).toEqual(new Map([['design', '0.1.0']]))

  // Nothing changed: only the line, each time.
  expect(packs_now_said(on.told, packs_on(home, board)).said).toEqual([on.said[1]!])

  // A newer release fetched: its page replaces the old one.
  release('0.2.0', 'Look first, then draw.')
  await pack_get(home, listed(), git)
  const newer = packs_now_said(on.told, packs_on(home, board))
  expect(newer.said[0]).toStartWith('The pack "design" is 0.2.0 now, and this page replaces')
  expect(newer.said[0]).toEndWith('Look first, then draw.')
  expect(newer.told).toEqual(new Map([['design', '0.2.0']]))

  // Switched off, or removed from the computer: taken back, and no line, as none is on.
  board_pack_set(board, 'design', false)
  const off = packs_now_said(newer.told, packs_on(home, board))
  expect(off.said).toHaveLength(1)
  expect(off.said[0]).toStartWith('The pack "design" is switched off for this board now: stop')
  expect(off.told).toEqual(new Map())
  board_pack_set(board, 'design', true)
  pack_remove(home, 'design')
  expect(packs_now_said(newer.told, packs_on(home, board)).said).toEqual(off.said)
})

test('what a board keeps of its packs is read as names only', () => {
  const board = path.join(home, 'board')
  fs.mkdirSync(board, { recursive: true })
  fs.writeFileSync(path.join(board, 'packs.json'), '["design", "../up", 7, "design", "ship"]')
  expect(board_packs(board)).toEqual(['design', 'ship'])
  fs.writeFileSync(path.join(board, 'packs.json'), 'not json')
  expect(board_packs(board)).toEqual([])
})

test('the sheet shows the shelf and the list together', async () => {
  const board = path.join(home, 'boards', 'Board (ef9c147c3f000012)')
  fs.mkdirSync(board, { recursive: true })
  release('0.1.0', 'Look first.')
  await list_check(home, git, list)
  const about = 'Designs true to the app'
  const shown = { name: 'design', title: 'Design', about, latest: '0.1.0', boards: 0 }
  expect(packs_shown(home, board)).toEqual([{ ...shown, version: null, on: false }])

  await pack_get(home, listed(), git)
  board_pack_set(board, 'design', true)
  release('0.2.0', 'Look first, then draw.')
  await list_check(home, git, list)
  const newer = { ...shown, version: '0.1.0', latest: '0.2.0', boards: 1 }
  expect(packs_shown(home, board)).toEqual([{ ...newer, on: true }])
  expect(packs_shown(home, null)).toEqual([{ ...newer, on: false }])

  expect(pack_remove(home, 'design')).toBe(true)
  expect(pack_remove(home, 'design')).toBe(false)
  expect(board_packs(board)).toEqual([])
  expect(packs_shown(home, board)).toEqual([{ ...newer, version: null, on: false, boards: 0 }])
})

test('the list is ours unless someone names their own, plainly', () => {
  expect(list_repo({})).toBe(packs_list_repo)
  expect(list_repo({ TLDRAW_SYNC_PACKS: '/tmp/my-packs' })).toBe('/tmp/my-packs')
  expect(list_repo({ TLDRAW_SYNC_PACKS: 'ext::sh -c id' })).toBe(packs_list_repo)
})

test('a release holding a link anywhere is refused', async () => {
  fs.mkdirSync(path.join(pack_repo, 'scripts'))
  fs.symlinkSync(os.homedir(), path.join(pack_repo, 'scripts', 'home'))
  release('0.1.0', 'Look first.')
  expect(refusal(await pack_get(home, listed(), git))).toMatch(/holds a link/)
  expect(packs_kept(home)).toEqual([])
})

test('what is on the shelf that is no pack is passed by, and old scratch is swept', async () => {
  release('0.1.0', 'Look first.')
  const shelf = path.join(home, 'packs')
  fs.mkdirSync(shelf, { recursive: true })
  fs.writeFileSync(path.join(shelf, 'notes'), 'a stray file, named as a pack could be')
  fs.mkdirSync(path.join(shelf, 'empty'))
  fs.mkdirSync(path.join(shelf, '.fetch-0123456789abcdef-old'))
  fs.mkdirSync(path.join(shelf, '.fetch-fedcba9876543210'))
  const long_ago = new Date(Date.now() - 60 * 60_000)
  fs.utimesSync(path.join(shelf, '.fetch-0123456789abcdef-old'), long_ago, long_ago)

  expect(packs_kept(home)).toEqual([])
  await pack_get(home, listed(), git)
  expect(packs_kept(home).map((pack) => pack.name)).toEqual(['design'])
  const left = ['.fetch-fedcba9876543210', 'design', 'empty', 'notes']
  expect(fs.readdirSync(shelf).sort()).toEqual(left)
})

test('a board has a few packs at most, and what stands in the way of its list is replaced', () => {
  const board = path.join(home, 'board')
  fs.mkdirSync(path.join(board, 'packs.json'), { recursive: true })
  expect(board_packs(board)).toEqual([])

  for (const name of ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']) {
    expect(board_pack_set(board, name, true)).toContain(name)
  }

  expect(board_pack_set(board, 'i', true)).toBeNull()
  expect(board_packs(board)).toHaveLength(8)
  expect(board_pack_set(board, 'a', false)).toHaveLength(7)
  expect(board_pack_set(board, 'i', true)).toContain('i')
})
