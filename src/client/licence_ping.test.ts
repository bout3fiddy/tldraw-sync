// Found in review: an evaluation key makes tldraw report the page's address, pairing code and
// all, to its CDN, where a reader of its logs could pair within ten minutes.

import { expect, test } from 'bun:test'
import { licence_ping_install, ping_cleaned } from './licence_ping'

const code = '0123456789abcdef0123456789abcdef'
const handshake = 'https://k7m2x9q4w8e3r5t6y2u4i8o3pa.tldraw-sync.com'
const page = `${handshake}/s/0123456789abcdef/draw?device=${code}`
const track = 'https://cdn.tldraw.com/5.7.0/watermarks/watermark-track.svg'

test('the licence report names the page, but never its pairing code', async () => {
  const asked: string[] = []
  const scope = { fetch: (async (input: RequestInfo | URL) => {
    asked.push(String(input))
    return new Response('')
  }) as typeof fetch }
  licence_ping_install(scope)

  const report = new URL(track)
  report.searchParams.set('license_type', 'evaluation')
  report.searchParams.set('url', `${page}#device=${code}`)
  await scope.fetch(report.toString())
  await scope.fetch(`/api/status?device=${code}`)

  const sent = new URL(asked[0]!)
  expect(sent.searchParams.get('url')).toBe(page.split('?')[0]!)
  expect(sent.searchParams.get('license_type')).toBe('evaluation')
  expect(asked[0]).not.toContain(code)
  // The page's own requests are left as they are.
  expect(asked[1]).toBe(`/api/status?device=${code}`)
})

test('a report whose page cannot be read reports none', () => {
  const odd = `${track}?url=not%20an%20address&version=5`
  const cleaned = new URL(String(ping_cleaned(odd)))
  expect(cleaned.searchParams.has('url')).toBe(false)
  expect(cleaned.searchParams.get('version')).toBe('5')
})
