// The packs kept on this computer, and which of them each board's agents are told.
//
//   ~/tldraw-sync/packs/
//     design/          a pack, as its repository had it at the release kept: pack.json, PACK.md
//     .list.json       the list as last read, with each pack's latest release
//   ~/tldraw-sync/boards/<board>/packs.json   the names of the packs this board is given
//
// A pack is fetched whole beside the shelf, checked, and only then moved into its place, so a
// fetch that fails leaves the pack that was there. Fetching runs nothing from the pack: an
// agent runs its scripts, later, as it runs any other program. The list is ours and so is
// every pack on it; a list of strangers' packs needs a fence first (see the board's notes).

import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import {
  list_parse,
  pack_json_parse,
  pack_name_pattern,
  pack_page_chars_max,
  pack_version_pattern,
  board_packs_count_max,
  packs_count_max,
  pack_title,
  repo_plain,
  version_compare,
  version_latest,
  type PackListed,
  type PackNamed,
  type PackShown,
} from '../shared/pack'
import { text_write } from './board_context'
import { feature_is_on } from './features_kept'

export const packs_list_repo = 'https://github.com/bout3fiddy/tldraw-sync-packs'
const git_timeout_ms = 45_000
const scratch_age_ms_max = 10 * 60_000
const pack_entries_max = 10_000
const boards_count_max = 1024
const git_output_bytes_max = 1024 * 1024
const list_bytes_max = 256 * 1024

// git run to its end: whether it succeeded, and what it printed.
export type Git = (argv: readonly string[]) => Promise<{ ok: boolean; out: string }>

// A pack kept here: what its pack.json says, where it is, and its page.
export type PackKept = PackNamed & { readonly folder: string; readonly page: string }

export type PackKnown = PackListed & { readonly latest: string | null }
export type ListKept = { readonly checked_ms: number; readonly packs: readonly PackKnown[] }
export type Refused = { readonly refused: string }

const refused = (sentence: string): Refused => {
  assert(sentence.endsWith('.'), 'a refusal is a sentence')
  return { refused: sentence }
}

// Never asks at a terminal for a name or a password: a repository that needs one is refused.
export const git: Git = (argv) =>
  new Promise((resolve) => {
    assert(argv.length > 0 && argv.every((word) => !word.includes('\0')), 'git is given words')
    const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' }
    const options = { env, timeout: git_timeout_ms, maxBuffer: git_output_bytes_max }
    execFile('git', [...argv], options, (error, stdout) => {
      resolve({ ok: error === null, out: String(stdout) })
    })
  })

// The list the packs come from: ours, or for someone writing packs, one of their own.
export function list_repo(env: NodeJS.ProcessEnv = process.env): string {
  const own = env.TLDRAW_SYNC_PACKS
  return repo_plain(own) ? own : packs_list_repo
}

export function packs_folder(home: string): string {
  assert(path.isAbsolute(home), 'the shelf is in a definite place')
  const folder = path.join(home, 'packs')
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  return folder
}

// A file of a pack, read only when it is a plain file within its limit: never through a link.
// Null for anything else there, or nothing: a folder, a link, a file that cannot be read.
function plain_read(file: string, bytes_max: number): string | null {
  assert(path.isAbsolute(file) && bytes_max > 0, 'a definite file is read, within a limit')

  try {
    const stat = fs.lstatSync(file)
    return stat.isFile() && stat.size <= bytes_max ? fs.readFileSync(file, 'utf8') : null
  } catch {
    return null
  }
}

// Whether a fetched pack holds only plain files and folders: a link in it would lead an agent,
// given the pack's folder, to wherever the link says.
function links_none(folder: string): boolean {
  const pending = [folder]
  let seen = 0

  while (pending.length > 0) {
    const within = pending.pop()!

    for (const entry of fs.readdirSync(within, { withFileTypes: true })) {
      seen += 1

      if (seen > pack_entries_max || !(entry.isFile() || entry.isDirectory())) return false

      if (entry.isDirectory()) pending.push(path.join(within, entry.name))
    }
  }

  assert(seen <= pack_entries_max, 'a pack is bounded')
  return true
}

// The pack in a folder, or why the folder is not one.
function pack_read(folder: string): PackKept | Refused {
  const named = pack_json_parse(plain_read(path.join(folder, 'pack.json'), 4096) ?? '')

  if (named === null) return refused('Its pack.json does not name a pack and a version.')

  const page = plain_read(path.join(folder, 'PACK.md'), 4 * pack_page_chars_max)?.trim() ?? ''

  if (page === '') return refused('It has no PACK.md.')

  if (page.length > pack_page_chars_max) {
    return refused(`Its PACK.md is longer than ${pack_page_chars_max} characters.`)
  }

  return { ...named, folder, page }
}

// The packs on the shelf, by name. A folder that is not a pack named as its folder is passed by.
export function packs_kept(home: string): PackKept[] {
  const shelf = packs_folder(home)
  const kept: PackKept[] = []

  for (const entry of fs.readdirSync(shelf).sort().slice(0, 4 * packs_count_max)) {
    const folder = path.join(shelf, entry)
    const is_folder = fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() === true

    if (!pack_name_pattern.test(entry) || !is_folder) continue

    const pack = pack_read(folder)

    if (!('refused' in pack) && pack.name === entry) kept.push(pack)
  }

  assert(kept.length <= 4 * packs_count_max, 'the shelf is bounded')
  return kept
}

const list_file = (home: string) => path.join(packs_folder(home), '.list.json')

// The list as last read, or null when it never was.
export function list_kept(home: string): ListKept | null {
  try {
    const kept = JSON.parse(plain_read(list_file(home), list_bytes_max) ?? '') as ListKept
    const packs = list_parse(JSON.stringify({ packs: kept.packs }))

    if (packs === null || !Number.isSafeInteger(kept.checked_ms)) return null

    const latest = (at: number) => {
      const version = kept.packs[at]?.latest
      return typeof version === 'string' && pack_version_pattern.test(version) ? version : null
    }
    return {
      checked_ms: kept.checked_ms,
      packs: packs.map((pack, at) => ({ ...pack, latest: latest(at) })),
    }
  } catch {
    return null
  }
}

// What a fetch that was cut short left beside the shelf's packs, once no fetch could still be
// at work on it.
function scratch_sweep(home: string, now_ms = Date.now()): void {
  const shelf = packs_folder(home)

  for (const entry of fs.readdirSync(shelf).slice(0, 4 * packs_count_max)) {
    if (!entry.startsWith('.fetch-')) continue

    const left = path.join(shelf, entry)
    const age_ms = now_ms - (fs.lstatSync(left, { throwIfNoEntry: false })?.mtimeMs ?? now_ms)

    if (age_ms > scratch_age_ms_max) fs.rmSync(left, { recursive: true, force: true })
  }
}

// A folder beside the shelf's packs that no pack can be named as, and no one can foresee.
function scratch(home: string): string {
  scratch_sweep(home)
  const folder = path.join(packs_folder(home), `.fetch-${randomBytes(8).toString('hex')}`)
  assert(!fs.existsSync(folder), 'a scratch folder is new')
  return folder
}

async function latest_of(run: Git, repo: string): Promise<string | null> {
  assert(repo_plain(repo), 'a pack is fetched from a plain place')
  const tags = await run(['ls-remote', '--tags', '--', repo])
  return tags.ok ? version_latest(tags.out) : null
}

// Reads the list from its repository, asks each pack's repository for its latest release, and
// keeps both. A pack whose repository does not answer is listed with no latest.
export async function list_check(
  home: string,
  run: Git = git,
  repo = list_repo(),
  now_ms = Date.now(),
): Promise<ListKept | Refused> {
  assert(repo_plain(repo), 'the list is read from a plain place')
  const folder = scratch(home)

  try {
    const cloned = await run(['clone', '--quiet', '--depth', '1', '--', repo, folder])

    if (!cloned.ok) return refused('The list of packs could not be reached.')

    const listed = list_parse(plain_read(path.join(folder, 'packs.json'), list_bytes_max) ?? '')

    if (listed === null) return refused('The list of packs is not one this version reads.')

    const latest = await Promise.all(listed.map((pack) => latest_of(run, pack.repo)))
    const packs = listed.map((pack, at) => ({ ...pack, latest: latest[at]! }))
    const kept = { checked_ms: now_ms, packs }
    text_write(list_file(home), `${JSON.stringify(kept, null, 2)}\n`)
    return kept
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
}

export type Got = { readonly name: string; readonly version: string; readonly was: string | null }

// Fetches a pack's latest release and puts it on the shelf in place of the one kept, if any.
// The same again when it is already the latest: nothing is fetched, and nothing changes.
export async function pack_get(
  home: string,
  pack: PackListed,
  run: Git = git,
): Promise<Got | Refused> {
  assert(pack_name_pattern.test(pack.name) && repo_plain(pack.repo), 'a listed pack is plain')
  const place = path.join(packs_folder(home), pack.name)
  const was = packs_kept(home).find((kept) => kept.name === pack.name)?.version ?? null
  const version = await latest_of(run, pack.repo)

  if (version === null) return refused(`No release of the pack ${pack.name} could be reached.`)

  if (was !== null && version_compare(version, was) <= 0) {
    return { name: pack.name, version: was, was }
  }

  const folder = scratch(home)

  try {
    const release = ['--depth', '1', '--branch', `v${version}`]
    const cloned = await run(['clone', '--quiet', ...release, '--', pack.repo, folder])

    if (!cloned.ok) return refused(`The pack ${pack.name} ${version} could not be fetched.`)

    fs.rmSync(path.join(folder, '.git'), { recursive: true, force: true })
    const fetched = pack_read(folder)

    const said = `The pack ${pack.name} ${version}`

    if ('refused' in fetched) return refused(`${said} is not whole. ${fetched.refused}`)

    if (fetched.name !== pack.name || fetched.version !== version) {
      return refused(`${said} says it is ${fetched.name} ${fetched.version}.`)
    }

    if (!links_none(folder)) return refused(`${said} holds a link, or too many files.`)

    return pack_place(home, folder, place)
      ? { name: pack.name, version, was }
      : refused(`${said} could not be put in its place. Try again.`)
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
}

// The fetched pack takes the place of the kept one, which is put back if that cannot be done,
// as when another fetch put the pack there meanwhile. Whether it took the place.
function pack_place(home: string, fetched: string, place: string): boolean {
  assert(path.dirname(place) === packs_folder(home), 'a pack is kept on the shelf')
  assert(path.dirname(fetched) === packs_folder(home), 'a pack is moved within the shelf')
  const aside = `${scratch(home)}-old`
  const had = fs.existsSync(place)

  if (had) fs.renameSync(place, aside)

  try {
    fs.renameSync(fetched, place)
  } catch {
    if (had) fs.renameSync(aside, place)

    return false
  }

  fs.rmSync(aside, { recursive: true, force: true })
  return true
}

// Takes a pack off the shelf. Boards that were given it are told nothing of it from then on.
export function pack_remove(home: string, name: string): boolean {
  assert(pack_name_pattern.test(name), 'a pack is named plainly')
  const place = path.join(packs_folder(home), name)

  if (!fs.existsSync(place)) return false

  // No board is left given a pack that is gone: fetched again, it comes back given to none.
  for (const folder of board_folders(home)) {
    if (board_packs(folder).includes(name)) board_pack_set(folder, name, false)
  }

  fs.rmSync(place, { recursive: true, force: true })
  assert(!fs.existsSync(place), 'a pack removed is gone')
  return true
}

// Every board's folder there may be, bounded.
function board_folders(home: string): string[] {
  assert(path.isAbsolute(home), 'the boards are in a definite place')
  const boards = path.join(home, 'boards')
  const entries = fs.existsSync(boards) ? fs.readdirSync(boards).slice(0, boards_count_max) : []
  assert(entries.length <= boards_count_max, 'the boards are bounded')
  return entries.map((entry) => path.join(boards, entry))
}

const board_file = (folder: string) => path.join(folder, 'packs.json')

// The names of the packs a board is given, as its folder says: anything else there is no name.
export function board_packs(folder: string): string[] {
  assert(path.isAbsolute(folder), "the board's folder is a definite place")

  try {
    const names: unknown = JSON.parse(plain_read(board_file(folder), list_bytes_max) ?? '[]')

    if (!Array.isArray(names)) return []

    const plain = names.filter((name) => typeof name === 'string' && pack_name_pattern.test(name))
    return [...new Set(plain as string[])].sort().slice(0, board_packs_count_max)
  } catch {
    return []
  }
}

// Gives a board a pack, or takes it back. Its agents are told at their next start. Null when
// the board has as many packs as a board may: nothing is changed.
export function board_pack_set(folder: string, name: string, on: boolean): string[] | null {
  assert(pack_name_pattern.test(name), 'a pack is named plainly')
  const others = board_packs(folder).filter((other) => other !== name)
  const names = (on ? [...others, name] : others).sort()

  if (names.length > board_packs_count_max) return null

  fs.rmSync(board_file(folder), { recursive: true, force: true })
  text_write(board_file(folder), `${JSON.stringify(names)}\n`)
  assert(board_packs(folder).includes(name) === on, "the board's packs read back")
  return names
}

// The packs a board's agents are told: those it is given that are on the shelf, and none while
// this computer has packs switched off (shared/features.ts). An agent running then is told so
// as it is of any pack switched off.
export function packs_on(home: string, folder: string): PackKept[] {
  if (!feature_is_on('packs', home)) return []

  const given = new Set(board_packs(folder))
  return packs_kept(home).filter((pack) => given.has(pack.name))
}

// Every pack there is to show: those on the shelf and those the list names, by name. `folder`
// is the board's, or null for a board that has none yet, which is given no pack.
export function packs_shown(home: string, folder: string | null): PackShown[] {
  const given = new Set(folder === null ? [] : board_packs(folder))
  const kept = new Map(packs_kept(home).map((pack) => [pack.name, pack]))
  const known = new Map((list_kept(home)?.packs ?? []).map((pack) => [pack.name, pack]))
  const names = [...new Set([...kept.keys(), ...known.keys()])].sort()
  const used = boards_using(home)
  return names.map((name) => ({
    name,
    title: pack_title(kept.get(name) ?? known.get(name)!),
    about: kept.get(name)?.about ?? known.get(name)!.about,
    version: kept.get(name)?.version ?? null,
    latest: known.get(name)?.latest ?? null,
    on: given.has(name) && kept.has(name),
    boards: kept.has(name) ? (used.get(name) ?? 0) : 0,
  }))
}

// How many boards are given each pack, from what their folders say.
function boards_using(home: string): Map<string, number> {
  assert(path.isAbsolute(home), 'the boards are in a definite place')
  const used = new Map<string, number>()

  for (const folder of board_folders(home)) {
    for (const name of board_packs(folder)) {
      used.set(name, (used.get(name) ?? 0) + 1)
    }
  }

  assert(used.size <= boards_count_max * board_packs_count_max, 'the count is bounded')
  return used
}

// What an agent is told of its board's packs when it starts: each one's page, whole, and
// where the rest of it is.
export function packs_said(packs: readonly PackKept[]): string[] {
  if (packs.length === 0) return []

  const head = [
    'This board is given packs. A pack teaches a craft: its page below is how that work is done',
    'here, to be followed whenever the work is of its kind, and its folder holds the scripts and',
    'examples the page names. A pack is read, never written to: what the board learns goes in',
    "the board's own folder.",
  ].join(' ')
  const pages = packs.map((pack) => {
    assert(pack.page.length <= pack_page_chars_max, 'a page is within its limit')
    return `The pack "${pack.name}" ${pack.version}, in ${pack.folder}:\n${pack.page}`
  })
  return [head, ...pages]
}

// What an agent already running is told with a message, so that the board's switches hold at
// any time and not only at its start. `told` is each pack it was last told, with the version;
// `now` is what the board is given as the message is sent. A pack switched on, or released
// anew, is told whole; one switched off is taken back; and while any is on, one line names
// them, so an agent whose memory was cut short can still say what it has and find the page.
export function packs_now_said(
  told: ReadonlyMap<string, string>,
  now: readonly PackKept[],
): { said: string[]; told: Map<string, string> } {
  assert(now.length <= board_packs_count_max, 'a board has a bounded number of packs')
  const said: string[] = []

  for (const pack of now) {
    const was = told.get(pack.name)

    if (was === pack.version) continue

    const what =
      was === undefined
        ? `The pack "${pack.name}" ${pack.version} is switched on for this board now`
        : `The pack "${pack.name}" is ${pack.version} now, and this page replaces the one of ${was}`
    const how = 'follow its page whenever the work is of its kind, and read it, never write to it'
    said.push(`${what}: ${how}. It is in ${pack.folder}:\n${pack.page}`)
  }

  for (const name of told.keys()) {
    if (now.some((pack) => pack.name === name)) continue

    const stop = 'stop following its page, and do not read or run anything of its folder'
    said.push(`The pack "${name}" is switched off for this board now: ${stop}.`)
  }

  if (now.length > 0) {
    const on = now.map((pack) => `${pack.name} ${pack.version} (${pack.folder}/PACK.md)`)
    said.push(`Packs on for this board now: ${on.join(', ')}. A pack not named here is off.`)
  }

  const next = new Map(now.map((pack) => [pack.name, pack.version]))
  assert(next.size === now.length, 'each pack is on once')
  return { said, told: next }
}
