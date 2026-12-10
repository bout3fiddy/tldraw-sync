// A board keeps the person's asks past its last 64 requests, so Home counts weeks past them.

import { expect, test } from 'bun:test'
import { asks_kept_max, type AskKept } from '../shared/board_asks'
import { events_count_max } from '../shared/whiteboard'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { asks_kept_add, asks_kept_read } from './board_asks_kept'
import { BoardEvents } from './board_events'
import { envelope_encode, StorageError } from './storage'

const hash = 'f'.repeat(16)
const id = (n: number) => n.toString(16).padStart(36, '0')
const request = (n: number) => ({
  request_id: `00000000-${n.toString(16).padStart(4, '0')}-7000-8000-000000000000`,
  text: `Ask number ${n} please`,
})

function answered(events: BoardEvents, n: number): void {
  const now_ms = 1000 + n
  expect(events.queue('sketch_notify', hash, now_ms, id(n), request(n))).toMatchObject({
    id: id(n),
  })
  events.poll()
  events.ack(id(n), 'received')
  events.ack(id(n), 'updated', `Title: Answer ${n}\n\nDone.`, { revision: 0, now_ms })
}

test('an ask is kept when the board lets its request go, by its title, and read back', () => {
  const disk = new SimulatedDisk()
  const events = BoardEvents.open(disk)
  const count = events_count_max + 6

  for (let n = 0; n < events_count_max; n++) answered(events, n)

  expect(disk.read('asks.state')).toBeNull()

  for (let n = events_count_max; n < count; n++) answered(events, n)

  expect(events.chat().events.some((event) => event.id === id(0))).toBe(false)
  const kept = events.asks_kept()
  expect(kept.map((one) => one.id)).toEqual([5, 4, 3, 2, 1, 0].map(id))
  expect(kept[0]).toMatchObject({ title: 'Answer 5', closed: false, checked_at_ms: null })
  expect(BoardEvents.open(disk).asks_kept()).toEqual(kept)
  expect(asks_kept_read(disk)).toEqual(kept)
})

test('a tick reaches an ask the board has let go of, and lasts', () => {
  const disk = new SimulatedDisk()
  const events = BoardEvents.open(disk)

  for (let n = 0; n < events_count_max + 1; n++) answered(events, n)

  expect(events.check(id(0), true, 5000)).toMatchObject({ id: id(0), checked_at_ms: 5000 })
  expect(events.check(id(0), true, 6000)).toMatchObject({ checked_at_ms: 5000 })
  expect(events.check('f'.repeat(36), true, 6000)).toBe('missing')
  const reopened = BoardEvents.open(disk)
  expect(reopened.asks_kept().find((one) => one.id === id(0))?.checked_at_ms).toBe(5000)
  expect(reopened.check(id(0), false, 7000)).toMatchObject({ checked_at_ms: null })
})

test('a damaged asks file is left as it is, and the board goes on without it', () => {
  const disk = new SimulatedDisk()
  const payload = new TextEncoder().encode(JSON.stringify({ asks: [{ id: 'not an ask' }] }))
  const damaged = envelope_encode({ kind: 'asks', label: '-', payload })
  disk.write_atomic('asks.state', damaged)
  expect(() => asks_kept_read(disk)).toThrow(StorageError)
  const events = BoardEvents.open(disk)

  for (let n = 0; n <= events_count_max; n++) answered(events, n)

  expect(events.asks_kept()).toEqual([])
  expect(events.check(id(0), true, 5000)).toBe('missing')
  expect(disk.read('asks.state')).toEqual(damaged)

  disk.write_atomic('asks.state', new TextEncoder().encode('tldraw-sync 1 asks - 3 x\nabc'))
  expect(() => asks_kept_read(disk)).toThrow('Damaged asks file.')
})

test('a board keeps its newest asks, each once', () => {
  const disk = new SimulatedDisk()
  const events = BoardEvents.open(disk)
  answered(events, 5000)
  const [event] = events.chat().events
  const [newest] = asks_kept_add([], event!) as [AskKept]
  const full = Array.from({ length: asks_kept_max }, (_, n) => ({
    ...newest,
    id: `00000000-0000-7000-9000-${n.toString(16).padStart(12, '0')}`,
    at_ms: n,
  }))
  const next = asks_kept_add(full, event!)
  expect(next).toHaveLength(asks_kept_max)
  expect(next[0]!.id).toBe(id(5000))
  expect(next.some((one) => one.at_ms === 0)).toBe(false)
  expect(asks_kept_add(next, event!)).toEqual(next)
})
