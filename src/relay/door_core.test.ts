// The door's own judgement, case by case, for what review found: each case is a request a paired
// browser can be made to send by a page elsewhere, or a Mac's answer that would reach past its
// own address. None may cut the Mac off, take a stream for good, or touch another address.

import { expect, test } from 'bun:test'
import { RelayClientCore, type ClientAction } from '../server/relay_client_core'
import { frame, frame_encode } from '../shared/relay_frames'
import { answer_headers, device_cookie, headers_crossing } from '../shared/relay_frames'
import type { Header } from '../shared/relay_frames'
import { DoorCore, type DoorAction, type Visit } from './door_core'

const own = 'https://k7m2x9q4w8e3r5t6y2u4i8o3pa.tldraw-sync.com'
const key = 'a'.repeat(64)
const code = 'c'.repeat(64)
const minute_ms = 60_000

function door_with_mac(code_until_ms = 0): DoorCore {
  const door = new DoorCore(own)
  door.restore({ devices: [key], codes: [[code, code_until_ms]] }, [], false)
  door.mac_open()
  return door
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
    key_digest: key,
    code_digest: null,
    ...shown,
  }
}

const frames_to_mac = (actions: DoorAction[]) =>
  actions.flatMap((a) => (a.kind === 'mac' ? [a.bytes] : []))

// Found in review: an image tag on a page elsewhere sent the paired browser to a path the Mac
// refuses, and the Mac left its door over it, dropping every live connection; a head too large
// to send took a stream and never gave it back, until the door said Busy to everyone.
test('a request the Mac could not take is refused at the door, which keeps its Mac', () => {
  const door = door_with_mac()
  const mac = new RelayClientCore()
  const long_header: Header = ['x-long', 'x'.repeat(8000)]

  for (const shown of [
    visit('/?a=\\'),
    visit(`/?${'a'.repeat(9000)}`),
    visit('/', [long_header, long_header, ['x-more', 'y'.repeat(4000)]]),
  ]) {
    const result = door.visit(shown, 1000)
    expect('refused' in result && result.refused.status).toBe(400)
    expect(door.streams_open).toBe(0)
    expect(door.mac_here).toBe(true)
  }

  // Whatever the door lets in, the Mac takes without leaving.
  const fine = door.visit(visit('/s/0123456789abcdef/draw?x=1'), 1000)
  if ('refused' in fine) throw new Error('a plain request was refused')
  for (const bytes of frames_to_mac(fine.actions)) {
    expect(mac.from_door(bytes).some((a) => a.kind === 'leave')).toBe(false)
  }
})

// A Mac decides its own codes, so another person's Mac could hand out a link that pairs for a
// year, a page on tldraw-sync.com for anyone. The door honours a code for minutes only.
test('a code lives at the door no longer than a code lives on a Mac', () => {
  const now = 10 * minute_ms
  const pairing = { key_digest: null, code_digest: code }
  const soon = door_with_mac(now + 9 * minute_ms)
  expect('id' in soon.visit(visit('/draw?device=x', [], pairing), now)).toBe(true)

  const forever = door_with_mac(now + 365 * 24 * 60 * minute_ms)
  const refused = forever.visit(visit('/draw?device=x', [], pairing), now)
  expect('refused' in refused && refused.refused.status).toBe(404)
})

// Clear-Site-Data from any one address under tldraw-sync.com clears the cookies of all of them:
// every person's devices would have to pair again.
test('a Mac may not clear what browsers keep for tldraw-sync.com', () => {
  const kept = answer_headers([
    ['content-type', 'text/html'],
    ['clear-site-data', '"cookies"'],
    ['set-cookie', 'other=1; Domain=tldraw-sync.com'],
  ])
  expect(kept).toEqual([['content-type', 'text/html']])
})

// Found in review: a board whose opening is larger than the door carries made the Mac's side
// assert, outside any guard, and the board process ended each time the board was opened.
test('a message too large for the door ends its connection, never the board', () => {
  const mac = new RelayClientCore()
  const open = frame_encode({ type: frame.ws_open, id: 7, path: '/sync', headers: [] })
  const opened = mac.from_door(open)
  expect(opened.map((a) => a.kind)).toEqual(['ws_open'])
  expect(mac.ws_opened(7, null).map((a) => a.kind)).toEqual(['door'])
  let ended: ClientAction[] = []
  expect(() => (ended = mac.ws_message(7, 'x'.repeat(17 * 1024 * 1024)))).not.toThrow()
  expect(ended.map((a) => a.kind)).toEqual(['door', 'ws_close'])
  expect(mac.streams_open).toBe(0)
})

// Found in review: a Mac said the same code anew every few minutes, each time good for ten more,
// and one link stayed a way in for days. A code heard once keeps the life it was first given.
test('a code the door has heard of never lives longer for being said again', () => {
  const now = 10 * minute_ms
  const pairing = { key_digest: null, code_digest: code }
  const door = door_with_mac(now + 9 * minute_ms)
  const codes: [string, number][] = [[code, now + 30 * minute_ms]]
  const again = frame_encode({ type: frame.keys, id: 0, devices: [key], codes })
  door.from_mac(again)
  expect('id' in door.visit(visit('/draw?device=x', [], pairing), now + 8 * minute_ms)).toBe(true)
  const late = door.visit(visit('/draw?device=x', [], pairing), now + 10 * minute_ms)
  expect('refused' in late).toBe(true)
})

// Found in review: one Mac could keep 64 live messages of 16 MB each half sent, a gigabyte held
// where other people's doors may share the memory. What a door holds unfinished is bounded.
test('a door holds a bounded amount of unfinished live messages, whatever its Mac sends', () => {
  const door = door_with_mac()
  const piece = new Uint8Array(60_000)
  let dropped = false
  for (let n = 0; n < 4 && !dropped; n++) {
    const opened = door.visit(visit('/sync', [], { websocket: true, origin: own }), 1000)
    if ('refused' in opened) throw new Error('a live connection was refused')
    door.from_mac(frame_encode({ type: frame.ws_accept, id: opened.id, protocol: null }))
    for (let sent = 0; sent < 15 * 1024 * 1024 && !dropped; sent += piece.length) {
      const data = { type: frame.ws_data, id: opened.id, binary: true, more: true, bytes: piece }
      dropped = door.from_mac(frame_encode(data)).some((a) => a.kind === 'drop_mac')
    }
  }
  expect(dropped).toBe(true)
})

// Found in review: after thirty misses a real door said "Too many tries" where a label no Mac
// owns said "Nothing here", which told a stranger the door was real. Both say the same.
test('a door no visitor may enter looks like no door at all, however often it is tried', () => {
  const door = door_with_mac()
  const stranger = { key_digest: 'f'.repeat(64) }
  for (let n = 0; n < 100; n++) {
    const tried = door.visit(visit('/', [], stranger), 1000 + n)
    expect('refused' in tried && tried.refused.status).toBe(404)
  }
})

// Found in review: a cookie came through after the cap on headers, and the door failed on it.
test('a request with too many headers still crosses whole, its cookie included or not', () => {
  const many = Array.from({ length: 64 }, (_, n) => [`x-${n}`, 'v'] as const)
  const crossing = headers_crossing([...many, ['cookie', `${device_cookie}=${'a'.repeat(64)}`]])
  expect(crossing.length).toBeLessThanOrEqual(64)
})

// Found in review: a Mac's cookie with a Domain of its own reached the visitor, held back only by
// the browser's own rule for __Host- names.
test('a Mac sets only its own device cookie, for its own address alone', () => {
  const token = 'a'.repeat(64)
  const kept = answer_headers([
    ['set-cookie', `${device_cookie}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax`],
    ['set-cookie', `${device_cookie}=${token}; Path=/; Secure; Domain=tldraw-sync.com`],
    ['set-cookie', `${device_cookie}=${token}; Path=/; Secure; domain=.tldraw-sync.com`],
    ['set-cookie', `${device_cookie}=x; Path=/; Secure`],
  ])
  const set = `${device_cookie}=${token}; Path=/; Secure; HttpOnly; SameSite=Lax`
  expect(kept).toEqual([['set-cookie', set]])
})
