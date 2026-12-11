// A stream keeps to one channel, whatever the two ends say and however the channels fall out
// of step with each other: so what a stream carries arrives in the order it was sent.

import { expect, test } from 'bun:test'
import { Lanes, type Lane } from './line_lanes'
import { frame, frame_encode, type Frame } from './relay_frames'

const open = (id: number) => frame_encode({ type: frame.ws_open, id, path: '/sync', headers: [] })
const data = (id: number, n = 0) =>
  frame_encode({ type: frame.ws_data, id, binary: true, more: false, bytes: new Uint8Array([n]) })
const close = (id: number) => frame_encode({ type: frame.ws_close, id, code: 1000, reason: '' })
const abort = (id: number) => frame_encode({ type: frame.abort, id })
const request = (id: number) =>
  frame_encode({ type: frame.request, id, method: 'GET', path: '/', headers: [] })

test('a live connection keeps the channel it was opened on; all else the first', () => {
  const page = new Lanes()
  expect(page.sent(request(1), true)).toBe('board')
  expect(page.sent(open(2), true)).toBe('live')
  expect(page.sent(data(2), true)).toBe('live')
  // Opened while the second channel was not there: on the first for good, though it comes.
  expect(page.sent(open(3), false)).toBe('board')
  expect(page.sent(data(3), true)).toBe('board')
  expect(page.live_streams).toBe(1)

  // Its last frame goes where the rest went; after it the stream is no longer kept.
  expect(page.sent(close(2), true)).toBe('live')
  expect(page.live_streams).toBe(0)
  expect(page.sent(open(4), true)).toBe('live')
  expect(page.sent(abort(4), true)).toBe('live')
  expect(page.live_streams).toBe(0)
})

test('the computer answers a connection on the channel its opening came by', () => {
  const computer = new Lanes()
  computer.heard(open(2), 'live')
  computer.heard(open(3), 'board')
  const accept = (id: number) => frame_encode({ type: frame.ws_accept, id, protocol: null })
  expect(computer.sent(accept(2), false)).toBe('live')
  expect(computer.sent(data(2), false)).toBe('live')
  expect(computer.sent(accept(3), false)).toBe('board')
  const answer = frame_encode({ type: frame.response, id: 1, status: 200, headers: [] })
  expect(computer.sent(answer, false)).toBe('board')
  // The page ended it: nothing kept, and a last word of it may go by either.
  computer.heard(close(2), 'live')
  expect(computer.live_streams).toBe(0)
})

test('what is no frame, and more streams than a line carries, are held to the bounds', () => {
  const lanes = new Lanes()
  expect(lanes.sent(new Uint8Array([frame.ws_open, 0]), true)).toBe('board')
  lanes.heard(new Uint8Array(0), 'live')
  for (let id = 1; id <= 1000; id++) lanes.heard(open(id), 'live')
  expect(lanes.live_streams).toBeLessThanOrEqual(128)
})

// Two ends and two channels, each channel in order and neither in step with the other. The
// page opens streams and both ends say things of them until one ends each: whatever the seed,
// every piece of a live connection is heard in the order it was sent.
function seeded(seed: number): () => number {
  let state = seed >>> 0 || 1
  return () => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    state >>>= 0
    return state / 0x1_0000_0000
  }
}

type Crossing = { bytes: Uint8Array; id: number; n: number; ends: boolean; opens: boolean }
// For each stream and each end: whether it may still speak, and what it has sent and heard.
type Side = { speaks: boolean; sent: number; heard: number }
type Stream = { live: boolean; lane: Lane; sides: [Side, Side] }

// The two ends (the page, the computer), what is on its way to each by each channel, and
// whether the page's second channel is there.
function world() {
  const ends = [new Lanes(), new Lanes()] as const
  const wire = () => ({ board: [] as Crossing[], live: [] as Crossing[] })
  const wires = [wire(), wire()] as const
  const streams = new Map<number, Stream>()
  const state = { second: true }

  const send = (from: 0 | 1, f: Frame, ending: boolean, opens = false) => {
    const stream = streams.get(f.id)!
    const side = stream.sides[from]
    const bytes = frame_encode(f)
    const lane = ends[from].sent(bytes, state.second)
    if (opens) stream.lane = lane
    // The whole of the law: a stream's frames, from either end, all go by one channel.
    if (stream.live) expect(lane).toBe(stream.lane)
    else expect(lane).toBe('board')
    wires[from === 0 ? 1 : 0][lane].push({ bytes, id: f.id, n: side.sent, ends: ending, opens })
    side.sent += 1
    if (ending) side.speaks = false
  }

  const arrive = (to: 0 | 1, pick: (n: number) => number) => {
    const lanes = (['board', 'live'] as const).filter((lane) => wires[to][lane].length > 0)
    if (lanes.length === 0) return
    const lane = lanes[pick(lanes.length)]!
    const crossing = wires[to][lane].shift()!
    ends[to].heard(crossing.bytes, lane)
    const side = streams.get(crossing.id)!.sides[to]
    // In the order its sender sent it: nothing of a stream overtakes what went before.
    expect(crossing.n).toBe(side.heard)
    side.heard += 1
    // An end that hears a stream ended says no more of it.
    if (crossing.ends) side.speaks = false
  }

  const crossing = () => wires.some((one) => one.board.length + one.live.length > 0)
  return { ends, streams, state, send, arrive, crossing }
}

type World = ReturnType<typeof world>

// One end says something of a stream it may still speak of: a piece, or its end.
function speak(w: World, random: () => number, pick: (n: number) => number): void {
  const from = pick(2) as 0 | 1
  const speaking = [...w.streams].filter(([, s]) => {
    // The computer speaks of a stream only once it has heard it opened.
    return s.sides[from].speaks && (from === 0 || s.sides[1].heard > 0)
  })
  if (speaking.length === 0) return
  const [id, stream] = speaking[pick(speaking.length)]!
  const ending = random() < 0.2
  const bytes = new Uint8Array([1])
  const aborts = ending && (!stream.live || random() < 0.5)
  if (aborts) return w.send(from, { type: frame.abort, id }, true)
  if (ending) return w.send(from, { type: frame.ws_close, id, code: 1000, reason: '' }, true)
  if (!stream.live) return w.send(from, { type: frame.body, id, bytes }, false)
  w.send(from, { type: frame.ws_data, id, binary: true, more: false, bytes }, false)
}

function run(seed: number, steps: number): void {
  const random = seeded(seed)
  const pick = (n: number) => Math.floor(random() * n)
  const w = world()
  let next = 1

  for (let step = 0; step < steps; step++) {
    const roll = random()
    if (roll < 0.03) w.state.second = !w.state.second
    else if (roll < 0.15 && w.streams.size < 200) {
      const id = next++
      const live = random() < 0.6
      const side = (): Side => ({ speaks: true, sent: 0, heard: 0 })
      w.streams.set(id, { live, lane: 'board', sides: [side(), side()] })
      if (live) w.send(0, { type: frame.ws_open, id, path: '/sync', headers: [] }, false, true)
      else w.send(0, { type: frame.request, id, method: 'POST', path: '/', headers: [] }, false)
    } else if (roll < 0.6) speak(w, random, pick)
    else w.arrive(pick(2) as 0 | 1, pick)
  }

  while (w.crossing()) {
    w.arrive(0, pick)
    w.arrive(1, pick)
  }
  for (const [, stream] of w.streams) {
    expect(stream.sides[0].heard).toBe(stream.sides[1].sent)
    expect(stream.sides[1].heard).toBe(stream.sides[0].sent)
  }
  // A stream both ends have finished is kept by neither.
  const open_live = [...w.streams.values()].filter((s) => {
    return s.live && s.lane === 'live' && s.sides[0].speaks && s.sides[1].speaks
  })
  expect(w.ends[0].live_streams).toBe(open_live.length)
  expect(w.ends[1].live_streams).toBe(open_live.length)
}

test('whatever the channels do, a stream is heard in the order it was sent', () => {
  const only = process.env.SEED === undefined ? null : Number(process.env.SEED)
  const seeds = only === null ? Array.from({ length: 300 }, (_, i) => i + 1) : [only]
  for (const seed of seeds) {
    try {
      run(seed, 600)
    } catch (error) {
      throw new Error(`SEED=${seed}: ${(error as Error).message}`)
    }
  }
})
