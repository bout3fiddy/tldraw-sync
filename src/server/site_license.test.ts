// The site's boards went blank five seconds after they opened at tldraw-sync.com: its build gave
// the demo page no licence key, and every check ran on loopback, where the canvas asks for none.
import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { site_license_bind } from './site_license'

const page = '<!doctype html>\n<html lang="en">\n  <head></head>\n</html>\n'
const key = 'tldraw-2026-12-01/WyJhYmMiXQ.sig+/='

test('the site build binds the key in its environment into the demo page, by either name', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'site-license-'))
  const file = path.join(folder, 'demo.html')

  try {
    for (const name of ['TLDRAW_LICENSE_KEY', 'tldraw_license_key', 'TLDRAW_LICENSE']) {
      fs.writeFileSync(file, page)
      expect(site_license_bind(folder, { [name]: ` ${key}\n` })).toBe(true)
      const bound = `<html data-canvas-license="${key}" lang="en">`
      expect(fs.readFileSync(file, 'utf8')).toContain(bound)
    }

    // No key, or one that could leave its attribute: the page is left as it was.
    for (const env of [{}, { TLDRAW_LICENSE_KEY: '' }, { TLDRAW_LICENSE_KEY: 'a">b' }]) {
      fs.writeFileSync(file, page)
      expect(site_license_bind(folder, env)).toBe(false)
      expect(fs.readFileSync(file, 'utf8')).toBe(page)
    }
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
})
