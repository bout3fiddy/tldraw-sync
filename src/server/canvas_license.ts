// The canvas library draws on an https address other than localhost only with a licence key.
// Every board carries ours, which tldraw gave for any address under tldraw-sync.com: each
// computer's own name, its door and the landing page. A person may keep a key of their own beside
// the saved boards, in a file that is never checked in, or in the environment (TLDRAW_LICENSE_KEY
// or TLDRAW_LICENSE), and that one is used instead. A page carries the key on its root, where the
// browsers that open the board read it.
import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'

export const license_file = 'tldraw_license_key'
const license_bytes_max = 4096

// A hobby key, with tldraw's watermark, until 2027-12-08: canvas_license.test.ts checks it as the
// canvas does. Ask tldraw for the next one before then.
export const license_ours = [
  'tldraw-swadhin-nanda-2027-12-08/',
  'WyJPZHNzbU9JaCIsWyIqLnRsZHJhdy1zeW5jLmNvbSIsIioudGFpbGI4MDIwYS50',
  'cy5uZXQiXSw3MywiMjAyNy0xMi0wOCJd',
  '.+2yyJl+Et82G6N7etWWBfTGLm6+//IC+IkvNsfrGkpW+H0PTrZZ+5b5w4hHZeIi',
  'GoG/kBw48IZAPBsSZNF/m3A',
].join('')

export function license_valid(key: string): boolean {
  assert(typeof key === 'string', 'a key is text')
  assert(license_bytes_max > 0, 'a key has a bounded length')
  return key.length > 0 && key.length <= license_bytes_max && /^[A-Za-z0-9+/=_.-]+$/.test(key)
}

// A key as the canvas library reads it: without the invisible characters and line breaks that a
// copy from a web page or a mail can carry, and without the space around it.
export function license_clean(value: string): string {
  const key = value.replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\r?\n|\r/g, '').trim()
  assert(key.length <= value.length, 'a cleaned key is never longer')
  return key
}

// The key in the environment, under either name and in either case: a host's settings may keep
// a name in lower case.
function license_env(env: Record<string, string | undefined>): string {
  assert(typeof env === 'object' && env !== null, 'the environment is a map of names')

  for (const name of ['TLDRAW_LICENSE_KEY', 'TLDRAW_LICENSE']) {
    for (const [key, value] of Object.entries(env)) {
      if (key.toUpperCase() !== name || value === undefined) continue

      const found = license_clean(value)

      if (found !== '') return found
    }
  }

  return ''
}

// A key of the person's own, if it is plainly a key, and ours otherwise.
export function license_read(directory: string, env = process.env): string {
  assert(path.isAbsolute(directory), 'the data directory is an absolute path')
  assert(license_valid(license_ours), 'our key is plainly a key')
  const key = license_env(env) || license_kept(directory)
  return license_valid(key) ? key : license_ours
}

// The key kept beside the boards, or nothing when there is none or it is far too long for one.
function license_kept(directory: string): string {
  assert(license_bytes_max < 65536, 'a key fits the entry page')
  const file = path.join(directory, license_file)

  try {
    if (fs.statSync(file).size > license_bytes_max) return ''

    return license_clean(fs.readFileSync(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error

    return ''
  }
}

// The moment a key stops working, from its middle part: base64 JSON whose third entry is its
// flags and fourth the day it ends, the whole of which still counts. A perpetual key (flag 2)
// ends only for canvases newer than that day, so it never ends here. Null when the key says no
// day that can be read.
export function license_end_ms(key: string): number | null {
  assert(typeof key === 'string', 'a key is text')
  const encoded = key.split('.')[0]?.split('/')[1] ?? ''

  try {
    const data: unknown = JSON.parse(atob(encoded))
    if (!Array.isArray(data)) return null
    if (typeof data[2] !== 'number' || typeof data[3] !== 'string') return null
    if ((data[2] & 2) !== 0) return null

    const day_ms = Date.parse(data[3])
    return Number.isFinite(day_ms) ? day_ms + 86_400_000 : null
  } catch {
    return null
  }
}

// The page with the key on its root, where the canvas reads it.
export function license_bind(page: string, license: string): string {
  assert(license_valid(license), 'only a plain key enters HTML')
  assert(page.split('<html ').length === 2, 'a page has one root')
  assert(!page.includes('data-canvas-license='), 'a page is bound once')
  return page.replace('<html ', `<html data-canvas-license="${license}" `)
}
