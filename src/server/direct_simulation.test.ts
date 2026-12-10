// A page and its computer on one line of their own, run together in one simulated world: the
// page's side (shared/relay_visitor.ts), the computer's (relay_client_core.ts), and between them
// a channel that carries only small parts (shared/line_parts.ts), each part delivered at a time
// one seed chooses. Requests with bodies of every size, answers of every size, a board that
// answers before it has read the body, live connections talking both ways, a page that gives a
// stream up at any moment, a board that fails one, and a line that drops with everything still
// in the air and comes back. After each step: neither side broke the rules of its frames, each
// side holds no more than its window allows, and what arrives is exactly what was sent. At the
// end of each seed every stream has ended one way or another, and nothing is left held.
// Replay a failure with `SEED=<seed> bun test direct_simulation`.

import { expect, test } from 'bun:test'
import { Prng } from '../simulation/prng'
import { PartsJoiner, part_bytes_max, parts_cut } from '../shared/line_parts'
import { piece_bytes_max, streams_max, window_pieces } from '../shared/relay_frames'
import { VisitorCore, type VisitorAction } from '../shared/relay_visitor'
import { RelayClientCore, type ClientAction } from './relay_client_core'

const seed_fixed = process.env.SEED === undefined ? null : Number(process.env.SEED)
const seeds_count = Number(process.env.SEEDS ?? 200)
const seeds =
  seed_fixed === null ? Array.from({ length: seeds_count }, (_, i) => i + 1) : [seed_fixed]
const steps = Number(process.env.STEPS ?? 3000)

// What the page asked, and what it has heard of it so far.
type Asked = {
  n: number
  id: number
  live: boolean
  method: string
  body: Uint8Array
  sent: number
  pulls: number
  head: number | null
  got: Uint8Array[]
  got_bytes: number
  done: 'no' | 'ended' | 'failed' | 'given_up'
  open: boolean
  said: string[]
  heard: string[]
  told: string[] // what the board said unasked, as the page heard it
}

// What the board saw of one stream.
type Served = {
  asked: Asked
  body: Uint8Array[]
  body_done: boolean
  answer: Uint8Array | null
  at: number
  early: boolean
  tells: string[] // what the board said unasked, as it said it
  echo: string[]
}

// Bytes any piece of which shows where it came from: a stream's own, at its own place.
function bytes_of(n: number, length: number, salt: number): Uint8Array {
  const bytes = new Uint8Array(length)
  for (let i = 0; i < length; i++) bytes[i] = (i * 31 + n * 7 + salt) & 0xff
  return bytes
}

function joined(parts: Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0))
  let at = 0
  for (const p of parts) {
    whole.set(p, at)
    at += p.length
  }
  return whole
}

const answer_length = (a: Asked) => (a.n * 7919) % 5 === 0 ? 0 : (a.n * 104_729) % 300_000
const status_of = (a: Asked) => (a.n % 7 === 0 ? 404 : 200)

class World {
  readonly prng: Prng
  page = new VisitorCore()
  computer = new RelayClientCore()
  to_computer: Uint8Array[] = []
  to_page: Uint8Array[] = []
  join_computer = new PartsJoiner()
  join_page = new PartsJoiner()
  readonly asked = new Map<number, Asked>() // the page's streams on this line, by id
  readonly served = new Map<number, Served>() // the board's, by id
  readonly all: Asked[] = []
  tasks: (() => void)[] = []
  readonly stats = { ended: 0, failed: 0, live: 0, drops: 0, messages: 0, refused: 0 }

  constructor(seed: number) {
    this.prng = new Prng(seed)
  }

  // The page's side.

  page_do(actions: VisitorAction[]): void {
    for (const a of actions) this.page_one(a)
  }

  page_one(a: VisitorAction): void {
    if (a.kind === 'line') return void this.to_computer.push(...parts_cut(a.bytes))
    if (a.kind === 'leave') throw new Error(`the page left an honest computer: ${a.reason}`)

    const asked = this.asked.get(a.id)
    expect(asked).toBeDefined()
    const v = asked!
    expect(v.done).toBe('no')

    switch (a.kind) {
      case 'pull':
        v.pulls += 1
        this.tasks.push(() => this.page_send(v))
        return
      case 'head':
        expect(v.head).toBeNull()
        expect(v.live).toBe(false)
        v.head = a.status
        expect(a.headers).toContainEqual(['x-n', String(v.n)])
        return
      case 'piece':
        expect(v.head).not.toBeNull()
        v.got.push(a.bytes)
        v.got_bytes += a.bytes.length
        expect(v.got.length * piece_bytes_max).toBeGreaterThanOrEqual(v.got_bytes)
        this.tasks.push(() => this.page_do(this.page.took(a.id)))
        return
      case 'end':
        expect(v.head).toBe(status_of(v))
        expect(joined(v.got)).toEqual(bytes_of(v.n, answer_length(v), 1))
        this.finish(v, 'ended')
        return
      case 'fail':
        this.finish(v, 'failed')
        return
      case 'accept':
        expect(v.live).toBe(true)
        expect(v.open).toBe(false)
        expect(a.protocol).toBe(v.n % 2 === 0 ? 'tldraw' : null)
        v.open = true
        this.stats.live += 1
        return
      case 'live':
        expect(v.open).toBe(true)
        expect(typeof a.data).toBe('string')
        if ((a.data as string).startsWith('echo ')) v.heard.push((a.data as string).slice(5))
        else v.told.push(a.data as string)
        this.stats.messages += 1
        return
      case 'shut':
        v.open = false
        this.finish(v, 'failed')
        return
    }
  }

  finish(v: Asked, how: 'ended' | 'failed' | 'given_up'): void {
    expect(v.done).toBe('no')
    v.done = how
    this.asked.delete(v.id)
    if (how === 'ended') this.stats.ended += 1
    else this.stats.failed += 1
    // Whatever a live connection heard is what was said, in order, and no more.
    expect(v.heard).toEqual(v.said.slice(0, v.heard.length))
  }

  // The next piece of a request's body, of a length the seed chooses.
  page_send(v: Asked): void {
    if (v.done !== 'no' || v.pulls === 0) return
    v.pulls -= 1

    if (v.sent === v.body.length) return this.page_do(this.page.done(v.id))

    const length = Math.min(v.body.length - v.sent, this.prng.between(1, piece_bytes_max))
    const piece = v.body.subarray(v.sent, v.sent + length)
    v.sent += length
    this.page_do(this.page.piece(v.id, piece))
  }

  page_asks(): void {
    const n = this.all.length + 1
    const live = this.prng.chance(0.25)
    const sends = !live && this.prng.chance(0.5)
    const sizes = [0, 1, piece_bytes_max - 1, piece_bytes_max, piece_bytes_max + 1, 400_000]
    const edge = sizes[this.prng.below(sizes.length)]!
    const size = sends ? Math.min(edge, this.prng.below(500_000)) : 0
    const method = sends ? 'POST' : live ? 'GET' : this.prng.chance(0.1) ? 'HEAD' : 'GET'
    const headers: [string, string][] = [['x-n', String(n)]]
    if (live && n % 2 === 0) headers.push(['sec-websocket-protocol', 'tldraw'])
    const path = `/api/thing?n=${n}`
    const opened = live
      ? this.page.live(path, headers)
      : this.page.request(method, path, headers, sends)

    if (opened === null) {
      expect(this.page.streams_open).toBe(streams_max)
      this.stats.refused += 1
      return
    }

    const v: Asked = {
      n,
      id: opened.id,
      live,
      method,
      body: bytes_of(n, size, 0),
      sent: 0,
      pulls: 0,
      head: null,
      got: [],
      got_bytes: 0,
      done: 'no',
      open: false,
      said: [],
      heard: [],
      told: [],
    }
    expect(this.asked.has(v.id)).toBe(false)
    this.asked.set(v.id, v)
    this.all.push(v)
    this.page_do(opened.actions)
  }

  page_says(): void {
    const open = [...this.asked.values()].filter((v) => v.open)
    if (open.length === 0) return
    const v = open[this.prng.below(open.length)]!
    // Text of any length, some of it past one piece, some of it not ASCII.
    const head = `${v.said.length}:${'é'.repeat(this.prng.below(3))}`
    const text = head + 'x'.repeat(this.length_said(new TextEncoder().encode(head).length))
    v.said.push(text)
    this.page_do(this.page.say(v.id, text))
  }

  // The length of a message's tail: short, long, or such that the whole is exactly one piece,
  // or two, or a byte either side: the edges where cutting goes wrong.
  length_said(head_bytes: number): number {
    const step = piece_bytes_max - 1
    if (this.prng.chance(0.15)) {
      return step * this.prng.between(1, 2) - head_bytes + this.prng.between(-1, 1)
    }
    return this.prng.chance(0.1) ? this.prng.between(60_000, 200_000) : this.prng.below(300)
  }

  page_gives_up(): void {
    const mine = [...this.asked.values()]
    if (mine.length === 0) return
    const v = mine[this.prng.below(mine.length)]!
    const actions = this.page.gone(v.id, 1000, 'done')
    this.finish(v, 'given_up')
    this.page_do(actions)
  }

  // The computer's side.

  computer_do(actions: ClientAction[]): void {
    for (const a of actions) this.computer_one(a)
  }

  computer_one(a: ClientAction): void {
    switch (a.kind) {
      case 'handshake':
        return void this.to_page.push(...parts_cut(a.bytes))
      case 'leave':
        throw new Error(`the computer left an honest page: ${a.reason}`)
      case 'fetch':
      case 'ws_open':
        return this.board_sees(a)
      case 'fetch_piece': {
        const s = this.served.get(a.id)!
        expect(s.body_done).toBe(false)
        s.body.push(a.bytes)
        this.tasks.push(() => this.computer_do(this.computer.local_took(a.id)))
        return
      }
      case 'fetch_done': {
        const s = this.served.get(a.id)!
        s.body_done = true
        // The board read exactly what the page sent, whole.
        expect(joined(s.body)).toEqual(s.asked.body)
        if (!s.early) this.tasks.push(() => this.board_answers(a.id))
        return
      }
      case 'resume':
        this.tasks.push(() => this.board_sends(a.id))
        return
      case 'cancel':
      case 'ws_close':
        this.served.delete(a.id)
        return
      case 'ws_send': {
        const s = this.served.get(a.id)!
        expect(typeof a.data).toBe('string')
        // The board answers each message in the order it came, as a server on one socket does.
        s.echo.push(a.data as string)
        this.tasks.push(() => {
          const next = this.served.get(a.id) === s ? s.echo.shift() : undefined
          if (next !== undefined) this.computer_do(this.computer.ws_message(a.id, `echo ${next}`))
        })
        return
      }
    }
  }

  board_sees(a: Extract<ClientAction, { kind: 'fetch' | 'ws_open' }>): void {
    const n = Number(new URL(`http://x${a.path}`).searchParams.get('n'))
    const asked = this.all[n - 1]!
    expect(asked.id).toBe(a.id)
    expect(asked.live).toBe(a.kind === 'ws_open')
    expect(a.headers).toContainEqual(['x-n', String(n)])
    if (a.kind === 'fetch') expect(a.method).toBe(asked.method)
    if (a.kind === 'fetch') expect(a.body).toBe(asked.method === 'POST')
    expect(this.served.has(a.id)).toBe(false)

    const early = a.kind === 'fetch' && this.prng.chance(0.15)
    const s: Served = {
      asked,
      body: [],
      body_done: false,
      answer: null,
      at: 0,
      early,
      tells: [],
      echo: [],
    }
    this.served.set(a.id, s)

    if (a.kind === 'ws_open') {
      const protocol = n % 2 === 0 ? 'tldraw' : null
      this.tasks.push(() => {
        if (this.served.get(a.id) !== s) return
        if (this.prng.chance(0.1)) {
          this.served.delete(a.id)
          return this.computer_do(this.computer.ws_closed(a.id, 1006, ''))
        }
        this.computer_do(this.computer.ws_opened(a.id, protocol))
      })
      return
    }

    if (early) this.tasks.push(() => this.board_answers(a.id))
  }

  board_answers(id: number): void {
    const s = this.served.get(id)
    if (s === undefined || s.answer !== null) return

    if (this.prng.chance(0.05)) {
      this.served.delete(id)
      return this.computer_do(this.computer.local_failed(id))
    }

    s.answer = bytes_of(s.asked.n, answer_length(s.asked), 1)
    const headers: [string, string][] = [['x-n', String(s.asked.n)]]
    this.computer_do(this.computer.local_head(id, status_of(s.asked), headers))
    this.board_sends(id)
  }

  board_sends(id: number): void {
    const s = this.served.get(id)
    if (s === undefined || s.answer === null) return

    while (s.at < s.answer.length && this.computer.can_send(id)) {
      const length = Math.min(s.answer.length - s.at, this.prng.between(1, piece_bytes_max))
      this.computer_do(this.computer.local_piece(id, s.answer.subarray(s.at, s.at + length)))
      s.at += length
    }

    if (s.at === s.answer.length) {
      this.served.delete(id)
      this.computer_do(this.computer.local_end(id))
    }
  }

  // The board says something unasked on a live connection, or closes one.
  board_speaks(): void {
    const open = [...this.served.entries()].filter(([, s]) => s.asked.live && s.asked.open)
    if (open.length === 0) return
    const [id, s] = open[this.prng.below(open.length)]!

    if (this.prng.chance(0.2)) {
      this.served.delete(id)
      return this.computer_do(this.computer.ws_closed(id, 1000, 'bye'))
    }

    const head = `told ${s.tells.length} `
    const text = head + 'y'.repeat(this.length_said(head.length))
    s.tells.push(text)
    this.computer_do(this.computer.ws_message(id, text))
  }

  // The line.

  deliver_to_computer(): void {
    const part = this.to_computer.shift()
    if (part === undefined) return
    expect(part.length).toBeLessThanOrEqual(part_bytes_max)
    const whole = this.join_computer.take(part)
    expect(whole === null || whole instanceof Uint8Array).toBe(true)
    if (whole instanceof Uint8Array) this.computer_do(this.computer.from_handshake(whole))
  }

  deliver_to_page(): void {
    const part = this.to_page.shift()
    if (part === undefined) return
    expect(part.length).toBeLessThanOrEqual(part_bytes_max)
    const whole = this.join_page.take(part)
    expect(whole === null || whole instanceof Uint8Array).toBe(true)
    if (whole instanceof Uint8Array) this.page_do(this.page.from_line(whole))
  }

  // The line drops with whatever is in the air, and another is made: each side starts anew.
  drop(): void {
    this.stats.drops += 1
    this.to_computer = []
    this.to_page = []
    this.tasks = []
    this.page_do(this.page.line_closed())
    this.computer_do(this.computer.handshake_closed())
    expect(this.page.streams_open).toBe(0)
    expect(this.computer.streams_open).toBe(0)
    expect(this.asked.size).toBe(0)
    expect(this.served.size).toBe(0)
    this.page = new VisitorCore()
    this.computer = new RelayClientCore()
    this.join_computer = new PartsJoiner()
    this.join_page = new PartsJoiner()
  }

  step(): void {
    const roll = this.prng.below(100)

    if (roll < 30) return this.deliver_to_computer()
    if (roll < 60) return this.deliver_to_page()
    if (roll < 80) return void this.tasks.splice(this.prng.below(this.tasks.length || 1), 1)[0]?.()
    if (roll < 88) return this.page_asks()
    if (roll < 93) return this.page_says()
    if (roll < 96) return this.board_speaks()
    if (roll < 99) return this.page_gives_up()
    if (this.prng.chance(0.1)) this.drop()
  }

  // Neither side holds more than its windows allow: a slow reader slows the sender, however
  // large the body.
  bounded(): void {
    expect(this.page.streams_open).toBeLessThanOrEqual(streams_max)
    expect(this.computer.streams_open).toBeLessThanOrEqual(streams_max)
    const bodies = this.asked.size * window_pieces * piece_bytes_max
    const in_air = (parts: Uint8Array[]) => parts.reduce((sum, p) => sum + p.length, 0)
    // Bodies in the air are within their windows; live messages are bounded by what was said.
    const live = [...this.asked.values()].reduce(
      (sum, v) => sum + v.said.reduce((s, t) => s + 2 * t.length + 16, 0) + 100_100 * 64,
      0,
    )
    expect(in_air(this.to_computer)).toBeLessThanOrEqual(bodies + live + 64 * 20_000)
  }

  // With the line left alone, everything in the air lands and every stream ends.
  settle(): void {
    for (let i = 0; i < 200_000; i++) {
      if (this.to_computer.length > 0) this.deliver_to_computer()
      else if (this.to_page.length > 0) this.deliver_to_page()
      else if (this.tasks.length > 0) this.tasks.shift()!()
      else break
    }
    expect(this.to_computer.length + this.to_page.length + this.tasks.length).toBe(0)
  }
}

test('a page and its computer, on a line of their own, through every seed', () => {
  const totals = { ended: 0, failed: 0, live: 0, drops: 0, messages: 0, refused: 0 }

  for (const seed of seeds) {
    const world = new World(seed)

    try {
      for (let i = 0; i < steps; i++) {
        world.step()
        if (i % 50 === 0) world.bounded()
      }

      world.settle()

      // Each request left has been answered whole; only live connections stay, open.
      for (const v of world.asked.values()) {
        expect(v.live).toBe(true)
        expect(v.open).toBe(true)
        expect(v.heard).toEqual(v.said)
        expect(v.told).toEqual(world.served.get(v.id)!.tells)
      }
      expect(world.page.streams_open).toBe(world.asked.size)
      expect(world.computer.streams_open).toBe(world.asked.size)

      world.drop()
      for (const v of world.all) expect(v.done).not.toBe('no')
    } catch (error) {
      throw new Error(`SEED=${seed} STEPS=${steps}: ${(error as Error).message}`, { cause: error })
    }

    for (const key of Object.keys(totals) as (keyof typeof totals)[]) {
      totals[key] += world.stats[key]
    }
  }

  // The seeds reach every corner: answers whole, failures, live talk, and dropped lines.
  if (seed_fixed === null) {
    expect(totals.ended).toBeGreaterThan(seeds.length * 20)
    expect(totals.failed).toBeGreaterThan(seeds.length)
    expect(totals.live).toBeGreaterThan(seeds.length * 5)
    expect(totals.messages).toBeGreaterThan(seeds.length * 5)
    expect(totals.drops).toBeGreaterThan(seeds.length / 20)
  }
}, 120_000)

test('a frame cut into parts comes back the same, and a bad part is refused', () => {
  const prng = new Prng(7)
  const joiner = new PartsJoiner()

  for (const length of [1, 2, part_bytes_max - 1, part_bytes_max, part_bytes_max + 1, 65_541]) {
    const whole = bytes_of(prng.below(1000), length, 3)
    const parts = parts_cut(whole)
    const taken = parts.map((part) => joiner.take(part))
    expect(taken.slice(0, -1).every((t) => t === null)).toBe(true)
    expect(taken.at(-1)).toEqual(whole)
  }

  expect(joiner.take(new Uint8Array([0]))).toEqual({ refused: 'a part size' })
  expect(joiner.take(new Uint8Array([2, 1]))).toEqual({ refused: 'a part head' })
  expect(joiner.take(new Uint8Array(part_bytes_max + 1))).toEqual({ refused: 'a part size' })

  // More parts than any frame has: refused before it is held.
  const endless = new PartsJoiner()
  const part = new Uint8Array(part_bytes_max).fill(1)
  const answers = Array.from({ length: 8 }, () => endless.take(part))
  expect(answers.filter((a) => a === null).length).toBe(4)
  expect(answers.at(-1)).toEqual({ refused: 'a frame too long' })
})
