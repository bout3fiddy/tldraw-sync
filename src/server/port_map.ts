// A way in from outside, asked of the home router (port_words.ts): one UDP port of the
// router's, sent on to a port of this computer, for as long as a device's meeting needs it
// (direct.ts). With it a device is met from a network that gives every connection a different
// address, where the two cannot otherwise find each other. It happens without the person's
// doing, and a way is opened only for a meeting and given back when it ends: at any other time
// the router lets in what it did before.
//
// Which way of asking the router speaks is looked for now and then, never while a device
// waits: a meeting asks only a router already known to answer, once, quickly, and goes on
// without a way when it does not. A router that has no address of the internet's own (it sits
// behind another, or behind its provider's shared address) is of no use and is not asked.

import { assert } from '../shared/assert'
import {
  address_public,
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
export const way_lifetime_s = 600
// A router on the home network answers at once, or not at all.
const ask_wait_ms = 400
const search_wait_ms = 1500
const http_wait_ms = 2000
// A router that speaks none of the three is not looked for again for this long.
export const look_rest_ms = 10 * 60_000
// A router's answers are small: one that is not is no router's.
const description_bytes_max = 512 * 1024

export type Route = {
  // The router this computer's traffic leaves by, and this computer's address toward it.
  readonly gateway: string
  readonly local: string
}

export type PortMapDeps = {
  readonly route: () => Promise<Route | null>
  // One datagram to the router, and its one answer from there, or null in `wait_ms`.
  readonly udp: (host: string, port: number, bytes: Uint8Array, wait_ms: number) =>
    Promise<Uint8Array | null>
  // A search for the router `gateway`, and what it answered in `wait_ms`.
  readonly search: (gateway: string, bytes: Uint8Array, wait_ms: number) => Promise<string[]>
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>
  readonly nonce: () => Uint8Array
  readonly now_ms: () => number
  readonly log: (line: string) => void
}

type Speaks =
  | { readonly by: 'pcp' | 'nat-pmp'; readonly route: Route; readonly address: string }
  | ({ readonly by: 'upnp'; readonly address: string } & Orders)

// Where a router that speaks UPnP takes its orders, and as which kind of service.
type Orders = { readonly route: Route; readonly control: string; readonly service: string }

export type Way = {
  // Where a device outside sends to reach the computer's port `internal`.
  readonly address: string
  readonly port: number
  readonly internal: number
  // When to ask again, should the meeting still live.
  renew_at_ms: number
}

export class PortMap {
  private speaks: Speaks | null = null
  private looked_ms: number | null = null
  private looking: Promise<void> | null = null

  constructor(private readonly deps: PortMapDeps) {
    assert(typeof deps.udp === 'function' && typeof deps.search === 'function', 'a way to ask')
    assert(way_lifetime_s >= 120, 'a way outlasts the asking for it')
  }

  // The router's address outside, when a router is known that gives ways in.
  address(): string | null {
    assert(this.speaks === null || address_public(this.speaks.address), 'an address of use')
    return this.speaks?.address ?? null
  }

  // Looks for a router that gives ways in, unless one is known or was looked for lately. Asked
  // freely: lookings asked at once are one.
  look(): Promise<void> {
    const now_ms = this.deps.now_ms()
    assert(Number.isFinite(now_ms), 'a looking happens at a time')
    const rested = this.looked_ms === null || now_ms - this.looked_ms >= look_rest_ms
    if (this.speaks !== null || !rested) return this.looking ?? Promise.resolve()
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
    if (route === null) return
    assert(route.gateway.length > 0 && route.local.length > 0, 'a route names both ends')
    const found = (await this.find_pcp(route)) ?? (await this.find_pmp(route))
    const speaks = found ?? (await this.find_upnp(route))
    if (speaks === null) return
    assert(speaks.route === route, 'the router found is the one this computer leaves by')
    if (!address_public(speaks.address)) {
      this.deps.log(`way in: the router has no address of its own outside (${speaks.by})`)
      return
    }
    this.speaks = speaks
    this.deps.log(`way in: the router gives one (${speaks.by})`)
  }

  // PCP has no question that opens nothing: a way is asked for a moment, and given back.
  private async find_pcp(route: Route): Promise<Speaks | null> {
    const probe = 40_000 + (this.deps.nonce()[0]! << 4)
    assert(probe >= 40_000 && probe <= 0xffff, 'a port no program is likely at')
    assert(route.local.length > 0, 'the asker is named')
    const got = await this.pcp(route, probe, 0, 120)
    if (got === null || got.address === null || got.lifetime_s === 0) return null
    await this.pcp(route, probe, got.port, 0)
    return { by: 'pcp', route, address: got.address }
  }

  private async find_pmp(route: Route): Promise<Speaks | null> {
    assert(route.gateway.length > 0, 'a router to ask')
    const answer = await this.deps.udp(route.gateway, router_port, pmp_address_ask(), ask_wait_ms)
    assert(answer === null || answer instanceof Uint8Array, 'an answer is bytes')
    const address = answer === null ? null : pmp_address_read(answer)
    return address === null ? null : { by: 'nat-pmp', route, address }
  }

  private async find_upnp(route: Route): Promise<Speaks | null> {
    assert(route.gateway.length > 0 && route.local.length > 0, 'a route names both ends')
    for (const service of upnp_services) {
      const answers = await this.deps.search(route.gateway, upnp_search(service), search_wait_ms)
      for (const answer of answers.slice(0, 16)) {
        const at = upnp_found(answer, route.gateway)
        if (at === null) continue
        const described = await this.read(at.href, { method: 'GET' })
        const control = described === null ? null : upnp_control(described, at)
        if (control === null) continue
        const orders = { route, control: control.url.href, service: control.service }
        const said = await this.order(orders, 'GetExternalIPAddress', {})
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

  // A way in to this computer's port `internal`, or null: no router known, or it gave none.
  async open(internal: number): Promise<Way | null> {
    assert(Number.isInteger(internal) && internal > 0 && internal <= 0xffff, 'a port to reach')
    const speaks = this.speaks
    if (speaks === null) return null
    const got = await this.map(speaks, internal, internal, way_lifetime_s)
    // A router that answers no more may have been changed for another: looked for afresh.
    if (got === null) this.speaks = null
    if (got === null || got.lifetime_s === 0) return null
    // A router that says another address than it did is trusted for neither.
    if (got.address !== null && got.address !== speaks.address) return null
    const renew_at_ms = this.deps.now_ms() + Math.min(got.lifetime_s, way_lifetime_s) * 500
    assert(renew_at_ms > this.deps.now_ms(), 'a way lasts some time')
    return { address: speaks.address, port: got.port, internal, renew_at_ms }
  }

  // Asked now and then while the way's meeting lives. False: the way is gone, or is another.
  async renew(way: Way): Promise<boolean> {
    assert(way.port > 0 && way.internal > 0, 'a way has its two ports')
    assert(way.address.length > 0, 'a way is at an address')
    if (this.deps.now_ms() < way.renew_at_ms) return true
    const speaks = this.speaks
    if (speaks === null || speaks.address !== way.address) return false
    // Held off while this asking is out: the next look does not ask again.
    way.renew_at_ms = this.deps.now_ms() + ask_wait_ms * 4
    const got = await this.map(speaks, way.internal, way.port, way_lifetime_s)
    if (got === null || got.lifetime_s === 0 || got.port !== way.port) return false
    way.renew_at_ms = this.deps.now_ms() + Math.min(got.lifetime_s, way_lifetime_s) * 500
    assert(way.renew_at_ms > this.deps.now_ms(), 'a way renewed lasts some time')
    return true
  }

  // Given back: the router lets in what it did before. A router that does not hear lets the
  // way lapse by itself, in its lifetime.
  async close(way: Way): Promise<void> {
    assert(way.port > 0 && way.internal > 0, 'a way has its two ports')
    assert(way.address.length > 0, 'a way is at an address')
    const speaks = this.speaks
    if (speaks === null || speaks.address !== way.address) return
    await this.map(speaks, way.internal, way.port, 0).catch(() => null)
  }

  private map(
    s: Speaks,
    internal: number,
    external: number,
    life_s: number,
  ): Promise<Mapped | null> {
    assert(life_s === 0 || life_s >= 120, 'a way is asked for a while, or given back')
    assert(internal > 0 && internal <= 0xffff && external >= 0, 'ports are ports')
    if (s.by === 'upnp') return this.upnp(s, internal, external, life_s)
    if (s.by === 'pcp') return this.pcp(s.route, internal, external, life_s)
    return this.pmp(s.route, internal, external, life_s)
  }

  private async pcp(route: Route, internal: number, external: number, life_s: number) {
    const nonce = this.deps.nonce()
    assert(nonce.length === 12, 'a nonce is twelve bytes')
    assert(life_s >= 0, 'a lifetime is not negative')
    const ask = pcp_map_ask(route.local, nonce, internal, external, life_s)
    const answer = await this.deps.udp(route.gateway, router_port, ask, ask_wait_ms)
    return answer === null ? null : pcp_map_read(answer, nonce, internal)
  }

  private async pmp(route: Route, internal: number, external: number, life_s: number) {
    assert(route.gateway.length > 0, 'a router to ask')
    assert(life_s >= 0, 'a lifetime is not negative')
    // To give a way back, NAT-PMP is asked for the computer's port with no port of the router's.
    const ask = pmp_map_ask(internal, life_s === 0 ? 0 : external, life_s)
    const answer = await this.deps.udp(route.gateway, router_port, ask, ask_wait_ms)
    return answer === null ? null : pmp_map_read(answer, internal)
  }

  // UPnP gives the port asked for or refuses: a refusal is no way.
  private async upnp(s: Orders, internal: number, external: number, life_s: number) {
    assert(s.control.startsWith('http://'), 'a router takes its orders over plain http, at home')
    assert(external > 0 && external <= 0xffff, 'UPnP is asked for a port by its number')
    const port = { NewRemoteHost: '', NewExternalPort: external, NewProtocol: 'UDP' }
    if (life_s === 0) {
      const gone = await this.order(s, 'DeletePortMapping', port)
      return gone === null ? null : { port: 0, lifetime_s: 0, address: null }
    }
    const made = await this.order(s, 'AddPortMapping', {
      ...port,
      NewInternalPort: internal,
      NewInternalClient: s.route.local,
      NewEnabled: 1,
      NewPortMappingDescription: 'tldraw-sync',
      NewLeaseDuration: life_s,
    })
    return made === null ? null : { port: external, lifetime_s: life_s, address: null }
  }

  private order(
    s: Orders,
    action: UpnpAction,
    values: Readonly<Record<string, string | number>>,
  ): Promise<string | null> {
    assert(new URL(s.control).hostname === s.route.gateway, 'orders go to the router alone')
    const { headers, body } = upnp_order(s.service, action, values)
    return this.read(s.control, { method: 'POST', headers, body })
  }

  // What the router says at an address of its own, or null: it refused, or said too much.
  private async read(url: string, init: RequestInit): Promise<string | null> {
    assert(url.startsWith('http://'), 'a router is read over plain http, at home')
    assert(init.method === 'GET' || init.method === 'POST', 'read, or given an order')
    try {
      const signal = AbortSignal.timeout(http_wait_ms)
      const answer = await this.deps.fetch(url, { ...init, signal, redirect: 'error' })
      if (!answer.ok) return null
      if (Number(answer.headers.get('content-length') ?? 0) > description_bytes_max) return null
      const bytes = new Uint8Array(await answer.arrayBuffer())
      if (bytes.length > description_bytes_max) return null
      return new TextDecoder().decode(bytes)
    } catch {
      return null
    }
  }
}
