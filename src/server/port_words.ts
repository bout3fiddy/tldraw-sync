// The words a computer and its home router say to each other when the computer asks for a way
// in from outside: one UDP port of the router's, sent on to the computer for a while. Three
// ways of asking are in use, and a router speaks some or none: PCP (RFC 6887), NAT-PMP (RFC
// 6886), and UPnP's WANIPConnection. Here each is only made and read, so each can be tested
// against bytes: who is asked, and when, is port_map.ts. Everything read is untrusted, as
// anything on the home network can answer: what does not parse is null, and used for nothing.

import { assert } from '../shared/assert'

export const router_port = 5351

export type Mapped = {
  // The router's port, and for how long it leads to the computer.
  readonly port: number
  readonly lifetime_s: number
  // The router's own address outside, where it says it. NAT-PMP says it in another answer.
  readonly address: string | null
}

const port_ok = (port: number) => Number.isInteger(port) && port > 0 && port <= 0xffff

// An IPv4 address of the internet at large: one a device anywhere could send to. A router
// that sits behind another, or behind its provider's shared address, has none.
export function address_public(address: string): boolean {
  assert(typeof address === 'string', 'an address is text')
  const parts = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address)?.slice(1).map(Number)
  if (parts === undefined || parts.some((part) => part > 255)) return false
  const [a, b] = parts as [number, number, number, number]
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false
  if (a === 100 && b >= 64 && b <= 127) return false
  if (a === 169 && b === 254) return false
  if (a === 172 && b >= 16 && b <= 31) return false
  if (a === 192 && (b === 168 || (b === 0 && parts[2]! <= 2))) return false
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && parts[2] === 100))) return false
  return !(a === 203 && b === 0 && parts[2] === 113)
}

function address_bytes(address: string): Uint8Array {
  const parts = address.split('.').map(Number)
  assert(parts.length === 4, 'an IPv4 address has four parts')
  assert(parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255), 'each a byte')
  return new Uint8Array(parts)
}

// NAT-PMP. Where the router is seen from outside: asked with two bytes, answered with twelve.
export const pmp_address_ask = (): Uint8Array => new Uint8Array([0, 0])

export function pmp_address_read(bytes: Uint8Array): string | null {
  assert(bytes instanceof Uint8Array, 'an answer is bytes')
  if (bytes.length !== 12 || bytes[0] !== 0 || bytes[1] !== 128) return null
  if (bytes[2] !== 0 || bytes[3] !== 0) return null
  return [...bytes.subarray(8, 12)].join('.')
}

// A UDP port asked for, for `lifetime_s`: none, to give it back.
export function pmp_map_ask(internal: number, external: number, lifetime_s: number): Uint8Array {
  assert(port_ok(internal), 'the computer has a port to be reached at')
  assert(external === 0 || port_ok(external), 'a port of the router is asked for, or any')
  assert(Number.isInteger(lifetime_s) && lifetime_s >= 0, 'a lifetime is whole seconds')
  const bytes = new Uint8Array(12)
  const view = new DataView(bytes.buffer)
  bytes[1] = 1
  view.setUint16(4, internal)
  view.setUint16(6, external)
  view.setUint32(8, lifetime_s)
  return bytes
}

export function pmp_map_read(bytes: Uint8Array, internal: number): Mapped | null {
  assert(port_ok(internal), 'an answer is read for the port asked of')
  assert(bytes instanceof Uint8Array, 'an answer is bytes')
  if (bytes.length !== 16 || bytes[0] !== 0 || bytes[1] !== 129) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (view.getUint16(2) !== 0 || view.getUint16(8) !== internal) return null
  const port = view.getUint16(10)
  const lifetime_s = view.getUint32(12)
  // A port given back is answered with none, for no time.
  if (lifetime_s > 0 && !port_ok(port)) return null
  return { port, lifetime_s, address: null }
}

// PCP. Whether the router speaks it, asked with a request that maps nothing (ANNOUNCE).
export function pcp_announce_ask(local: string): Uint8Array {
  const bytes = new Uint8Array(24)
  bytes[0] = 2
  bytes.set([0xff, 0xff], 18)
  bytes.set(address_bytes(local), 20)
  assert(bytes[1] === 0 && bytes.length === 24, 'an announce is a head alone, of opcode none')
  return bytes
}

export function pcp_announce_read(bytes: Uint8Array): true | null {
  assert(bytes instanceof Uint8Array, 'an answer is bytes')
  if (bytes.length < 24 || bytes.length > 1100) return null
  return bytes[0] === 2 && bytes[1] === 128 && bytes[3] === 0 ? true : null
}

// One request maps a port: who asks, a nonce the answer must carry back, and the port.
export function pcp_map_ask(
  local: string,
  nonce: Uint8Array,
  internal: number,
  external: number,
  lifetime_s: number,
): Uint8Array {
  assert(nonce.length === 12, 'a nonce is twelve bytes')
  assert(port_ok(internal) && (external === 0 || port_ok(external)), 'ports are ports')
  assert(Number.isInteger(lifetime_s) && lifetime_s >= 0, 'a lifetime is whole seconds')
  assert(address_bytes(local).length === 4, 'the asker has an IPv4 address')
  const bytes = new Uint8Array(60)
  const view = new DataView(bytes.buffer)
  bytes[0] = 2
  bytes[1] = 1
  view.setUint32(4, lifetime_s)
  // The asker, as an IPv4 address written the IPv6 way.
  bytes.set([0xff, 0xff], 18)
  bytes.set(address_bytes(local), 20)
  bytes.set(nonce, 24)
  bytes[36] = 17
  view.setUint16(40, internal)
  view.setUint16(42, external)
  // Any address of the router's outside: all zeroes, the IPv4 way.
  bytes.set([0xff, 0xff], 54)
  return bytes
}

export function pcp_map_read(
  bytes: Uint8Array,
  nonce: Uint8Array,
  internal: number,
): Mapped | null {
  assert(nonce.length === 12, 'a nonce is twelve bytes')
  assert(port_ok(internal), 'an answer is read for the port asked of')
  if (bytes.length < 60 || bytes.length > 1100 || bytes[0] !== 2 || bytes[1] !== 129) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes[3] !== 0 || bytes[36] !== 17 || view.getUint16(40) !== internal) return null
  if (!nonce.every((byte, at) => bytes[24 + at] === byte)) return null
  const lifetime_s = view.getUint32(4)
  const port = view.getUint16(42)
  if (lifetime_s > 0 && !port_ok(port)) return null
  // Only an IPv4 address written the IPv6 way is one this computer asked for.
  const mapped = bytes.subarray(44, 56).every((byte, at) => byte === (at >= 10 ? 0xff : 0))
  const address = mapped ? [...bytes.subarray(56, 60)].join('.') : null
  return { port, lifetime_s, address }
}

// UPnP. Who on the home network is a router that maps ports: asked of everyone at once.
export const upnp_services = [
  'urn:schemas-upnp-org:service:WANIPConnection:2',
  'urn:schemas-upnp-org:service:WANIPConnection:1',
  'urn:schemas-upnp-org:service:WANPPPConnection:1',
] as const

export function upnp_search(service: string): Uint8Array {
  assert(upnp_services.some((one) => one === service), 'a service this computer knows')
  assert(!/[\r\n]/.test(service), 'a service is named on one line')
  const lines = [
    'M-SEARCH * HTTP/1.1',
    'HOST: 239.255.255.250:1900',
    'MAN: "ssdp:discover"',
    'MX: 1',
    `ST: ${service}`,
  ]
  return new TextEncoder().encode(`${lines.join('\r\n')}\r\n\r\n`)
}

// Where an answer says the router describes itself: only at `gateway`, the router this
// computer's own traffic leaves by. Anything on the network can answer a search, and one that
// names another place is not believed.
export function upnp_found(answer: string, gateway: string): URL | null {
  assert(typeof answer === 'string' && typeof gateway === 'string', 'an answer and a router')
  if (answer.length > 4096 || !/^HTTP\/1\.[01] 200\b/.test(answer)) return null
  const location = /^location:[ \t]*(\S+)[ \t]*$/im.exec(answer)?.[1]
  if (location === undefined || !URL.canParse(location)) return null
  const url = new URL(location)
  // Where a router describes itself is a plain place: one that asks something of the router
  // by its address alone is not fetched, as anything at home may send an answer in its name.
  if (url.search !== '' || url.hash !== '') return null
  if (url.username !== '' || url.password !== '') return null
  return url.protocol === 'http:' && url.hostname === gateway ? url : null
}

// Where the router takes its orders, from how it describes itself: the first service of a
// kind this computer knows. Its address is kept to the router's own.
export function upnp_control(description: string, from: URL): { url: URL; service: string } | null {
  assert(from.protocol === 'http:', 'a router describes itself over plain http, at home')
  assert(typeof description === 'string', 'a description is text')
  if (description.length > 512 * 1024) return null
  for (const block of description.split(/<service>/i).slice(1)) {
    const service = /<serviceType>\s*([^<\s]+)\s*<\/serviceType>/i.exec(block)?.[1]
    const path = /<controlURL>\s*([^<\s]+)\s*<\/controlURL>/i.exec(block)?.[1]
    if (service === undefined || path === undefined) continue
    if (!upnp_services.some((one) => one === service) || !URL.canParse(path, from)) continue
    const url = new URL(path, from)
    if (url.href.length > 2048) continue
    if (url.protocol === 'http:' && url.host === from.host) return { url, service }
  }
  return null
}

export type UpnpAction = 'AddPortMapping' | 'DeletePortMapping' | 'GetExternalIPAddress'

// An order for the router, as its kind of service takes one.
export function upnp_order(
  service: string,
  action: UpnpAction,
  values: Readonly<Record<string, string | number>>,
): { headers: Record<string, string>; body: string } {
  assert(upnp_services.some((one) => one === service), 'a service this computer knows')
  const fields = Object.entries(values).map(([name, value]) => {
    assert(/^New[A-Za-z]+$/.test(name), 'a field as the service names it')
    assert(/^[A-Za-z0-9 .:-]*$/.test(String(value)), 'a value that needs no escaping')
    return `<${name}>${value}</${name}>`
  })
  const body =
    '<?xml version="1.0"?>' +
    '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"' +
    ' s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>' +
    `<u:${action} xmlns:u="${service}">${fields.join('')}</u:${action}>` +
    '</s:Body></s:Envelope>'
  const headers = {
    'content-type': 'text/xml; charset="utf-8"',
    soapaction: `"${service}#${action}"`,
  }
  return { headers, body }
}

// The router's address outside, from its answer to GetExternalIPAddress.
export function upnp_address_read(answer: string): string | null {
  assert(typeof answer === 'string', 'an answer is text')
  if (answer.length > 64 * 1024) return null
  const said = /<NewExternalIPAddress>\s*([0-9.]{7,15})\s*<\/NewExternalIPAddress>/i.exec(answer)
  const parts = said?.[1]?.split('.').map(Number) ?? []
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part > 255)) return null
  // Said again plainly: a router may write its numbers in ways another reader takes otherwise.
  return parts.join('.')
}
