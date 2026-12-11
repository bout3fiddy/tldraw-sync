// The home road. A device paired at the handshake server opens its page from the handshake server,
// wherever it is. At home that page may talk straight to this computer, at its own https name, and
// leave the handshake server out: the page asks the computer, through the handshake server, for a
// ticket (`/api/road`), and shows it to the computer's own address. A ticket stands for the device
// that asked, only at this computer's own name, only from a page of this computer's own handshake
// server, and only for some hours. The handshake server carries what is left: the page itself, and
// everything when the device is away.
//
// A browser sends a page's requests to another address only if that address allows the page by
// name (CORS), so the computer answers the handshake server's page and no other. The ticket is the
// lock; the page's address is a second look, as it is at the handshake server.

import { assert } from '../shared/assert'
import { path_sync } from '../shared/constants'

export const road_path = '/api/road'
export const road_header = 'x-board-road'
export const road_param = 'road'

const ticket_pattern = /^[0-9a-f]{64}$/
const token_pattern = /^[0-9a-f]{64}$/
const tickets_max = 256
const tickets_device_max = 8
const ticket_age_ms = 12 * 3600 * 1000
const headers_asked_max = 256
const methods_allowed = 'GET, HEAD, POST, PUT, DELETE'

type Ticket = { readonly token: string; readonly until_ms: number }

// Kept in memory only: a restart forgets every ticket, and a page asks again.
const tickets = new Map<string, Ticket>()

export function road_tickets_forget(): void {
  tickets.clear()
  assert(tickets.size === 0, 'no ticket outlives a reset')
}

// A ticket for the device whose token came in by the handshake server. The oldest gives way to a
// new one.
export function road_ticket_mint(token: string, now_ms: number): string {
  assert(token_pattern.test(token), 'a ticket stands for a device token')
  assert(Number.isFinite(now_ms) && now_ms >= 0, 'a ticket is dated on a clock')

  for (const [ticket, kept] of tickets) {
    if (kept.until_ms <= now_ms) tickets.delete(ticket)
  }

  // A device holds a few, for a few pages of it: asking for more costs it its own oldest, and
  // no other device's.
  const own = [...tickets].filter(([, kept]) => kept.token === token).map(([ticket]) => ticket)
  for (const ticket of own.slice(0, Math.max(0, own.length - tickets_device_max + 1))) {
    tickets.delete(ticket)
  }

  while (tickets.size >= tickets_max) {
    const oldest = tickets.keys().next().value
    assert(oldest !== undefined, 'a full map has a first key')
    tickets.delete(oldest)
  }

  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const ticket = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
  tickets.set(ticket, { token, until_ms: now_ms + ticket_age_ms })
  assert(ticket_pattern.test(ticket), 'a ticket is 32 bytes of hex')
  assert(tickets.size <= tickets_max, 'the tickets kept are bounded')
  return ticket
}

export type RoadOrigins = { readonly own: string | null; readonly handshake: string | null }

// What the home road carries: the board's own api, and its live connection. Never the routes
// that hand out a device's lasting token or a code to pair another (/api/devices): a ticket is
// good for some hours at home, and can be traded for nothing that outlasts it.
export function road_carries(pathname: string): boolean {
  assert(pathname.startsWith('/'), 'a request path is absolute')
  if (pathname === '/api/devices' || pathname.startsWith('/api/devices/')) return false

  return pathname.startsWith('/api/') || pathname === path_sync
}

// Whether a request is at this computer's own https name and sent by a page of its own handshake
// server: the only page, at the only address, the home road is for.
function road_addressed(request: Request, url: URL, origins: RoadOrigins): boolean {
  if (origins.own === null || origins.handshake === null) return false

  assert(origins.own.startsWith('https://'), 'the computer has an https name of its own')
  assert(origins.handshake.startsWith('https://'), 'a handshake server is https')
  return request.headers.get('origin') === origins.handshake && url.origin === origins.own
}

// The token of the device a request on the home road stands for, or null when it is not such a
// request. A live connection cannot carry a header from a page, so it shows its ticket in its
// address; every other request shows it in a header, and one in an address is not read.
export function road_token(
  request: Request,
  url: URL,
  origins: RoadOrigins,
  now_ms: number,
): string | null {
  assert(Number.isFinite(now_ms) && now_ms >= 0, 'a ticket is judged on a clock')
  if (!road_addressed(request, url, origins)) return null

  if (!road_carries(url.pathname)) return null

  // An address's ticket is read for the live connection alone, as a browser opens one.
  const upgrade = request.headers.get('upgrade')
  const live = upgrade?.toLowerCase() === 'websocket' && url.pathname === path_sync
  if (upgrade !== null && !(live && request.method === 'GET')) return null

  const shown = live ? url.searchParams.get(road_param) : request.headers.get(road_header)
  if (shown === null || !ticket_pattern.test(shown)) return null

  const kept = tickets.get(shown)
  if (kept === undefined) return null

  if (kept.until_ms <= now_ms) {
    tickets.delete(shown)
    return null
  }

  assert(token_pattern.test(kept.token), 'a ticket kept stands for a token')
  return kept.token
}

// Whether the handshake server's page showed a ticket here that opens nothing: one too old, or of
// before a restart. The page is told so in words it can read, and takes the handshake server
// instead.
export function road_closed(request: Request, url: URL, origins: RoadOrigins): boolean {
  assert(url.pathname.startsWith('/'), 'a request path is absolute')
  const live = request.headers.get('upgrade') !== null
  const ours = road_addressed(request, url, origins) && road_carries(url.pathname)
  return !live && ours && request.headers.has(road_header)
}

// The browser's question before it sends the handshake server's page's request here: may that page
// send it? Yes to the handshake server's page at this computer's own name, and nothing to anyone
// else. It grants no entry: the request that follows still shows its ticket.
export function road_preflight(request: Request, url: URL, origins: RoadOrigins): Response | null {
  if (request.method !== 'OPTIONS' || !road_addressed(request, url, origins)) return null
  if (!request.headers.has('access-control-request-method')) return null

  assert(origins.handshake !== null, 'a request addressed by the handshake server names it')
  const asked = request.headers.get('access-control-request-headers') ?? ''
  const plain = asked.length <= headers_asked_max && /^[A-Za-z0-9\-, ]*$/.test(asked)
  const headers = new Headers({
    'access-control-allow-origin': origins.handshake,
    'access-control-allow-methods': methods_allowed,
    'access-control-allow-headers': plain ? asked : '',
    'access-control-allow-private-network': 'true',
    'access-control-max-age': '600',
    'cache-control': 'no-store',
    vary: 'origin',
  })
  return new Response(null, { status: 204, headers })
}

// The same request as the routes expect one from this address's own page: with the device's
// token, and named as written from here. The ticket goes no further. What the browser says of the
// request goes too, as on a direct line: from the handshake server's page to this name it says
// "same-site", which the routes that delete would read as another site's page.
export function road_request(request: Request, url: URL, token: string): Request {
  assert(token_pattern.test(token), 'a road request stands for a device')
  assert(request.headers.get('upgrade') === null, 'a live connection is upgraded as it came')
  const headers = new Headers(request.headers)
  headers.delete(road_header)

  for (const name of [...headers.keys()]) if (name.startsWith('sec-fetch-')) headers.delete(name)

  headers.set('x-board-device', token)
  headers.set('origin', url.origin)
  const whole = { method: request.method, headers, body: request.body, signal: request.signal }
  assert(!headers.has(road_header), 'a ticket is read once, at the gate')
  assert(!headers.has('sec-fetch-site'), 'the page is named here, not by its browser')
  return new Request(request.url, { ...whole, duplex: 'half' } as RequestInit)
}

// An answer the handshake server's page is let read. Without this a browser gives the page nothing
// of it.
export function road_answer(response: Response, handshake: string): Response {
  assert(handshake.startsWith('https://'), 'a handshake server is https')
  const headers = new Headers(response.headers)
  headers.set('access-control-allow-origin', handshake)
  // Name the headers explicitly as well as `*`: WebKit/Safari can hide Content-Range and
  // Accept-Ranges behind a bare wildcard on cross-origin 206 video responses.
  const exposed = new Set([
    'content-type',
    'content-length',
    'content-range',
    'accept-ranges',
    'cache-control',
    'etag',
    'x-document-hash',
  ])
  for (const name of response.headers.keys()) {
    const lower = name.toLowerCase()
    if (lower !== 'set-cookie' && !lower.startsWith('access-control-')) exposed.add(lower)
  }
  headers.set('access-control-expose-headers', [...exposed].join(', '))
  headers.append('vary', 'origin')
  headers.delete('set-cookie')
  const { status, statusText } = response
  assert(!headers.has('access-control-allow-credentials'), 'no cookie rides the home road')
  return new Response(response.body, { status, statusText, headers })
}
