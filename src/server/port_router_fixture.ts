// A home router a test holds: it speaks whichever of the three ways it is told to
// (port_words.ts), keeps the ways it gave, and can be made silent, moved behind another
// router, or swapped for one that gives other ports. What asks it is port_map.ts, by the deps
// a real router would be asked with.

import { assert } from '../shared/assert'
import type { PortMapDeps } from './port_map'
import { router_port, upnp_services } from './port_words'

export type Kind = 'pcp' | 'nat-pmp' | 'upnp'

export class Router {
  readonly gateway = '192.168.1.1'
  readonly local = '192.168.1.20'
  address = '8.8.4.4'
  silent = false
  // Added to the port asked for: a router that gives another port than was asked.
  shift = 0
  // The lifetime it gives, whatever is asked.
  lifetime_s: number | null = null
  // Its ways in: its port outside, and the computer's port it leads to.
  readonly ways = new Map<number, number>()
  readonly asked: string[] = []
  now_ms = 1_000_000
  // What else on the network answers a search, before the router does.
  readonly strangers: string[] = []
  private nonce_next = 1

  constructor(readonly kinds: readonly Kind[]) {
    assert(kinds.length <= 3, 'a router speaks some of three ways')
  }

  deps(log: string[] = []): PortMapDeps {
    assert(Array.isArray(log), 'what is said is kept in a list')
    assert(this.kinds.every((kind) => kind.length > 0), 'each way it speaks is named')
    return {
      route: async () => ({ gateway: this.gateway, local: this.local }),
      udp: async (host, port, bytes) => this.udp(host, port, bytes),
      search: async (_gateway, bytes) => this.search(new TextDecoder().decode(bytes)),
      fetch: async (url, init) => this.fetch(url, init),
      nonce: () => new Uint8Array(12).fill(this.nonce_next++ & 0xff),
      now_ms: () => this.now_ms,
      log: (line) => log.push(line),
    }
  }

  private give(internal: number, external: number, life_s: number): { port: number; life: number } {
    assert(internal > 0 && internal <= 0xffff, 'a way leads to a port')
    assert(life_s >= 0 && external >= 0, 'a lifetime and a port are not negative')
    if (life_s === 0) {
      for (const [port, to] of this.ways) if (to === internal) this.ways.delete(port)
      return { port: 0, life: 0 }
    }
    const port = (external === 0 ? internal : external) + this.shift
    this.ways.set(port, internal)
    return { port, life: this.lifetime_s ?? life_s }
  }

  private udp(host: string, port: number, bytes: Uint8Array): Uint8Array | null {
    assert(host === this.gateway && port === router_port, 'only the router is asked')
    assert(bytes.length >= 2, 'a router is asked something')
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (this.silent) return null
    if (bytes[0] === 2 && this.kinds.includes('pcp')) {
      this.asked.push(`pcp ${view.getUint16(40)} ${view.getUint32(4)}`)
      const given = this.give(view.getUint16(40), view.getUint16(42), view.getUint32(4))
      const answer = new Uint8Array(bytes)
      const out = new DataView(answer.buffer)
      answer[1] = 129
      out.setUint32(4, given.life)
      out.setUint16(42, given.port)
      answer.set([0xff, 0xff, ...this.address.split('.').map(Number)], 54)
      return answer
    }
    if (bytes[0] !== 0 || !this.kinds.includes('nat-pmp')) return null
    if (bytes[1] === 0) {
      this.asked.push('nat-pmp address')
      return new Uint8Array([0, 128, 0, 0, 0, 0, 0, 1, ...this.address.split('.').map(Number)])
    }
    this.asked.push(`nat-pmp ${view.getUint16(4)} ${view.getUint32(8)}`)
    const given = this.give(view.getUint16(4), view.getUint16(6), view.getUint32(8))
    const answer = new Uint8Array(16)
    const out = new DataView(answer.buffer)
    answer[1] = 129
    out.setUint16(8, view.getUint16(4))
    out.setUint16(10, given.port)
    out.setUint32(12, given.life)
    return answer
  }

  private search(asked: string): string[] {
    assert(asked.startsWith('M-SEARCH * HTTP/1.1'), 'a search is one')
    assert(this.strangers.length <= 16, 'the strangers are few')
    const service = upnp_services[1]
    if (this.silent || !this.kinds.includes('upnp') || !asked.includes(`ST: ${service}`)) {
      return [...this.strangers]
    }
    const at = `LOCATION: http://${this.gateway}:5000/root.xml`
    return [...this.strangers, `HTTP/1.1 200 OK\r\n${at}\r\nST: ${service}\r\n\r\n`]
  }

  private fetch(url: string, init: RequestInit): Response {
    const at = new URL(url)
    assert(at.hostname === this.gateway, 'only the router is read')
    assert(at.protocol === 'http:', 'a router at home speaks plain http')
    assert(init.redirect === 'error', 'a router that sends elsewhere is not followed')
    if (this.silent || !this.kinds.includes('upnp')) throw new TypeError('no one there')
    if (init.method === 'GET') {
      const service = `<service><serviceType>${upnp_services[1]}</serviceType>`
      return new Response(`<root>${service}<controlURL>/ctl</controlURL></service></root>`)
    }
    const body = String(init.body)
    const field = (name: string) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(body)?.[1] ?? ''
    if (body.includes('GetExternalIPAddress')) {
      this.asked.push('upnp address')
      return new Response(`<NewExternalIPAddress>${this.address}</NewExternalIPAddress>`)
    }
    const external = Number(field('NewExternalPort'))
    if (body.includes('DeletePortMapping')) {
      this.asked.push(`upnp ${external} 0`)
      this.ways.delete(external)
      return new Response('<ok/>')
    }
    this.asked.push(`upnp ${field('NewInternalPort')} ${field('NewLeaseDuration')}`)
    // As UPnP does: the port asked for, or a refusal.
    if (this.shift !== 0 || field('NewInternalClient') !== this.local) {
      return new Response('<error/>', { status: 500 })
    }
    this.ways.set(external, Number(field('NewInternalPort')))
    return new Response('<ok/>')
  }
}
