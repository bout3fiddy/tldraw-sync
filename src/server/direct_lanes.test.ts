// A line of two channels, both ends' own stream machines on it: found by a review, a full line
// was dropped whole when an opening on one channel was heard before the end, on the other, that
// had made room for it.

import { expect, test } from 'bun:test'
import { Lanes, type Lane } from '../shared/line_lanes'
import { streams_max } from '../shared/relay_frames'
import { VisitorCore, type VisitorAction } from '../shared/relay_visitor'
import { RelayClientCore } from './relay_client_core'

function line() {
  const page = new VisitorCore()
  const page_lanes = new Lanes()
  const computer = new RelayClientCore(2 * streams_max)
  const computer_lanes = new Lanes()
  const wire = { board: [] as Uint8Array[], live: [] as Uint8Array[] }
  const send = (actions: VisitorAction[]) => {
    for (const a of actions) {
      if (a.kind === 'line') wire[page_lanes.sent(a.bytes, true)].push(a.bytes)
    }
  }
  // What one channel holds arrives, in its order: why the computer left the line, if it did.
  const arrive = (lane: Lane): string[] => {
    const left: string[] = []
    for (const bytes of wire[lane].splice(0)) {
      computer_lanes.heard(bytes, lane)
      for (const a of computer.from_handshake(bytes)) if (a.kind === 'leave') left.push(a.reason)
    }
    return left
  }
  return { page, computer, wire, send, arrive }
}

test('a full line: a connection closed, a request opened in its place, heard first', () => {
  const { page, computer, wire, send, arrive } = line()
  const live = page.live('/sync', [])!
  send(live.actions)
  for (let i = 1; i < streams_max; i++) send(page.request('GET', '/a', [], false)!.actions)
  expect(page.full).toBe(true)
  expect([...arrive('live'), ...arrive('board')]).toEqual([])
  expect(computer.streams_open).toBe(streams_max)

  send(page.gone(live.id))
  expect(page.full).toBe(false)
  send(page.request('GET', '/b', [], false)!.actions)
  expect(wire.live.length).toBe(1)
  expect(wire.board.length).toBeGreaterThanOrEqual(1)
  expect(arrive('board')).toEqual([])
  expect(computer.streams_open).toBe(streams_max + 1)
  expect(arrive('live')).toEqual([])
  expect(computer.streams_open).toBe(streams_max)
})

test('a full line: a request given up, a connection opened in its place, heard first', () => {
  const { page, computer, send, arrive } = line()
  const ids: number[] = []
  for (let i = 0; i < streams_max; i++) {
    const opened = page.request('POST', '/a', [], true)!
    ids.push(opened.id)
    send(opened.actions)
  }
  expect(arrive('board')).toEqual([])
  expect(computer.streams_open).toBe(streams_max)

  send(page.gone(ids[0]!))
  send(page.live('/sync', [])!.actions)
  expect(arrive('live')).toEqual([])
  expect(arrive('board')).toEqual([])
  expect(computer.streams_open).toBe(streams_max)
})

test('however far out of step, the computer never hears more than twice what a page opens', () => {
  // Every stream the first channel carries ended and replaced by connections on the second,
  // and the second heard whole before the first says a word of it.
  const { page, computer, send, arrive } = line()
  const ids: number[] = []
  for (let i = 0; i < streams_max; i++) {
    const opened = page.request('POST', '/a', [], true)!
    ids.push(opened.id)
    send(opened.actions)
  }
  expect(arrive('board')).toEqual([])
  for (const id of ids) send(page.gone(id))
  for (let i = 0; i < streams_max; i++) send(page.live('/sync', [])!.actions)
  expect(page.full).toBe(true)
  expect(arrive('live')).toEqual([])
  expect(computer.streams_open).toBe(2 * streams_max)
  expect(arrive('board')).toEqual([])
  expect(computer.streams_open).toBe(streams_max)
})

test('a page that opens more than its own bound is still cut off', () => {
  const computer = new RelayClientCore(2 * streams_max)
  const page = new VisitorCore()
  let left: string[] = []
  for (let round = 0; round < 3 && left.length === 0; round++) {
    // A page that does not keep to its bound: each round a new one's worth, none ended.
    const hostile = round === 0 ? page : new VisitorCore()
    for (let i = 0; i < streams_max && left.length === 0; i++) {
      const opened = hostile.live(`/sync?${round}`, [])!
      for (const a of opened.actions) {
        if (a.kind !== 'line') continue
        // Each round's ids made its own, as a page that counts on would.
        const bytes = a.bytes.slice()
        new DataView(bytes.buffer).setUint32(1, round * 1000 + i + 1)
        left = computer.from_handshake(bytes).flatMap((b) => (b.kind === 'leave' ? [b.reason] : []))
      }
    }
  }
  expect(left).toEqual(['too many streams'])
  expect(computer.streams_open).toBe(0)
})
