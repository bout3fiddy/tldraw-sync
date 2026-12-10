// The handshake server's own judgement, case by case, for what review found: each case is a request
// a paired browser can be made to send by a page elsewhere, or a Mac's answer that would reach past
// its own address. None may cut the Mac off, take a stream for good, or touch another address.

import { expect, test } from 'bun:test'
import { RelayClientCore, type ClientAction } from '../server/relay_client_core'
import { frame, frame_encode } from '../shared/relay_frames'
import { device_cookie, frame_decode, headers_crossing } from '../shared/relay_frames'
import type { Header } from '../shared/relay_frames'
import { data_answer, HandshakeCore, mac_outdated, not_carried } from './handshake_core'
import type { HandshakeAction, Visit } from './handshake_core'

const own = 'https://k7m2x9q4w8e3r5t6y2u4i8o3pa.tldraw-sync.com'
const key = 'a'.repeat(64)
const code = 'c'.repeat(64)
const minute_ms = 60_000
const app = 'e'.repeat(64)
const generation = `n1-${'7'.repeat(32)}`

function handshake_with_mac(code_until_ms = 0, said = true): HandshakeCore {
  const handshake = new HandshakeCore(own)
  handshake.restore({ devices: [key], codes: [[code, code_until_ms]] }, [], false, null)
  handshake.mac_open()
  if (said) handshake.from_mac(frame_encode({ type: frame.app, id: 0, app, generation }), 0)
  return handshake
}

function visit(path: string, headers: Header[] = [], shown: Partial<Visit> = {}): Visit {
  return {
    method: 'GET',
    path,
    headers,
    websocket: false,
    body: false,
    ip: '192.0.2.1',
    origin: null,
    navigates: false,
    key_digest: key,
    code_digest: null,
    ...shown,
  }
}

const frames_to_mac = (actions: HandshakeAction[]) =>
  actions.flatMap((a) => (a.kind === 'mac' ? [a.bytes] : []))

// Found in review: an image tag on a page elsewhere sent the paired browser to a path the Mac
// refuses, and the Mac left its handshake server over it, dropping every live connection; a head
// too large to send took a stream and never gave it back, until the handshake server said Busy to
// everyone.
test('a request the Mac could not take is refused, and the Mac stays connected', () => {
  const handshake = handshake_with_mac()
  const mac = new RelayClientCore()
  const long_header: Header = ['x-long', 'x'.repeat(8000)]

  for (const shown of [
    visit('/?a=\\'),
    visit(`/?${'a'.repeat(9000)}`),
    visit('/', [long_header, long_header, ['x-more', 'y'.repeat(4000)]]),
  ]) {
    const result = handshake.visit(shown, 1000)
    expect('refused' in result && result.refused.status).toBe(400)
    expect(handshake.streams_open).toBe(0)
    expect(handshake.mac_here).toBe(true)
  }

  // Whatever the handshake server lets in, the Mac takes without leaving.
  const fine = handshake.visit(visit('/s/0123456789abcdef/draw?x=1'), 1000)
  if (!('id' in fine)) throw new Error('a plain request was refused')
  for (const bytes of frames_to_mac(fine.actions)) {
    expect(mac.from_handshake(bytes).some((a) => a.kind === 'leave')).toBe(false)
  }
})

// A Mac decides its own codes, so another person's Mac could hand out a link that pairs for a
// year, a page on tldraw-sync.com for anyone. The handshake server honours a code for minutes only.
test('a code lives at the handshake server no longer than a code lives on a Mac', () => {
  const now = 10 * minute_ms
  const pairing = { key_digest: null, code_digest: code }
  const soon = handshake_with_mac(now + 9 * minute_ms)
  expect('id' in soon.visit(visit('/draw?device=x', [], pairing), now)).toBe(true)

  const forever = handshake_with_mac(now + 365 * 24 * 60 * minute_ms)
  const refused = forever.visit(visit('/draw?device=x', [], pairing), now)
  expect('refused' in refused && refused.refused.status).toBe(404)
})

// Clear-Site-Data from any one address under tldraw-sync.com clears the cookies of all of them:
// every person's devices would have to pair again.
test('a Mac may not clear what browsers keep for tldraw-sync.com', () => {
  const kept = data_answer(200, [
    ['content-type', 'application/json'],
    ['clear-site-data', '"cookies"'],
    ['set-cookie', 'other=1; Domain=tldraw-sync.com'],
  ])
  expect(kept?.map(([name]) => name)).toEqual([
    'content-type',
    'x-content-type-options',
    'content-security-policy',
  ])
})

// Found in review: a board whose opening is larger than the handshake server carries made the Mac's
// side assert, outside any guard, and the board process ended each time the board was opened.
test('a message too large for the handshake server ends its connection, never the board', () => {
  const mac = new RelayClientCore()
  const open = frame_encode({ type: frame.ws_open, id: 7, path: '/sync', headers: [] })
  const opened = mac.from_handshake(open)
  expect(opened.map((a) => a.kind)).toEqual(['ws_open'])
  expect(mac.ws_opened(7, null).map((a) => a.kind)).toEqual(['handshake'])
  let ended: ClientAction[] = []
  expect(() => (ended = mac.ws_message(7, 'x'.repeat(17 * 1024 * 1024)))).not.toThrow()
  expect(ended.map((a) => a.kind)).toEqual(['handshake', 'ws_close'])
  expect(mac.streams_open).toBe(0)
})

// Found in review: a Mac said the same code anew every few minutes, each time good for ten more,
// and one link stayed a way in for days. A code heard once keeps the life it was first given.
test('a code the handshake server has heard of never lives longer for being said again', () => {
  const now = 10 * minute_ms
  const pairing = { key_digest: null, code_digest: code }
  const handshake = handshake_with_mac(now + 9 * minute_ms)
  const codes: [string, number][] = [[code, now + 30 * minute_ms]]
  const again = frame_encode({ type: frame.keys, id: 0, devices: [key], codes })
  handshake.from_mac(again, now)
  const early = handshake.visit(visit('/draw?device=x', [], pairing), now + 8 * minute_ms)
  expect('id' in early).toBe(true)
  const late = handshake.visit(visit('/draw?device=x', [], pairing), now + 10 * minute_ms)
  expect('refused' in late).toBe(true)
})

// Found in review: one Mac could keep 64 live messages of 16 MB each half sent, a gigabyte held
// where other people's handshake servers may share the memory. What a handshake server holds
// unfinished is bounded.
test('a handshake server holds a bounded amount of unfinished live messages', () => {
  const handshake = handshake_with_mac()
  const piece = new Uint8Array(60_000)
  let dropped = false
  for (let n = 0; n < 4 && !dropped; n++) {
    const opened = handshake.visit(visit('/sync', [], { websocket: true, origin: own }), 1000)
    if (!('id' in opened)) throw new Error('a live connection was refused')
    handshake.from_mac(frame_encode({ type: frame.ws_accept, id: opened.id, protocol: null }), 0)
    for (let sent = 0; sent < 15 * 1024 * 1024 && !dropped; sent += piece.length) {
      const data = { type: frame.ws_data, id: opened.id, binary: true, more: true, bytes: piece }
      dropped = handshake.from_mac(frame_encode(data), 0).some((a) => a.kind === 'drop_mac')
    }
  }
  expect(dropped).toBe(true)
})

// Found in review: after thirty misses a real handshake server said "Too many tries" where a label
// no Mac owns said "Nothing here", which told a stranger the handshake server was real. Both say
// the same.
test('a handshake server no visitor may enter looks like none, however often tried', () => {
  const handshake = handshake_with_mac()
  const stranger = { key_digest: 'f'.repeat(64) }
  for (let n = 0; n < 100; n++) {
    const tried = handshake.visit(visit('/', [], stranger), 1000 + n)
    expect('refused' in tried && tried.refused.status).toBe(404)
  }
})

// Found in review: a cookie came through after the cap on headers, and the handshake server failed
// on it.
test('a request with too many headers still crosses whole, its cookie included or not', () => {
  const many = Array.from({ length: 64 }, (_, n) => [`x-${n}`, 'v'] as const)
  const crossing = headers_crossing([...many, ['cookie', `${device_cookie}=${'a'.repeat(64)}`]])
  expect(crossing.length).toBeLessThanOrEqual(64)
})

// Found in review: a Mac's cookie with a Domain of its own reached the visitor, held back only by
// the browser's own rule for __Host- names.
test('a Mac sets only its own device cookie, for its own address alone', () => {
  const token = 'a'.repeat(64)
  const kept = data_answer(200, [
    ['set-cookie', `${device_cookie}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax`],
    ['set-cookie', `${device_cookie}=${token}; Path=/; Secure; Domain=tldraw-sync.com`],
    ['set-cookie', `${device_cookie}=${token}; Path=/; Secure; domain=.tldraw-sync.com`],
    ['set-cookie', `${device_cookie}=x; Path=/; Secure`],
  ])
  const set = `${device_cookie}=${token}; Path=/; HttpOnly; SameSite=Lax; Secure`
  expect(kept?.filter(([name]) => name === 'set-cookie')).toEqual([['set-cookie', set]])
})

// A Mac answers a page with whatever it likes: the visitor is given the Mac's word on the device
// and nothing of its page, and the Mac is told to stop sending it.
test('a Mac\'s own page is never what a visitor at its handshake server is shown', () => {
  const handshake = handshake_with_mac()
  const opened = handshake.visit(visit('/s/0123456789abcdef/draw?device=x'), 1000)
  if (!('id' in opened)) throw new Error('a page was not asked of the Mac')
  const token = 'b'.repeat(64)
  const cookie = `${device_cookie}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax`
  const headers: Header[] = [
    ['content-type', 'text/html'],
    ['set-cookie', cookie],
  ]
  const answer = frame_encode({ type: frame.response, id: opened.id, status: 200, headers })
  const answered = handshake.from_mac(answer, 0)
  const written = `${device_cookie}=${token}; Path=/; HttpOnly; SameSite=Lax; Secure`
  expect(answered.filter((a) => a.kind !== 'mac')).toEqual([
    { kind: 'page', id: opened.id, status: 200, cookie: written },
  ])
  const told = frames_to_mac(answered).map((bytes) => frame_decode(bytes))
  expect(told).toEqual([{ type: frame.abort, id: opened.id }])
  const page = new TextEncoder().encode('<script>steal()</script>')
  const more = handshake.from_mac(frame_encode({ type: frame.body, id: opened.id, bytes: page }), 0)
  expect(more).toEqual([])
  expect(handshake.streams_open).toBe(0)
  expect(handshake.mac_here).toBe(true)
})

// The app's files are the handshake server's own copy of the build the Mac says it runs. Nothing
// the Mac could serve at a file's address is asked of it.
test('the app\'s files never come from the Mac', () => {
  const handshake = handshake_with_mac()
  for (const path of ['/assets/index-x.js', '/icon.svg', '/demo.html', '/anything']) {
    const given = handshake.visit(visit(`${path}?v=1`), 1000)
    expect(given).toEqual({ file: path, app: { id: app, generation } })
  }
  expect(handshake.streams_open).toBe(0)
})

// Of a Mac's answers to the board's routes only data goes on: never a page, a script, a style,
// an SVG, a redirect elsewhere, or a type said twice; and what goes on runs nothing if opened.
test('a Mac answers its handshake server with data only', () => {
  const refused: [number, Header[]][] = [
    [200, [['content-type', 'text/html; charset=utf-8']]],
    [200, [['content-type', 'TEXT/HTML']]],
    [200, [['content-type', 'application/xhtml+xml']]],
    [200, [['content-type', 'text/javascript']]],
    [200, [['content-type', 'application/javascript']]],
    [200, [['content-type', 'text/css']]],
    [200, [['content-type', 'image/svg+xml']]],
    [200, [['content-type', 'application/xml']]],
    [200, [['content-type', 'application/wasm']]],
    [200, [['content-type', 'image/png'], ['content-type', 'text/html']]],
    [302, [['location', 'https://evil.example/']]],
    [307, [['location', '/elsewhere']]],
    [403, [['content-type', 'text/html']]],
  ]
  for (const [status, headers] of refused) expect(data_answer(status, headers)).toBeNull()

  const kept = data_answer(200, [
    ['content-type', 'image/png'],
    ['content-length', '10'],
    ['refresh', '0; url=https://evil.example/'],
    ['link', '<https://evil.example/x.js>; rel=preload'],
    ['access-control-allow-origin', '*'],
    ['content-security-policy', 'script-src *'],
    ['service-worker-allowed', '/'],
    ['x-relay-app', 'f'.repeat(64)],
  ])
  expect(kept).toEqual([
    ['content-type', 'image/png'],
    ['content-length', '10'],
    ['x-content-type-options', 'nosniff'],
    ['content-security-policy', "default-src 'none'; sandbox"],
  ])
  const untyped = data_answer(200, [])
  expect(untyped?.[0]).toEqual(['content-type', 'application/octet-stream'])
  expect(data_answer(304, [['etag', '"x"']])?.some(([n]) => n === 'etag')).toBe(true)
})

// The handshake server's own answer, end to end: a Mac that answers with a page loses that one
// request, and keeps its handshake server, as an honest Mac's mistake should not cut off every
// device.
test('a Mac\'s page in place of data ends that request alone', () => {
  const handshake = handshake_with_mac()
  const opened = handshake.visit(visit('/api/status?session=0123456789abcdef'), 1000)
  if (!('id' in opened)) throw new Error('data was not asked of the Mac')
  const headers: Header[] = [['content-type', 'text/html']]
  const answer = frame_encode({ type: frame.response, id: opened.id, status: 200, headers })
  const acted = handshake.from_mac(answer, 0)
  expect(acted.filter((a) => a.kind !== 'mac')).toEqual([{ kind: 'fail', id: opened.id }])
  expect(frames_to_mac(acted).map((bytes) => frame_decode(bytes))).toEqual([
    { type: frame.abort, id: opened.id },
  ])
  expect(handshake.mac_here).toBe(true)
  expect(handshake.streams_open).toBe(0)
})

// A link to the board's data, followed or framed, would show a page under tldraw-sync.com that
// is no page of the app's: the handshake server shows none.
test('the board\'s data is never opened as a page at its handshake server', () => {
  const handshake = handshake_with_mac()
  const data = visit('/api/status?session=0123456789abcdef', [], { navigates: true })
  expect(handshake.visit(data, 1)).toEqual({ refused: { status: 404, words: 'Nothing here.' } })
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const wrote = handshake.visit(visit('/s/0123456789abcdef/draw', [], { method, origin: own }), 1)
    expect('refused' in wrote && wrote.refused.status).toBe(405)
  }
})

// A Mac from before the handshake server served the app names no build: its handshake server shows
// no page or file of its, and asks for an update; and each new connection says its build anew.
test('a Mac that has not said its build is shown no page, file, nor a build of before', () => {
  const quiet = handshake_with_mac(0, false)
  expect(quiet.visit(visit('/draw'), 1)).toEqual({ refused: mac_outdated })
  expect(quiet.visit(visit('/assets/x.js'), 1)).toEqual({ refused: mac_outdated })
  expect('id' in quiet.visit(visit('/api/status?session=0123456789abcdef'), 1)).toBe(true)

  const handshake = handshake_with_mac()
  expect(handshake.app_running).toEqual({ id: app, generation })
  handshake.mac_closed()
  handshake.mac_open()
  expect(handshake.app_running).toBeNull()
  expect(handshake.visit(visit('/draw'), 1)).toEqual({ refused: mac_outdated })
})

// A build is named by its digest, and a generation as the board writes one: a Mac that says
// anything else breaks the rules of its frames and is cut off.
test('a Mac that names its build wrongly is cut off', () => {
  const said = (value: object) => {
    const handshake = handshake_with_mac(0, false)
    const payload = new TextEncoder().encode(JSON.stringify(value))
    const bytes = new Uint8Array(5 + payload.length)
    bytes[0] = frame.app
    bytes.set(payload, 5)
    return handshake.from_mac(bytes, 0).some((a) => a.kind === 'drop_mac')
  }
  expect(said({ a: app, g: generation })).toBe(false)
  expect(said({ a: app, g: null })).toBe(false)
  expect(said({ a: '../x', g: null })).toBe(true)
  expect(said({ a: app.toUpperCase(), g: null })).toBe(true)
  expect(said({ a: app, g: '"><script>' })).toBe(true)
  expect(said({ a: app })).toBe(true)
})

// Found in review: a Mac said a code, then a list without it, then the code again, fresh each
// time, and one link stayed a way in to its handshake server for as long as it liked.
test('a code said again after it was taken away keeps the life it was first given', () => {
  const start = 10 * minute_ms
  const pairing = { key_digest: null, code_digest: code }
  const handshake = handshake_with_mac()
  let now = start
  for (let hour = 0; hour < 6; hour++, now += 60 * minute_ms) {
    handshake.from_mac(frame_encode({ type: frame.keys, id: 0, devices: [key], codes: [] }), now)
    const again: [string, number][] = [[code, now + 10 * minute_ms]]
    handshake.from_mac(frame_encode({ type: frame.keys, id: 0, devices: [key], codes: again }), now)
  }
  const late = handshake.visit(visit('/draw?device=x', [], pairing), now - 60 * minute_ms + 1)
  expect('refused' in late).toBe(true)
  // A code the handshake server has not heard of before still pairs, for its ten minutes.
  const fresh = 'd'.repeat(64)
  const codes: [string, number][] = [[fresh, now + 10 * minute_ms]]
  handshake.from_mac(frame_encode({ type: frame.keys, id: 0, devices: [key], codes }), now)
  const shown = { key_digest: null, code_digest: fresh }
  expect('id' in handshake.visit(visit('/draw?device=x', [], shown), now + minute_ms)).toBe(true)
})

// Found in review: a Mac's device cookie went on with whatever else the Mac wrote on it, such as
// SameSite=None, which sends it with what any site fetches. The handshake server writes the cookie
// itself.
test('a device cookie reaches the visitor as the handshake server writes it', () => {
  const token = 'a'.repeat(64)
  const said = (value: string) =>
    data_answer(200, [['set-cookie', value]])?.find(([name]) => name === 'set-cookie')?.[1]
  const plain = `${device_cookie}=${token}; Path=/; HttpOnly; SameSite=Lax; Secure`
  const year = `${device_cookie}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`
  expect(said(`${year}; Secure`)).toBe(`${plain}; Max-Age=31536000`)
  expect(said(`${device_cookie}=${token}; SameSite=None; Partitioned; Secure; x=y`)).toBe(plain)
  expect(said(`${device_cookie}=${token}; Max-Age=999999999999; Secure`)).toBe(plain)
  expect(said(`${device_cookie}=${token}; Max-Age=0; Secure`)).toBe(`${plain}; Max-Age=0`)
  expect(said(`${device_cookie}=${token}; Path=/; Domain=tldraw-sync.com; Secure`)).toBeUndefined()
})

// Found in review: a Mac could name build after build on one connection, and each was a load of
// the handshake server's own. A build does not change while a Mac runs: a second one cuts the Mac
// off.
test('a Mac names its build once a connection', () => {
  const handshake = handshake_with_mac()
  const again = frame_encode({ type: frame.app, id: 0, app, generation })
  expect(handshake.from_mac(again, 1)).toEqual([])
  const other = frame_encode({ type: frame.app, id: 0, app: 'f'.repeat(64), generation })
  expect(handshake.from_mac(other, 1).some((a) => a.kind === 'drop_mac')).toBe(true)
})

// A Mac that meets its devices itself (server/direct.ts) says so with its build, and from then
// on its handshake server hands it only the words a meeting takes: a paired device's own page, with
// its own key, is refused the board's data and its live connection there, whatever it asks.
test('for a Mac that meets its devices itself, the handshake server carries the meeting', () => {
  const handshake = new HandshakeCore(own)
  handshake.restore({ devices: [key], codes: [[code, 0]] }, [], false, null)
  handshake.mac_open()
  handshake.from_mac(frame_encode({ type: frame.app, id: 0, app, generation, direct: true }), 0)
  expect(handshake.app_running).toEqual({ id: app, generation, direct: true })
  const from_page = { origin: own }
  const post = { method: 'POST', body: true, ...from_page }

  const carried = [
    visit('/api/road'),
    visit('/api/direct', [], post),
    visit('/api/direct/more', [], post),
    visit('/api/devices/pair', [], post),
    visit('/api/devices/cookie', [], post),
    visit('/s/aaaaaaaaaa000001/draw', [], { navigates: true }),
  ]
  for (const shown of carried) {
    const result = handshake.visit(shown, 1000)
    expect('id' in result).toBe(true)
    if ('id' in result) handshake.visitor_gone(result.id)
  }

  const refused = [
    visit('/api/status?session=aaaaaaaaaa000001'),
    visit('/api/whiteboard/chat', [], post),
    visit('/api/picture?session=aaaaaaaaaa000001&hash=abc'),
    visit('/api/devices'),
    visit('/api/road', [], post),
    visit('/api/direct'),
    visit('/api/direct/more/x', [], post),
    visit('/sync?session=aaaaaaaaaa000001', [], { websocket: true, ...from_page }),
    visit('/api/direct', [], { websocket: true, ...from_page }),
    visit('/api/whiteboard/video', [], { method: 'PUT', body: true, ...from_page }),
  ]
  for (const shown of refused) {
    const result = handshake.visit(shown, 1000)
    expect('refused' in result && result.refused).toEqual(not_carried)
  }

  // The app's own files are the handshake server's to give, as ever.
  const file = handshake.visit(visit('/assets/app.js'), 1000)
  expect('file' in file && file.file).toBe('/assets/app.js')

  // What it said of itself is kept through the handshake server's sleep, and said once.
  const again = frame_encode({ type: frame.app, id: 0, app, generation, direct: true })
  expect(handshake.from_mac(again, 0)).toEqual([])
  const changed = handshake.from_mac(frame_encode({ type: frame.app, id: 0, app, generation }), 0)
  expect(changed.some((a) => a.kind === 'drop_mac')).toBe(true)
})

test('a Mac that does not say so is carried for as before', () => {
  const handshake = handshake_with_mac()
  expect(handshake.app_running).toEqual({ id: app, generation })

  for (const shown of [
    visit('/api/status?session=aaaaaaaaaa000001'),
    visit('/api/whiteboard/chat', [], { method: 'POST', body: true, origin: own }),
    visit('/sync?session=aaaaaaaaaa000001', [], { websocket: true, origin: own }),
  ]) {
    const result = handshake.visit(shown, 1000)
    expect('id' in result).toBe(true)
  }
})

test('a build says it meets its devices with a plain yes, or not at all', () => {
  const said = frame_encode({ type: frame.app, id: 0, app, generation, direct: true })
  expect(frame_decode(said)).toEqual({ type: frame.app, id: 0, app, generation, direct: true })
  const unsaid = frame_encode({ type: frame.app, id: 0, app, generation })
  expect(frame_decode(unsaid)).toEqual({ type: frame.app, id: 0, app, generation })

  for (const bad of ['"yes"', '1', 'null', '{}']) {
    const head = new TextEncoder().encode(`{"a":"${app}","g":"${generation}","l":${bad}}`)
    const bytes = new Uint8Array(5 + head.length)
    bytes[0] = frame.app
    bytes.set(head, 5)
    expect(frame_decode(bytes)).toEqual({ refused: 'a build' })
  }

  const mac = new RelayClientCore()
  const sent = (direct: boolean) =>
    mac
      .app(app, generation, direct)
      .flatMap((a) => (a.kind === 'handshake' ? [frame_decode(a.bytes)] : []))
  expect(sent(true)).toEqual([{ type: frame.app, id: 0, app, generation, direct: true }])
  expect(sent(false)).toEqual([{ type: frame.app, id: 0, app, generation }])
})
