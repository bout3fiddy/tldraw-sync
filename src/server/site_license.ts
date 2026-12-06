// tldraw-sync.com serves the landing page's boards over https, where the canvas draws a board for
// five seconds and then nothing, unless the page carries a licence key for that address. The
// site's build keeps the key in its environment. This binds it into the built demo page, as
// the Mac binds its own into its page, and says whether it did, never what the key is.
import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import { license_bind, license_clean, license_from_env } from './canvas_license'

type Env = Record<string, string | undefined>

export function site_license_bind(folder: string, env: Env): boolean {
  assert(path.isAbsolute(folder), 'the site is an absolute folder')
  const file = path.join(folder, 'demo.html')
  assert(fs.existsSync(file), 'the site is built before its key is bound')
  const license = license_from_env(env)

  if (license === null) return false

  const page = license_bind(fs.readFileSync(file, 'utf8'), license)
  assert(page.includes(`data-canvas-license="${license}"`), 'the key is on the page')
  fs.writeFileSync(file, page)
  return true
}

// Why the environment gave no key, in words that never repeat the key: the names it holds
// that look like one, and what keeps each value from being plainly a key.
export function site_license_why(env: Env): string {
  const names = Object.keys(env).filter((name) => /tldraw.*licen[cs]e/i.test(name))
  assert(names.every((name) => name.length > 0), 'a name is never empty')

  if (names.length === 0) return 'no TLDRAW_LICENSE_KEY in the build\'s environment'

  const words = names.map((name) => `${name} ${site_license_fault(env[name] ?? '')}`).join('; ')
  assert(words.length > 0, 'there is always a reason')
  return words
}

function site_license_fault(value: string): string {
  const key = license_clean(value)
  assert(key.length <= value.length, 'a cleaned key is never longer')

  if (key === '') return 'is empty'

  assert(key.length > 0, 'a key past here has characters to look at')
  if (/["'`]/.test(key)) return `has quotes in it (${key.length} characters): paste the key alone`
  if (/\s/.test(key)) return `has a space or a line break inside (${key.length} characters)`
  if (key.length > 4096) return `is ${key.length} characters, longer than a key`

  // Each character no key has, by its number alone: enough to tell a pasted dash or an
  // unusual space from the rest, and nothing of the key itself.
  const odd = [...new Set([...key].filter((character) => !/[A-Za-z0-9+/=_.-]/.test(character)))]
  const points = odd.map((character) => {
    const point = character.codePointAt(0) ?? 0
    assert(point > 0, 'a character has a number')
    return 'U+' + point.toString(16).toUpperCase().padStart(4, '0')
  })
  return `has ${points.join(' ')}, which no key has (${key.length} characters)`
}

if (import.meta.main) {
  const bound = site_license_bind(path.resolve(process.argv[2] ?? 'dist-site'), process.env)
  const unbound = `site: no canvas licence key bound (${site_license_why(process.env)}), so over ` +
    'https a board goes blank five seconds after it opens'
  console.log(bound ? 'site: the canvas licence key is bound into demo.html' : unbound)
}
