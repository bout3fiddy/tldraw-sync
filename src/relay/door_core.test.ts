// The door's own judgement, case by case, for what review found: each case is a request a paired
// browser can be made to send by a page elsewhere, or a Mac's answer that would reach past its
// own address. None may cut the Mac off, take a stream for good, or touch another address.

import { expect, test } from 'bun:test'
import { RelayClientCore, type ClientAction } from '../server/relay_client_core'
import { frame, frame_encode } from '../shared/relay_frames'
import { answer_headers, type Header } from '../shared/relay_frames'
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
