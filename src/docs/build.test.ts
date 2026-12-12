import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, test } from 'bun:test'
import { commands } from '../cli/help'
import { docs_build } from './build'
import { cli_slug, pages_all } from './nav'

const site_source = path.join(import.meta.dirname, '../../site')
const site = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-'))
fs.cpSync(site_source, site, { recursive: true })
const count = docs_build(site)
const read = (slug: string) => fs.readFileSync(path.join(site, 'docs', `${slug}.html`), 'utf8')

afterAll(() => fs.rmSync(site, { recursive: true, force: true }))

test('every command has its page', () => {
  const slugs = pages_all.map((page) => page.slug)
  expect(count).toBe(slugs.length)
  expect(new Set(slugs).size).toBe(slugs.length)
  for (const command of commands) expect(slugs).toContain(cli_slug(command))
})

// A link or picture on a page leads to a file that is there, and to a place that is in it. The
// site's root is not looked into: the landing page and its media are the site's own.
test('no link, picture or anchor leads nowhere', () => {
  const broken: string[] = []

  for (const { slug } of pages_all) {
    for (const [, to] of read(slug).matchAll(/(?:href|src|poster)="([^"]*)"/g)) {
      if (/^(https?:|data:)/.test(to!) || to === '../') continue

      const [file, anchor] = to!.split('#') as [string, string?]
      const found = path.join(site, 'docs', file || `${slug}.html`)
      const there = fs.existsSync(found)

      if (!there) broken.push(`${slug} → ${to}`)
      else if (anchor && !fs.readFileSync(found, 'utf8').includes(`id="${anchor}"`)) {
        broken.push(`${slug} → ${to}`)
      }
    }
  }

  expect(broken).toEqual([])
})

// The search leads to a page, or to a section of one by its heading's id.
test('every place the search leads to is there', () => {
  const entries = JSON.parse(fs.readFileSync(path.join(site, 'docs', 'search.json'), 'utf8')) as {
    href: string
    title: string
  }[]
  const missing: string[] = []

  for (const { href } of entries) {
    const [file, anchor] = href.split('#') as [string, string?]
    const found = path.join(site, 'docs', file)
    const there = fs.existsSync(found)
    if (!there || (anchor && !fs.readFileSync(found, 'utf8').includes(`id="${anchor}"`))) {
      missing.push(href)
    }
  }

  expect(entries.length).toBeGreaterThan(count)
  expect(entries.filter((entry) => entry.title === '')).toEqual([])
  expect(missing).toEqual([])
})

// A help table set as preformatted text hid its meanings past a phone's edge (2026-12-12).
test('a help table is rows, so a phone shows each meaning under its name; code stays code', () => {
  const page = read(cli_slug('whiteboard-edit'))
  const rows = page.match(/<dl class="rows help-rows">[\s\S]*?<\/dl>/g) ?? []

  expect(rows.length).toBe(3)
  expect(rows.join('')).toContain(
    "<dt><code>board.hush()</code></dt><dd>silence this script's tones</dd>",
  )
  expect(rows.join('')).toContain('<div class="under"><dt>seen on that screen, gone when it stops')
  expect(page).toContain('<pre class="help-code">  let n = 0, shapes = []')
})
