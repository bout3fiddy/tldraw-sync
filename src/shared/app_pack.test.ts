// The app as the handshake server knows it: one id for the same files however a build lists them, a
// pack that reads back as exactly what was packed, and nothing else read as a pack.

import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { app_files, app_id, app_pack_decode, app_pack_encode, app_type } from './app_pack'
import { page_native, type AppFile } from './app_pack'

const bytes = (text: string) => new TextEncoder().encode(text)
const built = (entries: [string, string][]) =>
  new Map(entries.map(([path, text]) => [path, { bytes: bytes(text), type: 'x' }]))

const files: AppFile[] = app_files(
  built([
    ['/index.html', '<!doctype html><html lang="en"><body></body></html>'],
    ['/assets/index-a1.js', 'console.log(1)'],
    ['/icon.svg', '<svg/>'],
  ]),
)

test('an app is known by its files alone, as sha256sum lists them', async () => {
  const listing = files
    .map((f) => `${createHash('sha256').update(f.bytes).digest('hex')}  ${f.path}\n`)
    .join('')
  expect(await app_id(files)).toBe(createHash('sha256').update(listing).digest('hex'))

  // The compressed copies a build keeps beside its files, and hidden files, are not the app.
  const more = built([
    ['/icon.svg', '<svg/>'],
    ['/assets/index-a1.js', 'console.log(1)'],
    ['/index.html', '<!doctype html><html lang="en"><body></body></html>'],
    ['/index.html.gz', 'gzip, different on each machine'],
    ['/assets/index-a1.js.br', 'brotli'],
    ['/.DS_Store', 'Finder'],
    ['/assets/.hidden', 'x'],
  ])
  expect(await app_id(app_files(more))).toBe(await app_id(files))

  const changed = built([['/index.html', '<html lang="en"></html>']])
  expect(await app_id(app_files(changed))).not.toBe(await app_id(files))
})

test('a pack reads back as exactly the files packed', () => {
  const pack = app_pack_encode(files)
  const read = app_pack_decode(pack)
  expect(read?.map((f) => [f.path, new TextDecoder().decode(f.bytes)])).toEqual(
    files.map((f) => [f.path, new TextDecoder().decode(f.bytes)]),
  )
})

test('nothing but a whole pack is read as one', () => {
  const pack = app_pack_encode(files)
  const index_at = 'tldraw-sync app 1\n'.length + 4
  const length = new DataView(pack.buffer).getUint32(index_at - 4)
  const with_index = (index: unknown, tail: Uint8Array) => {
    const text = bytes(JSON.stringify(index))
    const out = new Uint8Array(index_at + text.length + tail.length)
    out.set(pack.subarray(0, index_at - 4))
    new DataView(out.buffer).setUint32(index_at - 4, text.length)
    out.set(text, index_at)
    out.set(tail, index_at + text.length)
    return out
  }
  const extra = new Uint8Array(pack.length + 1)
  extra.set(pack)

  expect(app_pack_decode(pack.subarray(0, pack.length - 1))).toBeNull()
  expect(app_pack_decode(extra)).toBeNull()
  expect(app_pack_decode(bytes('PK\u0003\u0004 not a pack at all'))).toBeNull()
  expect(app_pack_decode(pack.subarray(0, index_at + length - 1))).toBeNull()
  expect(app_pack_decode(with_index([['/../etc/passwd', 1]], bytes('x')))).toBeNull()
  expect(app_pack_decode(with_index([['/a/../b', 1]], bytes('x')))).toBeNull()
  expect(app_pack_decode(with_index([['relative', 1]], bytes('x')))).toBeNull()
  expect(app_pack_decode(with_index([['//evil.example/x', 1]], bytes('x')))).toBeNull()
  expect(app_pack_decode(with_index([['/a', -1]], bytes('')))).toBeNull()
  expect(app_pack_decode(with_index([['/a', 1.5]], bytes('xx')))).toBeNull()
  expect(app_pack_decode(with_index([['/b', 1], ['/a', 1]], bytes('xy')))).toBeNull()
  expect(app_pack_decode(with_index([['/a', 1], ['/a', 1]], bytes('xy')))).toBeNull()
  expect(app_pack_decode(with_index([], bytes('')))).toBeNull()
  expect(app_pack_decode(with_index({ '/a': 1 }, bytes('x')))).toBeNull()
  expect(app_pack_decode(with_index([['/a', 1]], bytes('x')))?.length).toBe(1)
})

test('the handshake server names a file as the board does, and marks the page the same', () => {
  expect(app_type('/assets/index-a1.js')).toBe('text/javascript;charset=utf-8')
  expect(app_type('/fonts/x.WOFF2')).toBe('font/woff2')
  expect(app_type('/assets.d/noending')).toBe('application/octet-stream')

  const html = '<!doctype html><html lang="en"><body></body></html>'
  const generation = `n1-${'a'.repeat(32)}`
  expect(page_native(html, generation)).toBe(
    `<!doctype html><html data-board-native="true" data-board-generation="${generation}" ` +
      'lang="en"><body></body></html>',
  )
  expect(page_native(html, null)).toContain('<html data-board-native="true" lang="en">')
  expect(() => page_native(html, '"><script>')).toThrow()
})
