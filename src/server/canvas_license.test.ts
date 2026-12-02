import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { license_file, license_read } from './canvas_license'

test('a licence key is read from the environment or the data directory, or not used', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-license-'))

  try {
    expect(license_read(dir, {})).toBeNull()
    fs.writeFileSync(path.join(dir, license_file), ' tldraw-2026-12-01/WyJhYmMiXQ.sig+/=\n')
    expect(license_read(dir, {})).toBe('tldraw-2026-12-01/WyJhYmMiXQ.sig+/=')
    expect(license_read(dir, { TLDRAW_LICENSE_KEY: 'from-env' })).toBe('from-env')
    expect(license_read(dir, { TLDRAW_LICENSE: 'other-name' })).toBe('other-name')

    // Nothing that could leave the attribute it is written into.
    for (const bad of ['a"b', 'a b', '<script>', 'x'.repeat(4097), '']) {
      fs.writeFileSync(path.join(dir, license_file), bad)
      expect(license_read(dir, {})).toBeNull()
    }

    expect(license_read(dir, { TLDRAW_LICENSE_KEY: 'a">b' })).toBeNull()
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
