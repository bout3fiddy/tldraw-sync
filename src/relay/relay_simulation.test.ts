// The handshake server and the Mac's side of it, run together in one simulated world: visitors with
// and without keys, bodies of every size cut every way, live connections, a Mac that drops off and
// comes back, keys taken back, and every step in a random order chosen by one seed. After each
// step: nothing reached the Mac that the handshake server should have turned away, every answer
// reached the visitor that asked for it whole, and neither side broke the rules of its frames. The
// app's pages and files are the handshake server's own: a page goes by the Mac only for its word on
// the device, a file never does, and of the Mac's answers only data reaches anyone. Replay a
// failure with `SEED=<seed> bun test relay_simulation`.

import { expect, test } from 'bun:test'
import { Prng } from '../simulation/prng'
import { HandshakeCore, type HandshakeAction, type Visit } from './handshake_core'
import { RelayClientCore, type ClientAction } from '../server/relay_client_core'
import { piece_bytes_max } from '../shared/relay_frames'

const app = 'e'.repeat(64)

const own = 'https://k7m2x9q4w8e3r5t6y2u4i8o3pa.tldraw-sync.com'
const seed_fixed = process.env.SEED === undefined ? null : Number(process.env.SEED)
const seeds_count = Number(process.env.SEEDS ?? 100)
const seeds =
  seed_fixed === null ? Array.from({ length: seeds_count }, (_, i) => i + 1) : [seed_fixed]
const steps = Number(process.env.STEPS ?? 1500)

type Kind = 'key' | 'revoked' | 'stranger' | 'none' | 'code' | 'code_write' | 'elsewhere'
type Asked = 'data' | 'page' | 'file'

type Visitor = {
  n: number
  kind: Kind
  asked: Asked
  live: boolean
  navigates: boolean
  // A Mac that answers this request for data with a page of its own.
  paged: boolean
  may: boolean
  method: string
  path: string
  body: Uint8Array
  sent: number
  id: number | null
  head: number | null
  got: Uint8Array[]
  done: 'no' | 'ended' | 'failed' | 'refused' | 'page' | 'file'
  echoes: string[]
  said: string[]
  open: boolean
}

type Served = {
  visitor: Visitor
  live: boolean
  body: Uint8Array[]
  done: boolean
  answer: Uint8Array | null
  at: number
  open: boolean
  echo: string[]
}

const kinds: Kind[] = ['key', 'key', 'key', 'revoked', 'stranger', 'none', 'code', 'code_write']
kinds.push('elsewhere')
// Ten minutes, as the Mac gives a code: the handshake server refuses one said to live longer.
const code_until_ms = 10 * 60_000

// One seed's world: the handshake server, the Mac's side, the visitors, and the frames between
// them.
class World {
  readonly prng: Prng
  readonly handshake = new HandshakeCore(own)
  readonly client = new RelayClientCore()
  readonly keys: string[]
  readonly code: string
  live_keys: string[]
  handshake_keys: readonly string[] = [] // what the handshake server has heard from the Mac, so far
  readonly to_handshake: Uint8Array[] = []
  readonly to_mac: Uint8Array[] = []
  linked = false
  readonly visitors = new Map<number, Visitor>() // by stream id
  readonly all: Visitor[] = []
  readonly served = new Map<number, Served>() // what the Mac's board saw, by stream id
  readonly tasks: (() => void)[] = []
  readonly stats = { admitted: 0, refused: 0, ended: 0, live: 0, cuts: 0, pages: 0, files: 0 }

  constructor(seed: number) {
    this.prng = new Prng(seed)
    this.keys = [this.hex(), this.hex()]
    this.code = this.hex()
    this.live_keys = [...this.keys]
  }

  hex(): string {
    return Array.from({ length: 64 }, () => '0123456789abcdef'[this.prng.below(16)]).join('')
  }

  handshake_do(actions: HandshakeAction[]): void {
    for (const a of actions) this.handshake_one(a)
  }

  handshake_one(a: HandshakeAction): void {
    const v = 'id' in a ? this.visitors.get(a.id) : undefined
    switch (a.kind) {
      case 'mac':
        if (this.linked) this.to_mac.push(a.bytes)
        return
      case 'drop_mac':
        throw new Error(`the handshake server cut off an honest Mac: ${a.reason}`)
      case 'keys_keep':
        this.handshake_keys = a.keys.devices
        return
      case 'head':
        expect(v!.head).toBeNull()
        expect(v!.asked).toBe('data')
        expect(v!.paged).toBe(false)
        v!.head = a.status
        return
      case 'page':
        // The Mac's word on a page, and nothing it would have shown.
        expect(v!.asked).toBe('page')
        expect(v!.head).toBeNull()
        expect(v!.got.length).toBe(0)
        v!.head = a.status
        v!.done = 'page'
        this.stats.pages += 1
        return
      case 'app_keep':
        expect(a.app.id).toBe(app)
        return
      case 'piece':
        v!.got.push(a.bytes)
        this.tasks.push(() => this.handshake_do(this.handshake.visitor_took(a.id)))
        return
      case 'end':
        v!.done = 'ended'
        answer_check(v!)
        this.stats.ended += 1
        return
      case 'fail':
        expect(v!.got.length === 0 || !v!.paged).toBe(true)
        v!.done = 'failed'
        return
      case 'pull':
        this.tasks.push(() => this.visitor_send(v!))
        return
      case 'accept':
        v!.open = true
        this.stats.live += 1
        return
      case 'live':
        expect(typeof a.data).toBe('string')
        v!.echoes.push(a.data as string)
        return
      case 'shut':
        v!.open = false
        v!.done = 'failed'
        return
    }
  }

  client_do(actions: ClientAction[]): void {
    for (const a of actions) this.client_one(a)
  }

  client_one(a: ClientAction): void {
    switch (a.kind) {
      case 'handshake':
        if (this.linked) this.to_handshake.push(a.bytes)
        return
      case 'leave':
        throw new Error(`the Mac left an honest handshake server: ${a.reason}`)
      case 'fetch':
      case 'ws_open':
        return this.board_sees(a.id, a.path, a.kind === 'ws_open')
      case 'fetch_piece':
        this.served.get(a.id)!.body.push(a.bytes)
        this.tasks.push(() => this.client_do(this.client.local_took(a.id)))
        return
      case 'fetch_done':
        return this.board_answers(a.id)
      case 'resume':
        this.tasks.push(() => this.mac_send(a.id))
        return
      case 'cancel':
      case 'ws_close':
        this.served.delete(a.id)
        return
      case 'ws_send':
        // The board answers each message in the order it came, as a server on one socket does.
        this.served.get(a.id)!.echo.push(a.data as string)
        this.tasks.push(() => {
          const next = this.served.get(a.id)?.echo.shift()
          if (next !== undefined) this.client_do(this.client.ws_message(a.id, `echo ${next}`))
        })
        return
    }
  }

  // The Mac's board sees a request: it must be from a visitor the handshake server should let in.
  board_sees(id: number, path: string, live: boolean): void {
    const visitor = this.visitors.get(id)
    expect(visitor).toBeDefined()
    expect(visitor!.may).toBe(true)
    // No file of the app is asked of the Mac: the handshake server has its own.
    expect(visitor!.asked === 'file' && !visitor!.live).toBe(false)
    expect(path).toBe(visitor!.path)
    const served = { body: [], done: false, answer: null, at: 0, open: false, echo: [] }
    this.served.set(id, { visitor: visitor!, live, ...served })
    if (!live) return
    this.tasks.push(() => {
      const s = this.served.get(id)
      if (s === undefined || s.open) return
      s.open = true
      this.client_do(this.client.ws_opened(id, null))
    })
  }

  board_answers(id: number): void {
    const s = this.served.get(id)!
    s.done = true
    const body = joined(s.body)
    expect(hash(body)).toBe(hash(s.visitor.body))
    s.answer = answer_for(s.visitor.path, body)
    const page = s.visitor.asked === 'page' || s.visitor.paged
    const type = page ? 'text/html; charset=utf-8' : 'application/octet-stream'
    this.client_do(this.client.local_head(id, 200, [['content-type', type]]))
    this.tasks.push(() => this.mac_send(id))
  }

  mac_send(id: number): void {
    const s = this.served.get(id)
    if (s === undefined || s.answer === null) return
    while (this.client.can_send(id) && s.at < s.answer.length) {
      const size = Math.min(this.prng.between(1, piece_bytes_max), s.answer.length - s.at)
      this.client_do(this.client.local_piece(id, s.answer.subarray(s.at, s.at + size)))
      s.at += size
      if (this.prng.chance(0.5)) break
    }
    if (s.at >= s.answer.length) {
      this.client_do(this.client.local_end(id))
      this.served.delete(id)
    } else if (this.client.can_send(id)) {
      this.tasks.push(() => this.mac_send(id))
    }
  }

  visitor_send(v: Visitor): void {
    if (v.id === null || v.done !== 'no') return
    if (v.sent >= v.body.length) return this.handshake_do(this.handshake.visitor_done(v.id))
    const size = Math.min(this.prng.between(1, piece_bytes_max), v.body.length - v.sent)
    const piece = v.body.subarray(v.sent, v.sent + size)
    v.sent += size
    this.handshake_do(this.handshake.visitor_piece(v.id, piece))
    if (v.sent >= v.body.length) this.handshake_do(this.handshake.visitor_done(v.id))
  }

  visitor_make(n: number): Visitor {
    const prng = this.prng
    const kind = kinds[prng.below(kinds.length)]!
    const live = prng.chance(0.25)
    const said = live ? 'GET' : (['GET', 'POST', 'PUT'] as const)[prng.below(3)]!
    const method = kind === 'code_write' ? 'POST' : said
    const asked = (['data', 'data', 'page', 'file'] as const)[prng.below(4)]!
    const places = { data: `/api/board/${n}`, page: '/s/0123456789abcdef/draw', file: `/f/${n}.js` }
    const pairing = kind === 'code_write' ? '/api/devices/pair' : places[asked]
    const where = prng.chance(0.2) ? '/.relay/mac' : pairing
    const path = `${where}?device=${kind === 'code' ? 'c' : 'x'}`
    const body = said === 'GET' ? new Uint8Array(0) : bytes_random(prng, prng.between(0, 200_000))
    const navigates = prng.chance(asked === 'data' ? 0.1 : 0.6)
    const paged = asked === 'data' && prng.chance(0.05)
    const fresh = { sent: 0, id: null, head: null, got: [], echoes: [], said: [], open: false }
    const shown = { asked: kind === 'code_write' ? ('data' as const) : asked, navigates, paged }
    return { n, kind, live, method, path, body, done: 'no', may: false, ...shown, ...fresh }
  }

  // What the visitor shows the handshake server.
  visit_shown(v: Visitor): Visit {
    const kind = v.kind
    const writes = v.method !== 'GET' || v.live
    const key_digest =
      kind === 'key' || kind === 'elsewhere'
        ? this.keys[0]!
        : kind === 'revoked'
          ? this.keys[1]!
          : kind === 'stranger'
            ? this.hex()
            : null
    return {
      method: v.method,
      path: v.path,
      headers: [['accept', '*/*']],
      websocket: v.live,
      body: v.method !== 'GET',
      ip: `10.0.0.${this.prng.below(4)}`,
      origin: kind === 'elsewhere' ? 'https://other.tldraw-sync.com' : writes ? own : null,
      navigates: v.navigates,
      key_digest,
      code_digest: kind === 'code' || kind === 'code_write' ? this.code : null,
    }
  }

  // What the visitor shows, judged by what the handshake server has heard from the Mac so far.
  visitor_judged(v: Visitor): void {
    const kind = v.kind
    const heard = (key: string) => this.handshake_keys.includes(key)
    if (kind === 'key' && !heard(this.keys[0]!)) v.kind = 'none'
    if (kind === 'revoked' && heard(this.keys[1]!)) v.kind = 'key'
    if (kind === 'elsewhere' && !v.live && v.method === 'GET' && heard(this.keys[0]!)) {
      v.kind = 'key'
    }
    const coded = kind === 'code' || kind === 'code_write'
    if (coded && this.handshake_keys.length === 0) v.kind = 'none'
    if (v.path.startsWith('/.relay')) v.kind = 'none'
  }

  visit(n: number): void {
    const v = this.visitor_make(n)
    this.all.push(v)
    const shown = this.visit_shown(v)
    this.visitor_judged(v)
    v.may = may_enter(v, this.handshake.app_running !== null)
    const result = this.handshake.visit(shown, 1_000 + n)
    if ('refused' in result) {
      v.done = 'refused'
      this.stats.refused += 1
      // A visitor the handshake server should let in is turned away only when the Mac is not there.
      if (v.may) expect(!this.handshake.mac_here || this.handshake.streams_open >= 64).toBe(true)
      return
    }
    expect(v.may).toBe(true)
    if ('file' in result) {
      // The app's own file, from the handshake server's copy of the build the Mac runs.
      expect(v.asked === 'file' && !v.live).toBe(true)
      expect(result.app.id).toBe(app)
      expect(result.file).toBe(v.path.split('?')[0]!)
      v.done = 'file'
      this.stats.files += 1
      return
    }
    expect(v.asked !== 'file' || v.live).toBe(true)
    this.stats.admitted += 1
    v.id = result.id
    this.visitors.set(result.id, v)
    this.handshake_do(result.actions)
    if (v.live) this.tasks.push(() => this.say(v))
  }

  say(v: Visitor): void {
    if (v.done !== 'no' || v.id === null) return
    if (!v.open) return void this.tasks.push(() => this.say(v))
    const long = this.prng.chance(0.1) ? 70_000 : this.prng.below(40)
    const words = `${v.n}:${v.said.length}:${'w'.repeat(long)}`
    v.said.push(words)
    this.handshake_do(this.handshake.visitor_live(v.id, words))
    if (v.said.length < 4) this.tasks.push(() => this.say(v))
  }

  link(): void {
    this.linked = true
    this.handshake_do(this.handshake.mac_open())
    this.client_do(this.client.app(app, null))
    this.client_do(this.client.keys(this.live_keys, [[this.code, code_until_ms]]))
  }

  cut(): void {
    this.stats.cuts += 1
    this.linked = false
    this.to_handshake.length = 0
    this.to_mac.length = 0
    this.handshake_do(this.handshake.mac_closed())
    this.client_do(this.client.handshake_closed())
    this.served.clear()
  }

  step(): void {
    const roll = this.prng.below(100)
    if (roll < 12) this.visit(this.all.length)
    else if (roll < 13 && this.linked) this.cut()
    else if (roll < 15 && !this.linked) this.link()
    else if (roll < 16 && this.linked) {
      this.live_keys = this.prng.chance(0.5) ? [this.keys[0]!] : [...this.keys]
      this.client_do(this.client.keys(this.live_keys, [[this.code, code_until_ms]]))
    } else if (roll < 18) this.visitor_leaves()
    else if (roll < 50 && this.to_mac.length > 0) {
      this.client_do(this.client.from_handshake(this.to_mac.shift()!))
    } else if (roll < 80 && this.to_handshake.length > 0) {
      this.handshake_do(this.handshake.from_mac(this.to_handshake.shift()!, this.all.length))
    } else if (this.tasks.length > 0) {
      this.tasks.splice(this.prng.below(this.tasks.length), 1)[0]!()
    }
  }

  visitor_leaves(): void {
    const going = this.all.filter((v) => v.id !== null && v.done === 'no')
    const v = going[this.prng.below(Math.max(1, going.length))]
    if (v === undefined) return
    this.handshake_do(this.handshake.visitor_gone(v.id!))
    v.done = 'failed'
  }

  // Let everything in flight finish, then check what each live visitor heard.
  settle(): void {
    const busy = () => this.to_mac.length || this.to_handshake.length || this.tasks.length
    for (let rest = 0; rest < 200_000 && busy(); rest++) {
      if (this.to_mac.length) this.client_do(this.client.from_handshake(this.to_mac.shift()!))
      else if (this.to_handshake.length) {
        this.handshake_do(this.handshake.from_mac(this.to_handshake.shift()!, 0))
      }
      else this.tasks.shift()!()
    }
    for (const v of this.all) {
      if (!v.live || v.echoes.length === 0) continue
      expect(v.echoes).toEqual(v.said.slice(0, v.echoes.length).map((s) => `echo ${s}`))
    }
    this.cut()
    expect(this.handshake.streams_open).toBe(0)
    expect(this.client.streams_open).toBe(0)
  }
}

// Whether the handshake server should let this visitor in, by what it shows and what it asks for: a
// page or a file of the app only once the Mac has said its build, and nothing else of them but a
// look.
function may_enter(v: Visitor, app_said: boolean): boolean {
  const writes = v.live || v.method !== 'GET'
  if (!v.live && v.asked !== 'data' && (v.method !== 'GET' || !app_said)) return false
  if (!v.live && v.asked === 'data' && v.navigates) return false
  if (v.kind === 'key') return true
  if (v.kind === 'code' || v.kind === 'code_write') {
    return (!writes && !v.live) || v.path.startsWith('/api/devices/pair')
  }
  return false
}

function answer_check(v: Visitor): void {
  expect(v.head).toBe(200)
  // The answer is the one made for this visitor's own path and body, and no other.
  expect(hash(joined(v.got))).toBe(hash(answer_for(v.path, v.body)))
}

function run(seed: number) {
  const world = new World(seed)
  world.link()
  for (let step = 0; step < steps; step++) world.step()
  world.settle()
  return world.stats
}

test('the handshake server lets in exactly whom it should; each answer comes whole', () => {
  const total = { admitted: 0, refused: 0, ended: 0, live: 0, cuts: 0, pages: 0, files: 0 }
  for (const seed of seeds) {
    let stats
    try {
      stats = run(seed)
    } catch (error) {
      throw new Error(`seed ${seed}: ${(error as Error).stack}`, { cause: error })
    }
    for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += stats[key]
  }
  // The runs reached what they are for: many visitors both ways, answers, live talk, cuts.
  if (seed_fixed === null) {
    expect(total.admitted).toBeGreaterThan(1000)
    expect(total.refused).toBeGreaterThan(1000)
    expect(total.ended).toBeGreaterThan(500)
    expect(total.live).toBeGreaterThan(100)
    expect(total.cuts).toBeGreaterThan(100)
    expect(total.pages).toBeGreaterThan(100)
    expect(total.files).toBeGreaterThan(100)
  }
}, 600_000)

function bytes_random(prng: Prng, length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  for (let i = 0; i < length; i++) bytes[i] = prng.below(256)
  return bytes
}

function answer_for(path: string, body: Uint8Array): Uint8Array {
  const prng = new Prng((hash(new TextEncoder().encode(path)) ^ hash(body)) >>> 0)
  return bytes_random(prng, prng.between(0, 300_000))
}

function hash(bytes: Uint8Array): number {
  let h = 0x811c9dc5
  for (const byte of bytes) h = Math.imul(h ^ byte, 0x01000193)
  return h >>> 0
}

function joined(parts: Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const part of parts) {
    whole.set(part, at)
    at += part.length
  }
  return whole
}
