// The site's boards went blank five seconds after they opened at tldraw-sync.com: its build gave
// the demo page no licence key, and every check ran on loopback, where the canvas asks for none.
import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { license_ours } from './canvas_license'
import { site_license_bind } from './site_license'

const page = '<!doctype html>\n<html lang="en">\n  <head></head>\n</html>\n'

test('the site build binds our key into the demo page, whatever its environment holds', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'site-license-'))
  const file = path.join(folder, 'demo.html')
  const before = process.env.TLDRAW_LICENSE_KEY

  try {
    process.env.TLDRAW_LICENSE_KEY = 'tldraw-2026-12-16/WyJhYmMiXQ.trial'
    fs.writeFileSync(file, page)
    site_license_bind(folder)
    const bound = `<html data-canvas-license="${license_ours}" lang="en">`
    expect(fs.readFileSync(file, 'utf8')).toContain(bound)
  } finally {
    if (before === undefined) delete process.env.TLDRAW_LICENSE_KEY
    else process.env.TLDRAW_LICENSE_KEY = before
    fs.rmSync(folder, { recursive: true, force: true })
  }
})
