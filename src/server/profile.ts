// The owner's own display name, kept in a tiny JSON file beside the boards so guests see a real
// name instead of "Host". Plain text only, 1 to 24 characters, never a full user profile.

import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import { person_name_clean, person_name_length_max } from '../shared/multiplayer'

const profile_file = 'profile.json'
const profile_bytes_max = 512

export function profile_name_read(home: string | null): string | null {
  assert(home === null || path.isAbsolute(home), 'the profile home is a definite folder')
  if (home === null) return null

  const file = path.join(home, profile_file)
  if (!fs.existsSync(file)) return null

  try {
    const stat = fs.statSync(file)
    if (!stat.isFile() || stat.size > profile_bytes_max) return null
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { name?: unknown }
    const name = person_name_clean(parsed?.name)
    assert(name === null || name.length <= person_name_length_max, 'kept name is bounded')
    return name
  } catch {
    return null
  }
}

export function profile_name_write(home: string, raw: unknown): string | null {
  assert(path.isAbsolute(home), 'the profile home is an absolute path')
  const clearing = raw === null || (typeof raw === 'string' && raw.trim() === '')
  const name = clearing ? '' : person_name_clean(raw)
  if (name === null) return null

  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  const file = path.join(home, profile_file)
  const temp = `${file}.${process.pid}.tmp`
  const payload = JSON.stringify({ name })
  assert(Buffer.byteLength(payload) <= profile_bytes_max, 'written profile is small')
  fs.writeFileSync(temp, `${payload}\n`, { mode: 0o600 })
  fs.renameSync(temp, file)
  return name
}
