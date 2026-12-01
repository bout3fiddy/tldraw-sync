// The page's one list of contacts, driven by seeded streams of pointer events as an iPad
// delivers them at its worst: lifts that never arrive, cancels, a Pencil and fingers at once,
// pointer ids reused, the page hidden mid-stroke.
//
// Replay one stream with `SEED=<seed> SEEDS=1 bun test contacts`.

import { expect, test } from 'bun:test'
import { Prng } from '../simulation/prng'
import {
  contacts_live_max,
  contacts_none,
  contacts_step,
  tap_duration_ms_max,
  tap_slop_px,
  type Contact,
  type ContactEvent,
  type ContactsState,
  type Ending,
} from './contacts'

const types = ['pen', 'touch', 'touch', 'mouse']

function event_random(prng: Prng, now_ms: number, state: ContactsState): ContactEvent {
  const roll = prng.below(100)
  const live = state.live[prng.below(Math.max(1, state.live.length))]

  // Ids are few, so they are reused, as a browser reuses them; some name nothing that is down.
  const id = live !== undefined && prng.chance(0.8) ? live.id : prng.below(6)
  const x = prng.below(40)
  const y = prng.below(40)

  if (roll < 34) {
    const type = types[prng.below(types.length)]!
    const primary = prng.chance(0.6)
    return { kind: 'down', id, type, primary, button: 0, x, y, at_ms: now_ms, target: null }
  }

  if (roll < 62) return { kind: 'move', id, x, y }

  if (roll < 88) return { kind: 'up', id, x, y, at_ms: now_ms, target: null }

  if (roll < 97) return { kind: 'cancel', id }

  return { kind: 'reset' }
}

type Seen = { taps: number; superseded: number; resets: number; drags: number }

function stream(seed: number, seen: Seen): void {
  const prng = new Prng(seed)
  let state = contacts_none
  let now_ms = 0
  const began = new Set<number>()
  const ended = new Set<number>()
  const others = new Map<number, boolean>()
  const dragged = new Set<number>()
  const at = (step: number) => `seed ${seed} step ${step}`

  for (let step = 0; step < 300; step++) {
    now_ms += prng.below(260)
    const event = event_random(prng, now_ms, state)
    const before = state
    const result = contacts_step(state, event)
    state = result.state

    for (const ending of result.ended) {
      const { contact } = ending

      // Ended exactly once, and only if it began and was still down.
      expect(began.has(contact.serial), at(step)).toBe(true)
      expect(ended.has(contact.serial), at(step)).toBe(false)
      expect(before.live.some((live) => live.serial === contact.serial), at(step)).toBe(true)
      ended.add(contact.serial)
      tap_check(ending, others, dragged, at(step))

      if (ending.tap) seen.taps += 1

      if (ending.reason === 'superseded') seen.superseded += 1

      if (ending.reason === 'reset') seen.resets += 1
    }

    if (result.began !== null) {
      expect(event.kind, at(step)).toBe('down')
      expect(began.has(result.began.serial), at(step)).toBe(false)
      began.add(result.began.serial)
      others.set(result.began.serial, before.live.length - result.ended.length > 0)

      for (const live of state.live) if (live !== result.began) others.set(live.serial, true)
    }

    if (event.kind === 'move') {
      for (const live of before.live) {
        const far = Math.hypot(event.x - live.x, event.y - live.y) > tap_slop_px

        if (live.id === event.id && far) dragged.add(live.serial)
      }
    }

    live_check(state, began, ended, at(step))

    if (event.kind === 'reset') expect(state.live, at(step)).toEqual([])
  }

  seen.drags += dragged.size
}

// A tap was alone from start to end, never left where it went down, and was brief.
function tap_check(
  ending: Ending,
  others: Map<number, boolean>,
  dragged: Set<number>,
  where: string,
): void {
  const { contact } = ending

  if (!ending.tap) return

  expect(ending.reason, where).toBe('up')
  expect(others.get(contact.serial), where).toBe(false)
  expect(dragged.has(contact.serial), where).toBe(false)
  const distance = Math.hypot(ending.x - contact.x, ending.y - contact.y)
  expect(distance, where).toBeLessThanOrEqual(tap_slop_px)
}

function live_check(
  state: ContactsState,
  began: Set<number>,
  ended: Set<number>,
  where: string,
): void {
  expect(state.live.length, where).toBeLessThanOrEqual(contacts_live_max)
  const ids = new Set<number>()
  const primaries = new Set<string>()

  for (const contact of state.live) {
    // One contact per pointer, and one first contact per kind of pointer.
    expect(ids.has(contact.id), where).toBe(false)
    ids.add(contact.id)

    if (contact.primary) {
      expect(primaries.has(contact.type), where).toBe(false)
      primaries.add(contact.type)
    }

    expect(began.has(contact.serial) && !ended.has(contact.serial), where).toBe(true)
  }

  // Everything that began is either still down or was reported ended.
  expect(state.live.length + ended.size, where).toBe(began.size)
}

test('seeded: every contact that begins ends once; a tap is a lone, still, brief press', () => {
  const seeds_count = Number(process.env.SEEDS ?? 300)
  const seed_first = Number(process.env.SEED ?? 1)
  const seen: Seen = { taps: 0, superseded: 0, resets: 0, drags: 0 }

  for (let seed = seed_first; seed < seed_first + seeds_count; seed++) stream(seed, seen)

  // The checks mean little if the streams never produced what they are about.
  if (process.env.SEED === undefined) {
    for (const name of Object.keys(seen) as Array<keyof Seen>) {
      expect(seen[name], name).toBeGreaterThan(seeds_count)
    }
  }
})

function down(id: number, type: string, at_ms: number, x = 10, y = 10): ContactEvent {
  return { kind: 'down', id, type, primary: true, button: 0, x, y, at_ms, target: null }
}

function run(events: ContactEvent[]): { state: ContactsState; ended: Ending[]; began: Contact[] } {
  let state = contacts_none
  const ended: Ending[] = []
  const began: Contact[] = []

  for (const event of events) {
    const step = contacts_step(state, event)
    state = step.state
    ended.push(...step.ended)

    if (step.began !== null) began.push(step.began)
  }

  return { state, ended, began }
}

test('a Pencil whose lift was lost is ended by its next press, not left down', () => {
  const up: ContactEvent = { kind: 'up', id: 7, x: 10, y: 10, at_ms: 120, target: null }
  const { state, ended } = run([down(7, 'pen', 0), down(7, 'pen', 100), up])
  expect(ended.map((ending) => ending.reason)).toEqual(['superseded', 'up'])
  expect(ended[1]?.tap).toBe(true)
  expect(state.live).toEqual([])
})

test('a resting Pencil makes a finger press no tap; a finger alone is one', () => {
  const lift = (id: number, at_ms: number): ContactEvent => {
    return { kind: 'up', id, x: 10, y: 10, at_ms, target: null }
  }
  const rested = run([down(1, 'pen', 0), down(2, 'touch', 10), lift(2, 60)])
  expect(rested.ended.map((ending) => ending.tap)).toEqual([false])
  const alone = run([down(2, 'touch', 10), lift(2, 60)])
  expect(alone.ended.map((ending) => ending.tap)).toEqual([true])
  const slow = run([down(2, 'touch', 10), lift(2, 11 + tap_duration_ms_max)])
  expect(slow.ended.map((ending) => ending.tap)).toEqual([false])
})

test('a second finger ends the first one’s chance of being a tap, and a drag is no tap', () => {
  const lift = (id: number): ContactEvent => {
    return { kind: 'up', id, x: 10, y: 10, at_ms: 90, target: null }
  }
  const second: ContactEvent = { ...down(3, 'touch', 20), primary: false } as ContactEvent
  const pinched = run([down(2, 'touch', 10), second, lift(3), lift(2)])
  expect(pinched.ended.map((ending) => ending.tap)).toEqual([false, false])
  const away: ContactEvent = { kind: 'move', id: 2, x: 10 + tap_slop_px + 1, y: 10 }
  const back: ContactEvent = { kind: 'move', id: 2, x: 10, y: 10 }
  const dragged = run([down(2, 'touch', 10), away, back, lift(2)])
  expect(dragged.ended.map((ending) => ending.tap)).toEqual([false])
})
