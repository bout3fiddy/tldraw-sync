// A way in from outside, asked of the home router (port_words.ts): one UDP port of the
// router's, sent on to a port of this computer, for as long as a device's meeting needs it
// (direct.ts). With it a device is met from a network that gives every connection a different
// address, where the two cannot otherwise find each other. It happens without the person's
// doing, and a way is opened only for a meeting and given back when it ends: at any other time
// the router lets in what it did before.
//
// Which way of asking the router speaks is looked for now and then, never while a device
// waits: a meeting asks only a router already known to answer, once, quickly, and goes on
// without a way when it does not. A way is opened only at the address a server outside saw
// this computer come from: a router that says another, or has none of the internet's own (it
// sits behind another, or behind its provider's shared address), is of no use.
//
// A way remembers how it was asked for, so it is renewed and given back the same way whatever
// is known of the router by then. It is written down (`kept`) before the router is asked for
// it, and stays written until the router has said it is gone: a giving back the router did not
// hear is tried again, now and then and when the computer next starts.

import { assert } from '../shared/assert'
import {
  address_public,
  pcp_announce_ask,
  pcp_announce_read,
  pcp_map_ask,
  pcp_map_read,
  pmp_address_ask,
  pmp_address_read,
  pmp_map_ask,
  pmp_map_read,
  router_port,
  upnp_address_read,
  upnp_control,
  upnp_found,
  upnp_order,
  upnp_search,
  upnp_services,
  type Mapped,
  type UpnpAction,
} from './port_words'

// For how long a way is asked: renewed at half of what the router gave, while its meeting lives.
// Short, so that one this computer could not give back is not open for long.
export const way_lifetime_s = 120
// The ways asked of the router in a minute, at most: a device that asks to be met over and over
// is met without one past this, and the router is left in peace.
export const asks_per_minute_max = 12
// A router on the home network answers at once, or not at all.
const ask_wait_ms = 400
const search_wait_ms = 1500
const http_wait_ms = 2000
// An order a meeting waits on is given less time than a reading no one waits on.
const order_wait_ms = 1000
// A way the router would not renew is asked for again after this long.
const renew_again_ms = 30_000
// Ways owed back are offered again this often, and for this long: a router that has not taken
// one back by then is not this computer's router any more, or keeps nothing that long.
const settle_rest_ms = 30_000
const owed_keep_ms = 24 * 60 * 60_000
// The router is looked for again this often: it may have been changed, or the network.
export const look_rest_ms = 10 * 60_000
// And this soon after one that answered before answered nothing: it may only have been busy.
export const look_again_ms = 60_000
// A router's answers are small: one that is not is no router's.
const answer_bytes_max = 512 * 1024
// As many ways as there are meetings at once (direct.ts), and some left behind.
export const ways_max = 64

export type Route = {
  // The router this computer's traffic leaves by, and this computer's address toward it.
  readonly gateway: string
  readonly local: string
}

export type PortMapDeps = {
  readonly route: () => Promise<Route | null>
  // One datagram to the router, and the first answer from there that `read` takes, or null in
  // `wait_ms`: what does not read is passed over, as anything at home may send it.
  readonly udp: <T>(
    host: string,
    port: number,
    bytes: Uint8Array,
    wait_ms: number,
    read: (answer: Uint8Array) => T | null,
  ) => Promise<T | null>
  // A search for the router `gateway`, and what it answered in `wait_ms`.
  readonly search: (gateway: string, bytes: Uint8Array, wait_ms: number) => Promise<string[]>
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>
  readonly nonce: () => Uint8Array
  readonly now_ms: () => number
  readonly log: (line: string) => void
  // The ways open, written down whole each time they change, and read when the computer starts.
  readonly kept?: { read(): string | null; write(text: string): void }
}

// Where a router that speaks UPnP takes its orders, and as which kind of service.
type Orders = { readonly control: string; readonly service: string }

// How a router is asked. `address`: where it says it is outside, when it says so before a way
// is asked for (PCP says it only with the way).
type Speaks = { readonly route: Route; readonly address: string | null } & (
  | { readonly by: 'pcp' | 'nat-pmp' }
  | ({ readonly by: 'upnp' } & Orders)
)

// What a router made of an asking: a way (none left, for a giving back), a refusal in so many
// words, or null when nothing was heard and what it did is not known.
type Answered = Mapped | 'refused' | null

export type Way = {
  // Where a device outside sends to reach the computer's port `internal`.
  readonly address: string
  port: number
  readonly internal: number
  // How it was asked for, and the word PCP wants said again with each asking for it.
  readonly via: Speaks
  readonly nonce: string
  // When to ask again, should the meeting still live.
  renew_at_ms: number
}

const hex = (bytes: Uint8Array) =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
const unhex = (text: string) =>
  new Uint8Array((text.match(/../g) ?? []).map((two) => parseInt(two, 16)))

export class PortMap {
  private speaks: Speaks | null = null
  private looked_ms: number | null = null
  private looking: Promise<void> | null = null
  private readonly open_ways = new Set<Way>()
  // Ways the router is being asked for, of which it has not yet said.
  private readonly asking = new Set<Way>()
  // Ways to give back that the router has not said are gone, and since when each is owed.
  private readonly owed = new Map<Way, number>()
  private settled_ms: number | null = null
  // Givings back the router has not yet answered: a computer that stops waits on them a moment.
  private readonly giving = new Set<Promise<unknown>>()
  private stopped = false
  // When each of the last ways was asked for (`asks_per_minute_max`).
  private asked_ms: number[] = []

  constructor(private readonly deps: PortMapDeps) {
    assert(typeof deps.udp === 'function' && typeof deps.search === 'function', 'a way to ask')
    assert(way_lifetime_s >= 120, 'a way outlasts the asking for it')
  }

  // Whether a router is known that may give ways in.
  get known(): boolean {
    assert(this.open_ways.size <= ways_max, 'the ways open are few')
    return this.speaks !== null
  }

  // Looks for a router that gives ways in, unless it was looked for lately. Asked freely:
  // lookings asked at once are one.
  look(): Promise<void> {
    const now_ms = this.deps.now_ms()
    assert(Number.isFinite(now_ms), 'a looking happens at a time')
    if (this.settled_ms === null || now_ms - this.settled_ms >= settle_rest_ms) {
      void this.waited(this.settle())
    }
    const rested = this.looked_ms === null || now_ms - this.looked_ms >= look_rest_ms
    if (!rested) return this.looking ?? Promise.resolve()
    this.looked_ms = now_ms
    this.looking = this.find()
      .catch((error: Error) => this.deps.log(`way in: ${error.message.slice(0, 160)}`))
      .then(() => {
        this.looking = null
      })
    assert(this.looking !== null, 'a looking begun is held')
    return this.looking
  }

  private async find(): Promise<void> {
    const route = await this.deps.route()
    const was = this.speaks?.by ?? null
    const found = route === null ? null : await this.find_at(route)
    this.speaks = found
    // One that was here and is not found may only have missed the asking: looked for again soon.
    if (was !== null && found === null) {
      this.looked_ms = this.deps.now_ms() - look_rest_ms + look_again_ms
    }
    if (found !== null && found.by !== was) {
      this.deps.log(`way in: the router gives one (${found.by})`)
    }
    assert(found === null || found.address === null || address_public(found.address), 'of use')
  }

  private async find_at(route: Route): Promise<Speaks | null> {
    assert(route.gateway.length > 0 && route.local.length > 0, 'a route names both ends')
    const found = (await this.find_pcp(route)) ?? (await this.find_pmp(route))
    const speaks = found ?? (await this.find_upnp(route))
    if (speaks === null || speaks.address === null || address_public(speaks.address)) return speaks
    assert(speaks.route === route, 'the router found is the one this computer leaves by')
    this.deps.log(`way in: the router has no address of its own outside (${speaks.by})`)
    return null
  }

  private async find_pcp(route: Route): Promise<Speaks | null> {
    assert(route.gateway.length > 0, 'a router to ask')
    const ask = pcp_announce_ask(route.local)
    const read = pcp_announce_read
    const said = await this.deps.udp(route.gateway, router_port, ask, ask_wait_ms, read)
    assert(said === null || said === true, 'PCP is spoken or is not')
    return said === null ? null : { by: 'pcp', route, address: null }
  }

  private async find_pmp(route: Route): Promise<Speaks | null> {
    assert(route.gateway.length > 0, 'a router to ask')
    const ask = pmp_address_ask()
    const read = pmp_address_read
    const address = await this.deps.udp(route.gateway, router_port, ask, ask_wait_ms, read)
    assert(address === null || address.length >= 7, 'an address read is one')
    return address === null ? null : { by: 'nat-pmp', route, address }
  }

  private async find_upnp(route: Route): Promise<Speaks | null> {
    assert(route.gateway.length > 0 && route.local.length > 0, 'a route names both ends')
    for (const service of upnp_services) {
      const answers = await this.deps.search(route.gateway, upnp_search(service), search_wait_ms)
      // Of what was answered, the few places that could be the router's own are read.
      const places = answers.map((answer) => upnp_found(answer, route.gateway)?.href ?? null)
      const read = [...new Set(places.filter((href) => href !== null))].slice(0, 4)
      for (const at of read.map((href) => new URL(href))) {
        const described = await this.read(at.href, { method: 'GET' })
        const control = described?.status === 200 ? upnp_control(described.text, at) : null
        if (control === null) continue
        const orders = { route, control: control.url.href, service: control.service }
        const heard = await this.order(orders, 'GetExternalIPAddress', {})
        const said = heard === null || heard.status !== 200 ? null : heard.text
        const address = said === null ? null : upnp_address_read(said)
        if (address !== null) return { by: 'upnp', address, ...orders }
        assert(new URL(orders.control).hostname === route.gateway, 'orders went to the router')
        if (said === null) continue
        // A router that takes orders and names no address has none of its own outside.
        this.deps.log('way in: the router says no address of its own outside (upnp)')
        return null
      }
    }
    return null
  }

  // A way in to this computer's port `internal`, at `seen`, the address a server outside saw
  // this computer come from. Null: no router known, it gave none, or it is not at `seen`.
  async open(internal: number, seen: string): Promise<Way | null> {
    assert(Number.isInteger(internal) && internal > 0 && internal <= 0xffff, 'a port to reach')
    const via = this.speaks
    if (this.stopped || via === null || !address_public(seen)) return null
    if (this.held >= ways_max || (via.address !== null && via.address !== seen)) return null
    if (!this.budget()) return null
    // The network may have changed since the router was found: a way is asked only of the
    // router this computer leaves by now, for the address it has now.
    if (!same(await this.deps.route(), via.route)) {
      this.forget(via)
      return null
    }
    const nonce = hex(this.deps.nonce())
    const way: Way = { address: seen, port: internal, internal, via, nonce, renew_at_ms: 0 }
    this.asking.add(way)
    this.keep()
    const got = await this.map(via, nonce, internal, internal, way_lifetime_s).catch(() => null)
    this.asking.delete(way)
    return this.opened(way, got)
  }

  // What the router made of the asking for `way`, taken up: the way is held, or is not to be.
  private opened(way: Way, got: Answered): Way | null {
    assert(!this.open_ways.has(way) && !this.owed.has(way), 'a way is taken up once')
    const now_ms = this.deps.now_ms()
    if (got === 'refused') {
      // Said no in so many words: there is nothing of this computer's to give back, and the
      // port may be another's.
      this.keep()
      return null
    }
    const at = got?.address ?? way.via.address
    if (got === null || got.lifetime_s === 0 || at !== way.address || this.stopped) {
      // No way to be used: whatever the router may have made of the asking is owed back, and
      // the meeting does not wait on that. A router that answered nothing may be another now.
      if (got === null) this.forget(way.via)
      else way.port = got.port || way.port
      this.owed.set(way, now_ms)
      void this.close_owed(way)
      return null
    }
    way.port = got.port
    way.renew_at_ms = now_ms + Math.max(1, Math.min(got.lifetime_s, way_lifetime_s)) * 500
    this.open_ways.add(way)
    this.keep()
    return way
  }

  // The ways this computer has on the router, or may have.
  private get held(): number {
    const held = this.open_ways.size + this.asking.size + this.owed.size
    assert(held >= this.open_ways.size, 'the ways open are among those held')
    return held
  }

  // Whether the router may be asked for one more way this minute.
  private budget(): boolean {
    const now_ms = this.deps.now_ms()
    // A clock put back does not leave the minute full for good.
    this.asked_ms = this.asked_ms.filter((at_ms) => at_ms <= now_ms && now_ms - at_ms < 60_000)
    if (this.asked_ms.length >= asks_per_minute_max) return false
    this.asked_ms.push(now_ms)
    assert(this.asked_ms.length <= asks_per_minute_max, 'the router is asked for few ways')
    return true
  }

  // A router that answered nothing may be another now: none is known until the next looking,
  // which comes sooner than it otherwise would.
  private forget(via: Speaks): void {
    assert(via.route.gateway.length > 0, 'a router was known')
    if (this.speaks !== via) return
    this.speaks = null
    this.looked_ms = this.deps.now_ms() - look_rest_ms + look_again_ms
    assert(this.looked_ms <= this.deps.now_ms(), 'the last looking is not ahead of now')
  }

  // Asked now and then while the way's meeting lives. False: the way is gone, or is another.
  async renew(way: Way): Promise<boolean> {
    assert(way.port > 0 && way.internal > 0, 'a way has its two ports')
    assert(way.address.length > 0, 'a way is at an address')
    if (!this.open_ways.has(way)) return false
    if (this.deps.now_ms() < way.renew_at_ms) return true
    // Held off while this asking is out, and for a while after one that fails.
    way.renew_at_ms = this.deps.now_ms() + renew_again_ms
    // A computer that has since moved, or been given another address, has a way that leads
    // to where it no longer is: given back rather than kept alive.
    const route = await this.deps.route()
    if (route === null) return false
    if (!same(route, way.via.route)) {
      await this.close(way)
      return false
    }
    const life_s = way_lifetime_s
    const got = await this.map(way.via, way.nonce, way.internal, way.port, life_s).catch(() => null)
    if (got === null || got === 'refused') return false
    if (got.port !== way.port || got.lifetime_s === 0) return false
    if ((got.address ?? way.address) !== way.address) return false
    way.renew_at_ms = this.deps.now_ms() + Math.max(1, Math.min(got.lifetime_s, life_s)) * 500
    return true
  }

  // Given back, as it was asked for: the router lets in what it did before. Owed until the
  // router says it is gone; one that does not hear is asked again, and lets the way lapse by
  // itself in its lifetime meanwhile.
  async close(way: Way): Promise<void> {
    assert(way.port > 0 && way.internal > 0, 'a way has its two ports')
    assert(way.address.length > 0, 'a way is at an address')
    if (!this.open_ways.delete(way)) return
    this.owed.set(way, this.deps.now_ms())
    this.keep()
    await this.close_owed(way)
  }

  private close_owed(way: Way): Promise<void> {
    assert(this.owed.has(way), 'what is given back is owed')
    const route = this.deps.route().catch(() => null)
    return this.waited(route.then((now) => this.give_back(way, now)))
  }

  // A giving back under way, which a computer that stops waits on a moment.
  private waited(giving: Promise<void>): Promise<void> {
    assert(this.giving.size <= 4 * ways_max, 'the givings back under way are few')
    const given = giving.catch(() => undefined)
    this.giving.add(given)
    void given.then(() => this.giving.delete(given))
    return given
  }

  // One way owed is offered back to the router that gave it, when this computer still leaves
  // by that router: on another network the same address is someone else's, and is not asked.
  private async give_back(way: Way, route: Route | null): Promise<void> {
    assert(way.internal > 0 && way.port > 0, 'a way has its two ports')
    if (route === null || route.gateway !== way.via.route.gateway) return
    const got = await this.map(way.via, way.nonce, way.internal, way.port, 0).catch(() => null)
    // Gone when the router says so: any other answer leaves it owed.
    if (got === null || got === 'refused' || got.lifetime_s !== 0) return
    assert(this.owed.size <= 2 * ways_max, 'the ways owed are few')
    if (this.owed.delete(way)) this.keep()
  }

  // Every way still owed is offered back again, and one owed too long is let go.
  private async settle(): Promise<void> {
    const now_ms = this.deps.now_ms()
    this.settled_ms = now_ms
    assert(this.owed.size <= 2 * ways_max, 'the ways owed are few')
    if (this.owed.size === 0) return
    for (const [way, since_ms] of [...this.owed]) {
      if (now_ms - since_ms >= owed_keep_ms) this.owed.delete(way)
    }
    const route = await this.deps.route().catch(() => null)
    await Promise.all([...this.owed.keys()].map((way) => this.give_back(way, route)))
    this.keep()
  }

  // Every way open is given back, and every giving back under way is heard out: asked when
  // the computer stops, which waits on it a moment. No way is opened after.
  async close_all(): Promise<void> {
    assert(this.open_ways.size <= ways_max, 'the ways open are few')
    this.stopped = true
    for (const way of [...this.open_ways]) void this.close(way)
    await Promise.all([...this.giving])
    assert(this.open_ways.size === 0, 'no way is left open')
  }

  // The ways a computer that stopped or fell left on the router are owed back: asked when it
  // starts, before anything else is asked of the router.
  async recover(): Promise<void> {
    const text = this.deps.kept?.read() ?? null
    assert(text === null || typeof text === 'string', 'what was kept is text')
    const left = text === null ? [] : ways_read(text)
    if (left.length > 0) this.deps.log(`way in: ${left.length} left open are given back`)
    for (const way of left) this.owed.set(way, this.deps.now_ms())
    await this.settle()
    if (this.owed.size > 0) this.deps.log(`way in: ${this.owed.size} not yet given back`)
  }

  private keep(): void {
    assert(this.held <= 4 * ways_max, 'the ways held are few')
    try {
      const all = [...this.open_ways, ...this.asking, ...this.owed.keys()]
      this.deps.kept?.write(JSON.stringify(all))
    } catch (error) {
      const why = (error as Error).message.slice(0, 120)
      this.deps.log(`way in: the ways open were not written: ${why}`)
    }
  }

  private async map(
    via: Speaks,
    nonce: string,
    internal: number,
    external: number,
    life_s: number,
  ): Promise<Answered> {
    assert(life_s === 0 || life_s >= 120, 'a way is asked for a while, or given back')
    assert(internal > 0 && internal <= 0xffff && external >= 0, 'ports are ports')
    if (via.by === 'upnp') return this.upnp(via, internal, external, life_s)
    if (via.by === 'pcp') return this.pcp(via.route, unhex(nonce), internal, external, life_s)
    return this.pmp(via.route, internal, external, life_s)
  }

  // PCP knows a way by the word it was first asked with: said again to renew it or give it back.
  private pcp(route: Route, nonce: Uint8Array, internal: number, external: number, life_s: number) {
    assert(nonce.length === 12, 'a nonce is twelve bytes')
    assert(life_s >= 0, 'a lifetime is not negative')
    const ask = pcp_map_ask(route.local, nonce, internal, external, life_s)
    const read = (answer: Uint8Array) => pcp_map_read(answer, nonce, internal)
    return this.deps.udp(route.gateway, router_port, ask, ask_wait_ms, read)
  }

  private pmp(route: Route, internal: number, external: number, life_s: number) {
    assert(route.gateway.length > 0, 'a router to ask')
    assert(life_s >= 0, 'a lifetime is not negative')
    // To give a way back, NAT-PMP is asked for the computer's port with no port of the router's.
    const ask = pmp_map_ask(internal, life_s === 0 ? 0 : external, life_s)
    const read = (answer: Uint8Array) => pmp_map_read(answer, internal)
    return this.deps.udp(route.gateway, router_port, ask, ask_wait_ms, read)
  }

  // UPnP gives the port asked for or refuses. A port it says it has no way at is given back.
  private async upnp(
    via: Orders & { route: Route },
    internal: number,
    external: number,
    life_s: number,
  ): Promise<Answered> {
    assert(via.control.startsWith('http://'), 'a router takes its orders over plain http, at home')
    assert(external > 0 && external <= 0xffff, 'UPnP is asked for a port by its number')
    const port = { NewRemoteHost: '', NewExternalPort: external, NewProtocol: 'UDP' }
    if (life_s === 0) {
      const gone = await this.order(via, 'DeletePortMapping', port)
      if (gone === null) return null
      const none = gone.status === 200 || /<errorCode>\s*714\s*</.test(gone.text)
      return none ? { port: 0, lifetime_s: 0, address: null } : 'refused'
    }
    const made = await this.order(via, 'AddPortMapping', {
      ...port,
      NewInternalPort: internal,
      NewInternalClient: via.route.local,
      NewEnabled: 1,
      NewPortMappingDescription: 'tldraw-sync',
      NewLeaseDuration: life_s,
    })
    if (made === null) return null
    return made.status === 200 ? { port: external, lifetime_s: life_s, address: null } : 'refused'
  }

  private order(
    via: Orders & { route: Route },
    action: UpnpAction,
    values: Readonly<Record<string, string | number>>,
  ): Promise<Said | null> {
    assert(new URL(via.control).hostname === via.route.gateway, 'orders go to the router alone')
    const { headers, body } = upnp_order(via.service, action, values)
    return this.read(via.control, { method: 'POST', headers, body }, order_wait_ms)
  }

  // What the router says at an address of its own, or null: nothing, or too much. It is asked
  // to say it plainly, and read a piece at a time: no more is taken in than the bound, however
  // it was packed or however long it goes on.
  private async read(url: string, init: RequestInit, wait_ms = http_wait_ms): Promise<Said | null> {
    assert(url.startsWith('http://'), 'a router is read over plain http, at home')
    assert(init.method === 'GET' || init.method === 'POST', 'read, or given an order')
    const abort = new AbortController()
    const timer = setTimeout(() => abort.abort(), wait_ms)
    try {
      const headers = { ...(init.headers as Record<string, string>), 'accept-encoding': 'identity' }
      const plain = { ...init, headers, signal: abort.signal, redirect: 'error' as const }
      const answer = await this.deps.fetch(url, { ...plain, decompress: false } as RequestInit)
      if (answer.body === null || answer.headers.has('content-encoding')) return null
      const text = await text_bounded(answer.body, answer_bytes_max)
      return text === null ? null : { status: answer.status, text }
    } catch {
      return null
    } finally {
      clearTimeout(timer)
      abort.abort()
    }
  }
}

// What a router said over http, and whether it said so gladly.
type Said = { readonly status: number; readonly text: string }

const same = (now: Route | null, then: Route) =>
  now !== null && now.gateway === then.gateway && now.local === then.local

async function text_bounded(body: ReadableStream<Uint8Array>, max: number): Promise<string | null> {
  assert(Number.isInteger(max) && max > 0, 'a bound on what is read')
  assert(body instanceof ReadableStream, 'an answer is read as it comes')
  const reader = body.getReader()
  const pieces: Uint8Array[] = []
  let bytes = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.length
    if (bytes > max) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    pieces.push(value)
  }
  assert(bytes <= max, 'what was read is within the bound')
  return new TextDecoder().decode(Buffer.concat(pieces))
}

// The ways written down by a computer that has since stopped: its own words, but read as
// anyone's, since the file may be cut short or another's. One that does not read is passed over.
export function ways_read(text: string): Way[] {
  assert(typeof text === 'string', 'what was kept is text')
  let list: unknown
  try {
    list = JSON.parse(text)
  } catch {
    return []
  }
  if (!Array.isArray(list)) return []
  const ways = list.slice(0, ways_max).filter(way_ok)
  assert(ways.every((way) => way.port > 0 && way.internal > 0), 'each read has its two ports')
  assert(ways.length <= ways_max, 'the ways read are few')
  return ways
}

const ipv4 = (value: unknown) =>
  typeof value === 'string' &&
  /^\d{1,3}(\.\d{1,3}){3}$/.test(value) &&
  value.split('.').every((part) => Number(part) <= 255)
const port_ok = (value: unknown) =>
  Number.isInteger(value) && (value as number) > 0 && (value as number) <= 0xffff

function way_ok(value: unknown): value is Way {
  if (value === null || typeof value !== 'object') return false
  const way = value as Record<string, unknown>
  assert(typeof way === 'object', 'what is looked into is an object')
  const via = way.via as Record<string, unknown> | null
  if (via === null || typeof via !== 'object') return false
  const route = via.route as Record<string, unknown> | null
  if (route === null || typeof route !== 'object') return false
  if (!ipv4(route.gateway) || !ipv4(route.local) || !ipv4(way.address)) return false
  // A router is at home: one written down at an address of the internet's is not asked.
  if (address_public(route.gateway as string)) return false
  if (!port_ok(way.port) || !port_ok(way.internal)) return false
  if (typeof way.nonce !== 'string' || !/^[0-9a-f]{24}$/.test(way.nonce)) return false
  if (via.by === 'pcp' || via.by === 'nat-pmp') return true
  if (via.by !== 'upnp' || typeof via.control !== 'string') return false
  if (!URL.canParse(via.control)) return false
  const control = new URL(via.control)
  const service = upnp_services.some((one) => one === via.service)
  return service && control.protocol === 'http:' && control.hostname === route.gateway
}
