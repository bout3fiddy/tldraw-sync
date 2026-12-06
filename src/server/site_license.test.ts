// The site's boards went blank five seconds after they opened at tldraw-sync.com: its build gave
// the demo page no licence key, and every check ran on loopback, where the canvas asks for none.
import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { site_license_bind, site_license_why } from './site_license'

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

test('the site build says why it bound no key, and never repeats the key', () => {
  const none = 'no TLDRAW_LICENSE_KEY in the build\'s environment'
  expect(site_license_why({ PATH: '/bin' })).toBe(none)
  expect(site_license_why({ TLDRAW_LICENSE_KEY: '  ' })).toBe('TLDRAW_LICENSE_KEY is empty')

  const told = [`"${key}"`, `${key} ${key}`, `${key}:x`].map((value) =>
    site_license_why({ TLDRAW_LICENSE_KEY: value }),
  )
  expect(told[0]).toContain('has quotes in it')
  expect(told[1]).toContain('has a space or a line break inside')
  expect(told[2]).toContain('has U+003A, which no key has')
  for (const words of told) expect(words).not.toContain(key)
})

test('the site build reads a key as the canvas does, without what a copy carries', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'site-license-'))
  const file = path.join(folder, 'demo.html')

  try {
    // Zero-width spaces and joiners, a byte-order mark and line breaks, as a copy from a page
    // or a mail can bring: the canvas drops them, and so does the build.
    const copied =
      '\uFEFF' + key.slice(0, 8) + '\u200B' + key.slice(8, 20) + '\u200D\r\n' + key.slice(20)
    fs.writeFileSync(file, page)
    expect(site_license_bind(folder, { TLDRAW_LICENSE_KEY: copied })).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toContain(`data-canvas-license="${key}"`)

    // A character no key has, here a typographic dash, is named by its number.
    const dashed = key.slice(0, 8) + '\u2013' + key.slice(8)
    const why = site_license_why({ TLDRAW_LICENSE_KEY: dashed })
    expect(why).toContain('has U+2013, which no key has')
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
})
