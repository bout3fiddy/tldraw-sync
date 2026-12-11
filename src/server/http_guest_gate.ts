// Server-wide guest gate state: holds the active Guests registry, extracts guest tokens from
// cookies or headers (never mixing with owner device cookies), and tracks guest live sockets so
// a Kick or End Room closes every connection immediately.

import { assert } from '../shared/assert'
import {
  guest_cookie_plain,
  guest_cookie_secure,
  guest_header,
  guest_ttl_ms,
} from '../shared/multiplayer'
import { cookie_read } from '../shared/relay_frames'
import { Guests, type GuestSession } from './guests'

const token_pattern = /^[0-9a-f]{64}$/
const id_pattern = /^[0-9a-f]{16}$/

let active_guests = new Guests()

type Closable = { close(code?: number, reason?: string): void }
const guest_sockets = new Map<string, Set<Closable>>()

export function guests_store(): Guests {
  assert(active_guests instanceof Guests, 'a guests store is always present')
  assert(typeof active_guests.authenticate === 'function', 'guests store authenticates tokens')
  return active_guests
}

// Used by tests to isolate each run with a fresh Guests instance.
export function guests_reset(replacement: Guests = new Guests()): Guests {
  assert(replacement instanceof Guests, 'replacement is a Guests instance')
  for (const sockets of guest_sockets.values()) {
    for (const socket of sockets) socket.close(4002, 'Guest session ended.')
  }
  guest_sockets.clear()
  active_guests = replacement
  active_guests.on_revoke((guest_id) => guest_sockets_close(guest_id))
  assert(guest_sockets.size === 0, 'reset leaves no lingering guest sockets')
  return active_guests
}

active_guests.on_revoke((guest_id) => guest_sockets_close(guest_id))

export function guest_socket_track(guest_id: string, socket: Closable): void {
  assert(id_pattern.test(guest_id), 'tracked socket names a valid guest id')
  let set = guest_sockets.get(guest_id)
  if (set === undefined) {
    set = new Set()
    guest_sockets.set(guest_id, set)
  }
  set.add(socket)
  assert(set.has(socket), 'socket is tracked under its guest')
}

export function guest_socket_untrack(guest_id: string, socket: Closable): void {
  assert(id_pattern.test(guest_id), 'untracked socket names a valid guest id')
  const set = guest_sockets.get(guest_id)
  if (set === undefined) return
  set.delete(socket)
  if (set.size === 0) guest_sockets.delete(guest_id)
  assert(!set.has(socket), 'socket was removed from tracking')
}

export function guest_sockets_close(guest_id: string): void {
  assert(id_pattern.test(guest_id), 'closing sockets names a valid guest id')
  const set = guest_sockets.get(guest_id)
  if (set === undefined) return
  guest_sockets.delete(guest_id)
  for (const socket of [...set]) socket.close(4002, 'Your guest session ended.')
  assert(!guest_sockets.has(guest_id), 'kicked guest keeps no live socket')
}

// Extract the guest token from the request's guest cookie or header, and authenticate it.
// Over the handshake server only the __Host- guest cookie is read.
export function guest_from_request(
  request: Request,
  relay: boolean,
  now_ms: number = Date.now(),
): GuestSession | null {
  assert(typeof relay === 'boolean', 'relay flag is boolean')
  assert(Number.isFinite(now_ms) && now_ms >= 0, 'guest check has a timestamp')
  const cookies = request.headers.get('cookie')
  const candidates = [
    request.headers.get(guest_header),
    cookie_read(cookies, guest_cookie_secure),
    relay ? null : cookie_read(cookies, guest_cookie_plain),
  ]

  for (const token of candidates) {
    if (token === null || !token_pattern.test(token)) continue
    const session = active_guests.authenticate(token, now_ms)
    if (session !== null) return session
  }
  return null
}

// Whether the request carries any guest cookie or guest header (even if revoked/expired), so a
// kicked guest on localhost never silently escalates into the computer's own owner session.
export function guest_credential_present(request: Request, relay: boolean): boolean {
  assert(typeof relay === 'boolean', 'relay flag is boolean')
  const cookies = request.headers.get('cookie')
  const present =
    request.headers.has(guest_header) ||
    cookie_read(cookies, guest_cookie_secure) !== null ||
    (!relay && cookie_read(cookies, guest_cookie_plain) !== null)
  assert(typeof present === 'boolean', 'credential presence is boolean')
  return present
}

export function guest_cookie_header(token: string, secure: boolean): string {
  assert(token_pattern.test(token), 'guest cookie carries a 256-bit token')
  const name = secure ? guest_cookie_secure : guest_cookie_plain
  const age_s = Math.floor(guest_ttl_ms / 1000)
  assert(!name.startsWith('__Host-') || secure, 'a __Host- guest cookie requires https')
  const secure_attr = secure ? '; Secure' : ''
  return `${name}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age_s}${secure_attr}`
}

export function guest_cookie_clear(secure: boolean): string {
  assert(typeof secure === 'boolean', 'cookie clearing knows secure flag')
  const name = secure ? guest_cookie_secure : guest_cookie_plain
  assert(name.length > 0, 'cookie has a name')
  return `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`
}
