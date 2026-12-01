// The shared history's transitions on their own, with no editor and no store: a seeded walk of
// taps, strokes, the board's answers arriving early, late or never, markers delivered or
// missed, and timers that fire when they should and when they are stale. After every event the
// walk checks what the phases promise: one request in flight exactly while asking or
// abandoned, the marker timer running exactly while confirming, waiting taps bounded, and the
// step being taken back still on top while the board decides.
//
// Replay one walk with `SEED=<seed> SEEDS=1 bun test native_history_flow`.

import { expect, test } from 'bun:test'
import { assert } from '../shared/assert'
import { native_trail_max, native_trail_write, type NativeMarker } from '../shared/native_scene'
import { Prng } from '../simulation/prng'
import {
  flow_answered,
  flow_ask,
  flow_available,
  flow_create,
  flow_dequeue,
  flow_edited,
  flow_expire,
  flow_marker,
  flow_next,
  flow_reverting,
  flow_tap,
  flow_timed_out,
  queued_taps_max,
  type Direction,
  type Flow,
  type Local,
  type Result,
  type RevertAnswer,
} from './native_history_flow'
import { native_steps_max } from './native_timeline'

type Request = { sequence: number; seen: number }

// A board that numbers revisions, and a page's own history as two counts. Every entry of the
// page's history is a change to the scene, so depth is the count while it is above the floor.
class World {
  flow: Flow = flow_create(0)
  undos = 0
  redos = 0
  readonly revisions: NativeMarker[] = []
  delivered = 0
  request: Request | null = null
  answer: RevertAnswer | null = null
  timer = false
  drains = 0
  notices = 0
  readonly reverted = new Set<number>()
  readonly local: Local = {
    counts: () => ({ undos: this.undos, redos: this.redos }),
    depth: (direction, floor) => {
      const count = direction === 'undo' ? this.undos : this.redos
      return count > floor ? count : 0
    },
    open_ink: () => null,
  }

  apply(result: Result): void {
    this.flow = result.flow

    for (const effect of result.effects) {
      if (effect.kind === 'notice') this.notices += 1

      if (effect.kind === 'drain') this.drains += 1

      if (effect.kind === 'timer') {
        // Set exactly once and cleared exactly once: never doubled, never cleared when unset.
        expect(this.timer).toBe(!effect.on)
        this.timer = effect.on
      }

      if (effect.kind === 'request') {
        expect(this.request === null && this.answer === null).toBe(true)
        this.request = { sequence: effect.sequence, seen: effect.seen }
      }
    }
  }

  // The board reaches the request: it reverts only against the head the page observed.
  decide(prng: Prng): void {
    const request = this.request
    assert(request !== null, 'the board decides a request it has')
    this.request = null
    const head = this.revisions.length
    const held = request.sequence > head - native_trail_max && !this.reverted.has(request.sequence)

    if (request.seen !== head || prng.chance(0.15)) {
      this.answer = { kind: 'failed', message: 'failed' }
    } else if (!held || prng.chance(0.15)) {
      this.answer = { kind: 'refused', message: 'refused' }
    } else {
      this.reverted.add(request.sequence)
      this.revisions.push({ sequence: head + 1, reverts: request.sequence })
      this.answer = { kind: 'reverted', sequence: head + 1 }
    }
  }

  // Someone else's revision: an agent edit, or another page taking a live revision back.
  foreign(prng: Prng): void {
    const head = this.revisions.length
    const live = this.revisions
      .slice(-native_trail_max)
      .filter((revision) => !this.reverted.has(revision.sequence))
    const target = prng.chance(0.3) ? live[prng.below(Math.max(1, live.length))] : undefined

    if (target !== undefined) this.reverted.add(target.sequence)

    this.revisions.push({ sequence: head + 1, reverts: target?.sequence ?? null })
  }

  // The room delivers up to a revision: the next one, or a later one with its trail.
  deliver(prng: Prng): void {
    const head = this.revisions.length

    if (this.delivered === head) return

    const upto = prng.chance(0.7) ? this.delivered + 1 : prng.between(this.delivered + 1, head)
    const marker = this.revisions[upto - 1]
    assert(marker !== undefined, 'a delivered revision exists')
    const retained = this.revisions.slice(Math.max(0, upto - 1 - native_trail_max), upto - 1)
    const trail = prng.chance(0.9) ? native_trail_write(retained, marker) : null
    this.delivered = upto
    this.apply(flow_marker(this.flow, marker, () => trail, this.local))
  }

  // A tap as the holder runs it: expire, take the step, expire.
  tap(direction: Direction): void {
    const tap = flow_tap(this.flow, direction, this.local)
    this.apply(tap.result)

    if (tap.admitted) this.step(direction)
  }

  step(direction: Direction): void {
    this.apply(flow_expire(this.flow, direction, this.local))
    const next = flow_next(this.flow, direction, this.local)

    if (next === 'agent') this.apply(flow_ask(this.flow, direction, this.local))

    if (next === 'person') {
      this.undos += direction === 'undo' ? -1 : 1
      this.redos += direction === 'undo' ? 1 : -1
    }

    this.apply(flow_expire(this.flow, direction, this.local))
  }

  drain(): void {
    for (let i = 0; i <= queued_taps_max; i++) {
      const next = flow_dequeue(this.flow, this.local)

      if (next === null) return

      this.apply(next.result)

      if (next.step) this.step(next.direction)
    }

    assert(false, 'draining ends within the taps that can wait')
  }

  check(seed: number, step: number): void {
    const { phase, queued, timeline } = this.flow
    const at = [seed, step]
    const flying = phase.kind === 'asking' || phase.kind === 'abandoned'
    expect([...at, this.request !== null || this.answer !== null]).toEqual([...at, flying])
    expect([...at, this.timer]).toEqual([...at, phase.kind === 'confirming'])
    expect(queued.length).toBeLessThanOrEqual(queued_taps_max)
    expect(timeline.undos.length).toBeLessThanOrEqual(native_steps_max)
    expect(timeline.redos.length).toBeLessThanOrEqual(native_steps_max)
    expect(timeline.seen).toBe(this.delivered)

    for (const steps of [timeline.undos, timeline.redos]) {
      for (const held of steps) expect(held.sequence).toBeLessThanOrEqual(timeline.seen)
    }

    if (phase.kind === 'asking' && !phase.taken) {
      const steps = phase.flight.direction === 'undo' ? timeline.undos : timeline.redos
      expect([...at, steps.at(-1)?.sequence]).toEqual([...at, phase.flight.target])
    }

    // A button is live while the board decides, so the tap can wait rather than be lost.
    if (flow_reverting(this.flow) !== null) {
      expect(flow_available(this.flow, 'undo', this.local)).toBe(true)
    }
  }
}

const walk_steps = 400

function walk(seed: number): { asked: number; settled: number; ended: number } {
  const prng = new Prng(seed)
  const world = new World()
  const seen = { asked: 0, settled: 0, ended: 0 }

  for (let step = 0; step < walk_steps; step++) {
    const roll = prng.below(100)
    const before = world.flow.phase.kind

    if (roll < 22) world.tap('undo')
    else if (roll < 32) world.tap('redo')
    else if (roll < 44) {
      world.undos += 1
      world.redos = 0
      world.apply(flow_edited(world.flow, false, world.local))
    } else if (roll < 60) world.foreign(prng)
    else if (roll < 80) world.deliver(prng)
    else if (roll < 88 && world.request !== null) world.decide(prng)
    else if (roll < 95 && world.answer !== null) {
      const answer = world.answer
      world.answer = null
      world.apply(flow_answered(world.flow, answer, world.local))
    } else if (roll >= 95) {
      // A marker timer, due or stale. Only a due one may change anything.
      const due = world.timer
      const result = flow_timed_out(world.flow, world.local)

      if (!due) expect(result.effects).toEqual([])

      if (due && prng.chance(0.3)) world.apply(result)
    }

    if (world.drains > 0) {
      world.drains = 0
      world.drain()
    }

    const after = world.flow.phase.kind

    if (after === 'asking' && before !== 'asking') seen.asked += 1

    if (before === 'confirming' && after === 'idle') seen.settled += 1

    if (before === 'asking' && after === 'abandoned') seen.ended += 1

    world.check(seed, step)
  }

  return seen
}

test('seeded: a request is in exactly one phase, whatever arrives and in whatever order', () => {
  const seeds_count = Number(process.env.SEEDS ?? 400)
  const seed_first = Number(process.env.SEED ?? 1)
  const total = { asked: 0, settled: 0, ended: 0 }

  for (let seed = seed_first; seed < seed_first + seeds_count; seed++) {
    const seen = walk(seed)
    total.asked += seen.asked
    total.settled += seen.settled
    total.ended += seen.ended
  }

  // The checks mean little if the walks never reached the phases they are about.
  if (process.env.SEED === undefined) {
    expect(total.asked).toBeGreaterThan(seeds_count)
    expect(total.settled).toBeGreaterThan(seeds_count / 4)
    expect(total.ended).toBeGreaterThan(seeds_count / 4)
  }
})

test('a marker timer that fires after its request is over changes nothing', () => {
  const world = new World()
  world.revisions.push({ sequence: 1, reverts: null })
  world.deliver(new Prng(1))
  world.tap('undo')
  expect(world.flow.phase.kind).toBe('asking')
  world.request = null
  world.apply(flow_answered(world.flow, { kind: 'reverted', sequence: 2 }, world.local))
  expect(world.flow.phase.kind).toBe('confirming')
  expect(world.timer).toBe(true)
  world.apply(flow_marker(world.flow, { sequence: 2, reverts: 1 }, () => null, world.local))
  expect(world.flow.phase.kind).toBe('idle')
  expect(world.timer).toBe(false)
  expect(flow_timed_out(world.flow, world.local)).toEqual({ flow: world.flow, effects: [] })
})

test('an answer after someone else’s revision is ignored, and waiting taps then run', () => {
  const world = new World()
  world.revisions.push({ sequence: 1, reverts: null })
  world.deliver(new Prng(1))
  world.tap('undo')
  world.apply(flow_marker(world.flow, { sequence: 2, reverts: null }, () => null, world.local))
  expect(world.flow.phase.kind).toBe('abandoned')

  // A tap made now waits: the board is still to answer, and only one request is in flight.
  world.tap('undo')
  expect(world.flow.queued).toEqual(['undo'])
  world.request = null
  world.apply(flow_answered(world.flow, { kind: 'failed', message: 'late' }, world.local))
  expect(world.flow.phase.kind).toBe('idle')
  expect(world.drains).toBe(1)
  world.drain()
  expect(world.flow.phase.kind).toBe('asking')
})
