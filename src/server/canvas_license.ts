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

// A key that is not plainly a key is not used, and the board runs as it does without one.
export function license_read(directory: string, env = process.env): string | null {
  assert(path.isAbsolute(directory), 'the data directory is an absolute path')
  assert(license_bytes_max < 65536, 'a key fits the entry page')
  let key = (env.TLDRAW_LICENSE_KEY ?? env.TLDRAW_LICENSE ?? '').trim()

  if (key === '') {
    try {
      const file = path.join(directory, license_file)

      if (fs.statSync(file).size > license_bytes_max) return null

      key = fs.readFileSync(file, 'utf8').trim()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error

      return null
    }
  }

  return license_valid(key) ? key : null
}
