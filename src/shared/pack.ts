// A pack: a folder that teaches a board's agents a craft. It holds PACK.md, one page they are
// told at the start, pack.json, which names it, and beside those whatever the page points to:
// scripts, parts, examples. A pack lives in a git repository of its own, and a release of it is
// a tag there, v1.2.3, so nothing outside the pack's own repository says which is the latest.
//
// The list of packs is another repository holding packs.json, which says only where each pack
// is: releasing a pack never touches the list.

import { assert } from './assert'

export const pack_name_pattern = /^[a-z][a-z0-9-]{0,31}$/
export const pack_version_pattern = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/
export const pack_about_chars_max = 200
export const pack_page_chars_max = 8000
export const packs_count_max = 64
// The pages of a board's packs are all told to its agents at once: few enough to be read.
export const board_packs_count_max = 8
const repo_chars_max = 200
// More than git prints within the megabyte its answer is held to.
const tags_count_max = 100_000

// A pack as the list names it.
export type PackListed = { readonly name: string; readonly about: string; readonly repo: string }

// A pack as its own pack.json names it.
export type PackNamed = { readonly name: string; readonly about: string; readonly version: string }

// A pack as a board's sheet shows it: the version kept here, if any, the latest known release,
// if the list was read, and whether this board's agents are told it.
export type PackShown = {
  readonly name: string
  readonly about: string
  readonly version: string | null
  readonly latest: string | null
  readonly on: boolean
}

// Where a pack is fetched from: an https address, or a folder on this computer for a pack
// being written. Nothing else: git takes other spellings as programs to run or flags to obey.
export function repo_plain(repo: unknown): repo is string {
  if (typeof repo !== 'string' || repo.length > repo_chars_max) return false

  if (/[\s\0-\x1f\x7f]/u.test(repo)) return false

  return /^https:\/\/[a-z0-9.-]+\/[\w.\-/]+$/iu.test(repo) || /^\/[\w.\-/ ]+$/u.test(repo)
}

const about_plain = (about: unknown): about is string =>
  typeof about === 'string' &&
  about.length <= pack_about_chars_max &&
  !/[\0-\x1f\x7f]/u.test(about)

function json_object(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    const plain = typeof value === 'object' && value !== null && !Array.isArray(value)
    return plain ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

// The list, or null when it is not one: a list with one bad line is refused whole, so a
// mistake in it is seen, not half obeyed.
export function list_parse(text: string): PackListed[] | null {
  const packs = json_object(text)?.packs

  if (!Array.isArray(packs) || packs.length > packs_count_max) return null

  const listed: PackListed[] = []

  for (const pack of packs as { name?: unknown; about?: unknown; repo?: unknown }[]) {
    if (typeof pack !== 'object' || pack === null) return null

    const { name, about, repo } = pack

    if (typeof name !== 'string' || !pack_name_pattern.test(name)) return null

    if (!about_plain(about) || !repo_plain(repo)) return null

    if (listed.some((other) => other.name === name)) return null

    listed.push({ name, about, repo })
  }

  assert(listed.length === packs.length, 'every listed pack was read')
  assert(new Set(listed.map((pack) => pack.name)).size === listed.length, 'each is listed once')
  return listed
}

export function pack_json_parse(text: string): PackNamed | null {
  const { name, about, version } = json_object(text) ?? {}

  if (typeof name !== 'string' || !pack_name_pattern.test(name)) return null

  if (typeof version !== 'string' || !pack_version_pattern.test(version)) return null

  if (!about_plain(about)) return null

  assert(name.length <= 32 && about.length <= pack_about_chars_max, 'a named pack is short')
  return { name, about, version }
}

// Which of two versions is the later: below zero when `a` is the earlier, zero when the same.
export function version_compare(a: string, b: string): number {
  assert(a.length <= 20 && b.length <= 20, 'a version is short')
  const left = pack_version_pattern.exec(a)
  const right = pack_version_pattern.exec(b)
  assert(left !== null && right !== null, 'versions are three numbers')

  for (let at = 1; at <= 3; at++) {
    const difference = Number(left[at]) - Number(right[at])

    if (difference !== 0) return difference
  }

  return 0
}

// The latest release among a repository's tags, as `git ls-remote --tags` prints them: one
// "<commit>\trefs/tags/<tag>" a line. Tags that are not v<version> are someone's own marks.
export function version_latest(tags: string): string | null {
  let latest: string | null = null
  const lines = tags.split('\n')
  assert(lines.length <= tags_count_max, 'a repository has a bounded number of tags')

  for (const line of lines) {
    const tag = /\trefs\/tags\/v([0-9.]+)(\^\{\})?$/u.exec(line)?.[1]

    if (tag === undefined || !pack_version_pattern.test(tag)) continue

    if (latest === null || version_compare(tag, latest) > 0) latest = tag
  }

  assert(latest === null || pack_version_pattern.test(latest), 'the latest is a version')
  return latest
}
