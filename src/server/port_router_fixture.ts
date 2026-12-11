// A home router a test holds: it speaks whichever of the three ways it is told to
// (port_words.ts), keeps the ways it gave as a real one does, and can be made silent, deaf to
// its own answers, moved behind another router, or made to give other ports. What asks it is
// port_map.ts, by the deps a real router would be asked with.

import { assert } from '../shared/assert'
import type { PortMapDeps } from './port_map'
import { router_port, upnp_services } from './port_words'

export type Kind = 'pcp' | 'nat-pmp' | 'upnp'

export class Router {
  readonly gateway = '192.168.1.1'
  readonly local = '192.168.1.20'
  address = '8.8.4.4'
  // Hears nothing and answers nothing.
  silent = false
  // Does what it is asked, and its answer is lost on the way back.
  unheard = false
  // Added to the port asked for: a router that gives another port than was asked.
  shift = 0
  // The lifetime it gives, whatever is asked.
  lifetime_s: number | null = null
  // Its ways in, by its port outside: the computer's port each leads to, and for PCP the word
  // it was asked with, without which it is neither renewed nor given back.
  readonly ways = new Map<number, { internal: number; nonce: string }>()
  readonly asked: string[] = []
  now_ms = 1_000_000
  // What else comes as from the router's address before its own answer does.
  readonly junk: Uint8Array[] = []
  readonly strangers: string[] = []
  kept: string | null = null
  // Where the computer finds itself now, when that is no longer beside this router.
  moved: { gateway: string; local: string; mac?: string } | null = null
  // The route cannot be told just now.
  lost = false
  mac = '0a:1b:2c:3d:4e:5f'
  private nonce_next = 1

  constructor(readonly kinds: readonly Kind[]) {
    assert(kinds.length <= 3, 'a router speaks some of three ways')
  }

  deps(log: string[] = []): PortMapDeps {
    assert(Array.isArray(log), 'what is said is kept in a list')
    assert(this.kinds.every((kind) => kind.length > 0), 'each way it speaks is named')
    return {
      route: async () => {
        if (this.lost) return null
        return this.moved ?? { gateway: this.gateway, local: this.local, mac: this.mac }
      },
      udp: async (host, port, bytes, _wait_ms, read) => {
        const answers = [...this.junk, this.udp(host, port, bytes)]
        for (const answer of answers) {
          const taken = answer === null || this.unheard ? null : read(answer)
          if (taken !== null) return taken
        }
        return null
      },
      search: async (_gateway, bytes) => this.search(new TextDecoder().decode(bytes)),
      fetch: async (url, init) => this.fetch(url, init),
      nonce: () => new Uint8Array(12).fill(this.nonce_next++ & 0xff),
      now_ms: () => this.now_ms,
      log: (line) => log.push(line),
      kept: {
        read: () => this.kept,
        write: (text) => {
          this.kept = text
        },
      },
    }
  }

  // A way asked for, renewed (the same port, by the same word), or given back (no lifetime).
  // Null: refused, as a way asked of by another word than it was made with.
  private give(internal: number, external: number, life_s: number, nonce: string) {
    assert(internal > 0 && internal <= 0xffff, 'a way leads to a port')
    assert(life_s >= 0 && external >= 0, 'a lifetime and a port are not negative')
    const held = [...this.ways].find(([, way]) => way.internal === internal)
    if (held !== undefined && held[1].nonce !== nonce) return null
    if (life_s === 0) {
      if (held !== undefined) this.ways.delete(held[0])
      return { port: 0, life: 0 }
    }
    const port = held?.[0] ?? (external === 0 ? internal : external) + this.shift
    this.ways.set(port, { internal, nonce })
    return { port, life: this.lifetime_s ?? life_s }
  }

  private udp(host: string, port: number, bytes: Uint8Array): Uint8Array | null {
    assert(host === this.gateway && port === router_port, 'only the router is asked')
    assert(bytes.length >= 2, 'a router is asked something')
    if (this.silent) return null
    if (bytes[0] === 2) return this.kinds.includes('pcp') ? this.pcp(bytes) : null
    if (bytes[0] !== 0 || !this.kinds.includes('nat-pmp')) return null
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (bytes[1] === 0) {
      this.asked.push('nat-pmp address')
      return new Uint8Array([0, 128, 0, 0, 0, 0, 0, 1, ...this.address.split('.').map(Number)])
    }
    this.asked.push(`nat-pmp ${view.getUint16(4)} ${view.getUint32(8)}`)
    const given = this.give(view.getUint16(4), view.getUint16(6), view.getUint32(8), '')!
    const answer = new Uint8Array(16)
    const out = new DataView(answer.buffer)
    answer[1] = 129
    out.setUint16(8, view.getUint16(4))
    out.setUint16(10, given.port)
    out.setUint32(12, given.life)
    return answer
  }

  private pcp(bytes: Uint8Array): Uint8Array {
    assert(bytes[0] === 2, 'PCP is asked in its second version')
    const answer = new Uint8Array(bytes)
    answer[1] = bytes[1]! | 128
    if (bytes[1] === 0) {
      assert(bytes.length === 24, 'an announce is a head alone')
      this.asked.push('pcp announce')
      return answer
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    const nonce = [...bytes.subarray(24, 36)].join(',')
    this.asked.push(`pcp ${view.getUint16(40)} ${view.getUint32(4)}`)
    const given = this.give(view.getUint16(40), view.getUint16(42), view.getUint32(4), nonce)
    const out = new DataView(answer.buffer)
    // NOT_AUTHORIZED, as RFC 6887 has it for a way asked of by another word.
    if (given === null) answer[3] = 2
    out.setUint32(4, given?.life ?? 0)
    out.setUint16(42, given?.port ?? 0)
    answer.set([0xff, 0xff, ...this.address.split('.').map(Number)], 54)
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
    const plainly = (init.headers as Record<string, string>)['accept-encoding'] === 'identity'
    assert(plainly, 'a router is asked to say it plainly')
    if (this.silent || !this.kinds.includes('upnp')) throw new TypeError('no one there')
    const said = this.said(init)
    if (this.unheard) throw new TypeError('the answer was lost')
    return said
  }

  private said(init: RequestInit): Response {
    assert(init.method === 'GET' || init.method === 'POST', 'read, or given an order')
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
      // As UPnP does: giving back what is not there is refused.
      if (this.ways.delete(external)) return new Response('<x/>')
      return new Response('<errorCode>714</errorCode>', { status: 500 })
    }
    this.asked.push(`upnp ${field('NewInternalPort')} ${field('NewLeaseDuration')}`)
    // As UPnP does: the port asked for, or a refusal.
    const others = this.ways.get(external)?.nonce === 'another'
    if (this.shift !== 0 || others || field('NewInternalClient') !== this.local) {
      return new Response('<errorCode>718</errorCode>', { status: 500 })
    }
    this.ways.set(external, { internal: Number(field('NewInternalPort')), nonce: '' })
    return new Response('<ok/>')
  }
}
