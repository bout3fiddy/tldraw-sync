// The canvas library's key as a page carries it: ours, which tldraw gave for any address under
// tldraw-sync.com, and how a page is bound to a key. The board (src/server/canvas_license.ts)
// and the handshake server (src/relay/worker.ts) both bind pages so.
import { assert } from './assert'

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

// The page with the key on its root, where the canvas reads it.
export function license_bind(page: string, license: string): string {
  assert(license_valid(license), 'only a plain key enters HTML')
  assert(page.split('<html ').length === 2, 'a page has one root')
  assert(!page.includes('data-canvas-license='), 'a page is bound once')
  return page.replace('<html ', `<html data-canvas-license="${license}" `)
}
