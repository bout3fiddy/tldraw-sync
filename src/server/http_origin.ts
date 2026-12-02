import { assert } from '../shared/assert'

// Whether a browser's request comes from the board's own page. This Mac may front the board
// with https (Tailscale serve): the page then names itself https while the board hears plain
// http for the same host, which is still the board's own page and no other site's.
export function origin_own(origin: string | null, url: URL): boolean {
  assert(url.host.length > 0, 'a request names its host')
  assert(url.protocol === 'http:' || url.protocol === 'https:', 'a request is a web request')
  return origin === url.origin || origin === `https://${url.host}`
}
