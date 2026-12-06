// The canvas library draws on an https address other than localhost only with a licence key.
// The person running the board keeps theirs beside the saved boards, in a file that is never
// checked in, or in the environment (TLDRAW_LICENSE_KEY or TLDRAW_LICENSE). A page that draws
// over https must carry it, so it reaches the browsers that open that address, nothing else.
import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'

export const license_file = 'tldraw_license_key'
const license_bytes_max = 4096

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

// The key in the environment alone, for a page built away from the boards' data.
export function license_from_env(env: Record<string, string | undefined>): string | null {
  const key = license_env(env)
  assert(key === key.trim(), 'a key is read without the space around it')
  return license_valid(key) ? key : null
}

// A key that is not plainly a key is not used, and the board runs as it does without one.
export function license_read(directory: string, env = process.env): string | null {
  assert(path.isAbsolute(directory), 'the data directory is an absolute path')
  assert(license_bytes_max < 65536, 'a key fits the entry page')
  let key = license_env(env)

  if (key === '') {
    try {
      const file = path.join(directory, license_file)

      if (fs.statSync(file).size > license_bytes_max) return null

      key = license_clean(fs.readFileSync(file, 'utf8'))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error

      return null
    }
  }

  return license_valid(key) ? key : null
}

// The page with the key on its root, where the canvas reads it.
export function license_bind(page: string, license: string): string {
  assert(license_valid(license), 'only a plain key enters HTML')
  assert(page.split('<html ').length === 2, 'a page has one root')
  assert(!page.includes('data-canvas-license='), 'a page is bound once')
  return page.replace('<html ', `<html data-canvas-license="${license}" `)
}
