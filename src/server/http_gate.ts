// Who may come in from anywhere but this Mac itself: a device paired with it, and no one else.
// The built app's files are open, as they are the same for everyone and hold nothing of the
// person's. A board's page, its drawing, chat, pictures, voice and agents need a paired device,
// which shows its token in a cookie the board set when it paired, or in a header from the page.
// Over the handshake server (relay_client.ts) the handshake server has checked the same already:
// this is the second look. A page elsewhere may not write here nor open a live connection: a write
// must come from a page of this same address.

import { assert } from '../shared/assert'
import { board_page_parse } from '../shared/board_session'
import { path_sync } from '../shared/constants'
import { cookie_read, device_cookie, relay_length_header } from '../shared/relay_frames'

export const cookie_plain = 'tldraw-sync-device'
export const device_header = 'x-board-device'
const token_pattern = /^[0-9a-f]{64}$/
const cookie_age_s = 400 * 24 * 3600

// The token a request shows that is known here: a page's header, or a cookie. A page may still
// hold the token of an earlier pairing beside a newer cookie, so each is tried. Over the handshake
// server only the secure cookie, which no other address could have set, is read; the handshake
// server passes no other.
export function device_token(
  request: Request,
  relay: boolean,
  known: (token: string) => boolean,
): string | null {
  const cookies = request.headers.get('cookie')
  assert(typeof known === 'function', 'a token is checked against the devices kept')
  const shown = [
    request.headers.get(device_header),
    cookie_read(cookies, device_cookie),
    relay ? null : cookie_read(cookies, cookie_plain),
  ]
  const found = shown.find((token) => token !== null && token_pattern.test(token) && known(token))
  assert(found === undefined || found === null || token_pattern.test(found), 'a token is hex')
  return found ?? null
}

// Whether the browser reached this page over https: the handshake server, the board's own https
// port, or Tailscale's front, which passes it on here as plain http.
export function request_secure(url: URL, relay: boolean): boolean {
  assert(typeof relay === 'boolean', 'a request came by the handshake server or not')
  assert(url.protocol === 'http:' || url.protocol === 'https:', 'a request is web')
  return relay || url.protocol === 'https:' || url.hostname.endsWith('.ts.net')
}

// The cookie a paired device keeps. Over https it is a __Host- cookie: only this exact address
// may set or read it. It goes with the device's own visits, never with another site's.
export function device_cookie_header(token: string, secure: boolean): string {
  assert(token_pattern.test(token), 'a cookie carries a device token')
  const name = secure ? device_cookie : cookie_plain
  const attributes = `Path=/; HttpOnly; SameSite=Lax; Max-Age=${cookie_age_s}`
  // A __Host- cookie is refused by every browser unless Secure, with Path=/ and no Domain.
  assert(!name.startsWith('__Host-') || secure, 'a __Host- cookie is a secure one')
  return `${name}=${token}; ${attributes}${secure ? '; Secure' : ''}`
}

// Whether a write or a live connection was sent by a page of this address. A browser always
// names the page it writes from. Over the handshake server the address is the handshake server's.
export function origin_ours(request: Request, url: URL, relay_origin: string | null): boolean {
  const secure = relay_origin === null || relay_origin.startsWith('https://')
  assert(secure, 'a handshake server is https')
  assert(url.host.length > 0, 'a request names its host')
  const origin = request.headers.get('origin')
  if (origin === null) return false
  if (relay_origin !== null) return origin === relay_origin

  try {
    return new URL(origin).host === url.host
  } catch {
    return false
  }
}

export function request_writes(request: Request): boolean {
  assert(request.method.length > 0, 'a request has a method')
  const live = request.headers.get('upgrade')?.toLowerCase() === 'websocket'
  const writes = live || (request.method !== 'GET' && request.method !== 'HEAD')
  assert(writes || !live, 'a live connection always counts as a write')
  return writes
}

export type GatePath = 'open' | 'page' | 'closed'

// What a path is to a device not paired: open (the app's files, and pairing), a page (shown a
// way to pair instead), or closed.
export function gate_path(pathname: string): GatePath {
  assert(pathname.startsWith('/'), 'a request path is absolute')
  if (pathname === '/api/devices/pair' || pathname === '/api/devices/cookie') return 'open'
  if (pathname.startsWith('/api/') || pathname === path_sync || pathname.startsWith('/.')) {
    return 'closed'
  }
  if (pathname === '/index.html' || board_page_parse(pathname) !== null) return 'page'
  assert(!pathname.startsWith('/api/') && pathname !== path_sync, 'no route of a board is open')
  return 'open'
}

// A device paired before the board set cookies kept its token in this address's own storage: it
// trades it for the cookie, once a visit, and opens the board it asked for.
const cookie_restore = `try {
  const token = localStorage.getItem('tldraw-sync.device')
  if (token && /^[0-9a-f]{64}$/.test(token) && !sessionStorage.getItem('tldraw-sync.restore')) {
    sessionStorage.setItem('tldraw-sync.restore', '1')
    fetch('/api/devices/cookie', { method: 'POST', headers: { '${device_header}': token } })
      .then((answer) => { if (answer.ok) location.reload() })
  }
} catch {}`

// What a device not paired sees in a board's place: how to pair it, and nothing of the board.
// Every address under tldraw-sync.com is the same site to a browser, another person's among
// them: a board's page may be framed by none, where a tap could be steered onto Allow, and names
// its own address to no other site.
export const page_guard_headers = {
  'x-frame-options': 'DENY',
  'referrer-policy': 'same-origin',
} as const

export function pair_page(spent: boolean): Response {
  assert(typeof spent === 'boolean', 'a code was spent or there was none')
  assert(!cookie_restore.includes('</script'), 'the script cannot end its own element')
  const words = spent
    ? 'That code was used up or is too old. Show the code on your computer again, ' +
      'and scan it once more.'
    : 'On your computer, open the board and press <b>Open on a phone or tablet</b>. ' +
      'Then scan the code with this device.'
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pair this device</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f5f2ea;
    color: #23302a; font: 18px/1.5 -apple-system, system-ui, sans-serif; }
  main { max-width: 26rem; padding: 2rem; }
  h1 { color: #2f5d46; font-size: 1.5rem; margin: 0 0 0.75rem; }
  p { margin: 0; }
</style></head>
<body><main><h1>Pair this device first</h1><p>${words}</p></main>
<script>${cookie_restore}</script></body></html>
`
  return new Response(html, {
    status: 403,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      ...page_guard_headers,
    },
  })
}

// A request on the handshake server's listener as the board's routes expect it. It is at the
// handshake server's address, which its page names as its own: each route that matches the two
// finds them the same. A body that came in chunks (relay_client.ts) gets back the length the
// visitor gave, and is held to it, so each route bounds it as it bounds any other. A body with no
// length keeps none, and is refused by them. A live connection is upgraded as it came, and judged
// by the handshake server's address.
export function relay_request(request: Request, relay_origin: string): Request {
  assert(relay_origin.startsWith('https://'), 'a handshake server is https')
  const url = new URL(request.url)
  const at = `${relay_origin}${url.pathname}${url.search}`
  assert(new URL(at).origin === relay_origin, 'a path keeps the handshake server its address')

  if (request.headers.get('upgrade') !== null) return request

  const said = request.headers.get(relay_length_header)
  const headers = new Headers(request.headers)
  headers.delete(relay_length_header)

  // A request sent to this listener whole, as the tests send one, keeps its own length.
  if (said === null) {
    const whole = { method: request.method, headers, body: request.body, signal: request.signal }
    return new Request(at, { ...whole, duplex: 'half' } as RequestInit)
  }

  headers.delete('content-length')
  const length = /^\d{1,12}$/.test(said) ? Number(said) : null
  assert(length === null || Number.isSafeInteger(length), 'a length said is whole')

  if (length !== null && request.body !== null) headers.set('content-length', String(length))

  const body = length === null || request.body === null ? null : body_held(request.body, length)
  const kept = headers.get('content-length')
  assert(body === null || kept === String(length), 'a body keeps its length')
  const init = { method: request.method, headers, body, duplex: 'half', signal: request.signal }
  return new Request(at, init as RequestInit)
}

// The bytes of a body up to the length it said it has, and an error if it brings more or less.
function body_held(body: ReadableStream<Uint8Array>, length: number): ReadableStream<Uint8Array> {
  assert(Number.isSafeInteger(length) && length >= 0, 'a body is held to a whole length')
  let read = 0
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        read += chunk.byteLength
        if (read > length) return controller.error(new Error('a body longer than it said'))
        assert(read <= length, 'never more than it said is passed on')
        controller.enqueue(chunk)
      },
      flush(controller) {
        assert(read <= length, 'a body held ends within its length')
        if (read !== length) controller.error(new Error('a body shorter than it said'))
      },
    }),
  )
}
