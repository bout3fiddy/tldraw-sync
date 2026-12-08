// tldraw's licence check reports the page's address to tldraw's CDN for an evaluation key, as
// the person's is (LicenseManager.maybeTrack: watermark-track.svg?…&url=<location.href>). A page
// opened from a QR keeps its pairing code in its address, for an icon saved from it, and the
// code is good for ten minutes and three devices: the report gets the address without its query
// or fragment. Nothing else the page fetches is touched.

import { assert } from '../shared/assert'

const track_path = '/watermarks/watermark-track.svg'

export function ping_cleaned(input: RequestInfo | URL): RequestInfo | URL {
  if (typeof input !== 'string' && !(input instanceof URL)) return input

  const url = URL.parse(String(input))
  if (url === null || !url.pathname.endsWith(track_path)) return input

  const page = url.searchParams.get('url')
  const plain = page === null ? null : URL.parse(page)

  if (plain === null) {
    url.searchParams.delete('url')
  } else {
    plain.search = ''
    plain.hash = ''
    url.searchParams.set('url', plain.toString())
  }

  assert(!url.searchParams.get('url')?.includes('?'), 'no query of the page is reported')
  return url.toString()
}

export function licence_ping_install(scope: { fetch: typeof fetch }): void {
  const sent = scope.fetch.bind(scope)
  assert(typeof sent === 'function', 'there is a fetch to wrap')
  scope.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    sent(ping_cleaned(input), init)) as typeof fetch
}
