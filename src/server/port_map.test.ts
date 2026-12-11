// A way in asked of a home router the test holds (port_router_fixture.ts): by each of the
// three ways a router may speak, and through what a router, or anything else at home, may do.

import { expect, test } from 'bun:test'
import { PortMap, look_rest_ms, way_lifetime_s } from './port_map'
import { Router, type Kind } from './port_router_fixture'
import {
  address_public,
  pcp_map_ask,
  pcp_map_read,
  pmp_address_read,
  pmp_map_read,
  upnp_address_read,
  upnp_control,
  upnp_found,
  upnp_order,
  upnp_services,
} from './port_words'

for (const kind of ['pcp', 'nat-pmp', 'upnp'] as Kind[]) {
  test(`${kind}: a way is opened for a meeting, kept while it lives, and given back`, async () => {
    const router = new Router([kind])
    const said: string[] = []
    const map = new PortMap(router.deps(said))
    expect(map.address()).toBeNull()
    expect(await map.open(50_000)).toBeNull()

    await map.look()
    expect(map.address()).toBe('8.8.4.4')
    expect(said).toEqual([`way in: the router gives one (${kind})`])
    // Looking opened nothing that is still open.
    expect(router.ways.size).toBe(0)

    const way = await map.open(50_000)
    expect(way).toMatchObject({ address: '8.8.4.4', port: 50_000, internal: 50_000 })
    expect([...router.ways]).toEqual([[50_000, 50_000]])

    // Before half its life nothing is asked; after it, the same way is asked for again.
    const asked = router.asked.length
    expect(await map.renew(way!)).toBe(true)
    expect(router.asked.length).toBe(asked)
    router.now_ms += (way_lifetime_s / 2) * 1000 + 1
    expect(await map.renew(way!)).toBe(true)
    expect(router.asked.length).toBe(asked + 1)
    expect([...router.ways]).toEqual([[50_000, 50_000]])

    await map.close(way!)
    expect(router.ways.size).toBe(0)
  })
}

test('the first way a router speaks is the one used: PCP, then NAT-PMP, then UPnP', async () => {
  for (const [kinds, by] of [
    [['upnp', 'nat-pmp', 'pcp'], 'pcp'],
    [['upnp', 'nat-pmp'], 'nat-pmp'],
    [['upnp'], 'upnp'],
  ] as [Kind[], Kind][]) {
    const said: string[] = []
    await new PortMap(new Router(kinds).deps(said)).look()
    expect(said).toEqual([`way in: the router gives one (${by})`])
  }
})

test('a router with no address of its own outside is of no use, and is said to be', async () => {
  for (const address of ['192.168.0.2', '10.4.4.4', '100.64.9.9', '172.20.1.1', '0.0.0.0']) {
    const router = new Router(['nat-pmp'])
    router.address = address
    const said: string[] = []
    const map = new PortMap(router.deps(said))
    await map.look()
    expect(map.address()).toBeNull()
    expect(await map.open(50_000)).toBeNull()
    expect(router.ways.size).toBe(0)
    expect(said).toEqual(['way in: the router has no address of its own outside (nat-pmp)'])
  }
})

test('a home with no such router is asked once, then left alone for a while', async () => {
  const router = new Router([])
  const map = new PortMap(router.deps())
  let searches = 0
  const deps = router.deps()
  const counted = new PortMap({
    ...deps,
    search: (gateway, bytes, wait_ms) => {
      searches += 1
      return deps.search(gateway, bytes, wait_ms)
    },
  })
  await Promise.all([counted.look(), counted.look(), counted.look()])
  expect(searches).toBe(upnp_services.length)
  await counted.look()
  expect(searches).toBe(upnp_services.length)
  router.now_ms += look_rest_ms
  await counted.look()
  expect(searches).toBe(2 * upnp_services.length)
  expect(await map.open(50_000)).toBeNull()
})

test('a router that gives another port than asked is taken at its word, where it may', async () => {
  for (const kind of ['pcp', 'nat-pmp'] as Kind[]) {
    const router = new Router([kind])
    const map = new PortMap(router.deps())
    await map.look()
    router.shift = 7
    const way = await map.open(50_000)
    expect(way).toMatchObject({ port: 50_007, internal: 50_000 })
    // Asked again for the port it gave, it gives yet another: the way is not the one held.
    router.now_ms += way_lifetime_s * 1000
    expect(await map.renew(way!)).toBe(false)
  }
  // UPnP gives the port asked for or none.
  const router = new Router(['upnp'])
  const map = new PortMap(router.deps())
  await map.look()
  router.shift = 7
  expect(await map.open(50_000)).toBeNull()
  expect(router.ways.size).toBe(0)
})

test('a router gone silent, or changed for another, gives no way', async () => {
  const router = new Router(['nat-pmp'])
  const map = new PortMap(router.deps())
  await map.look()
  const way = await map.open(50_000)
  expect(way).not.toBeNull()

  router.silent = true
  expect(await map.open(50_001)).toBeNull()
  expect(map.address()).toBeNull()
  router.now_ms += way_lifetime_s * 1000
  expect(await map.renew(way!)).toBe(false)

  // Another router, at another address outside: the old way is not this one's to renew.
  router.silent = false
  router.address = '9.9.9.9'
  router.now_ms += look_rest_ms
  await map.look()
  expect(map.address()).toBe('9.9.9.9')
  expect(await map.renew(way!)).toBe(false)
  const asked = router.asked.length
  await map.close(way!)
  expect(router.asked.length).toBe(asked)
})

test('a router that says another address when asked for a way is trusted for neither', async () => {
  const router = new Router(['pcp'])
  const map = new PortMap(router.deps())
  await map.look()
  router.address = '9.9.9.9'
  expect(await map.open(50_000)).toBeNull()
})

test('a short life given is renewed in half of it; none given is no way', async () => {
  const router = new Router(['nat-pmp'])
  const map = new PortMap(router.deps())
  await map.look()
  router.lifetime_s = 120
  const way = await map.open(50_000)
  expect(way!.renew_at_ms).toBe(router.now_ms + 60_000)
  router.lifetime_s = 0
  expect(await map.open(50_001)).toBeNull()
})

test('anything else at home that answers a search is not believed', async () => {
  const router = new Router(['upnp'])
  const elsewhere = (location: string) => `HTTP/1.1 200 OK\r\nLOCATION: ${location}\r\n\r\n`
  router.strangers.push(
    elsewhere('http://192.168.1.66:5000/root.xml'),
    elsewhere('http://evil.example/root.xml'),
    elsewhere('https://192.168.1.1/root.xml'),
    elsewhere('file:///etc/passwd'),
    'HTTP/1.1 404 Not Found\r\nLOCATION: http://192.168.1.1/x\r\n\r\n',
    'x'.repeat(5000),
  )
  const deps = router.deps()
  const read: string[] = []
  const map = new PortMap({
    ...deps,
    fetch: (url, init) => {
      read.push(new URL(url).host)
      return deps.fetch(url, init)
    },
  })
  await map.look()
  expect(map.address()).toBe('8.8.4.4')
  expect([...new Set(read)]).toEqual(['192.168.1.1:5000'])
})

test('what a router says is read by its form, or not at all', () => {
  expect(pmp_address_read(new Uint8Array([0, 128, 0, 0, 0, 0, 0, 1, 8, 8, 4, 4]))).toBe('8.8.4.4')
  // A failure said, another answer, a short one.
  expect(pmp_address_read(new Uint8Array([0, 128, 0, 3, 0, 0, 0, 1, 8, 8, 4, 4]))).toBeNull()
  expect(pmp_address_read(new Uint8Array([0, 129, 0, 0, 0, 0, 0, 1, 8, 8, 4, 4]))).toBeNull()
  expect(pmp_address_read(new Uint8Array(11))).toBeNull()

  const mapped = new Uint8Array(16)
  mapped[1] = 129
  new DataView(mapped.buffer).setUint16(8, 50_000)
  new DataView(mapped.buffer).setUint16(10, 50_001)
  new DataView(mapped.buffer).setUint32(12, 600)
  expect(pmp_map_read(mapped, 50_000)).toEqual({ port: 50_001, lifetime_s: 600, address: null })
  // For another port than was asked of; a way with no port.
  expect(pmp_map_read(mapped, 50_002)).toBeNull()
  new DataView(mapped.buffer).setUint16(10, 0)
  expect(pmp_map_read(mapped, 50_000)).toBeNull()

  const nonce = new Uint8Array(12).fill(7)
  const answer = pcp_map_ask('192.168.1.20', nonce, 50_000, 50_000, 600)
  expect(answer.length).toBe(60)
  expect(pcp_map_read(answer, nonce, 50_000)).toBeNull()
  answer[1] = 129
  answer.set([8, 8, 4, 4], 56)
  expect(pcp_map_read(answer, nonce, 50_000)).toEqual({
    port: 50_000, lifetime_s: 600, address: '8.8.4.4',
  })
  // Another's nonce, a refusal, another port.
  expect(pcp_map_read(answer, new Uint8Array(12).fill(8), 50_000)).toBeNull()
  expect(pcp_map_read(answer, nonce, 50_001)).toBeNull()
  answer[3] = 2
  expect(pcp_map_read(answer, nonce, 50_000)).toBeNull()
})

test('an address is of use only when anyone could send to it', () => {
  const some = ['8.8.4.4', '1.1.1.1', '172.15.0.1', '172.32.0.1', '100.63.0.1', '11.0.0.1']
  for (const address of some) {
    expect(address_public(address)).toBe(true)
  }
  const none = [
    '10.0.0.1', '172.16.0.1', '172.31.255.1', '192.168.1.1', '100.64.0.1', '100.127.0.1',
    '127.0.0.1', '169.254.1.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '192.0.2.1',
    '198.51.100.1', '203.0.113.1', '198.18.0.1', '1.2.3', '1.2.3.4.5', '256.1.1.1', 'a.b.c.d', '',
    '::1',
  ]
  for (const address of none) expect(address_public(address)).toBe(false)
})

test('a router describes itself, and takes orders, only at its own address', () => {
  const gateway = '192.168.1.1'
  const answer = `HTTP/1.1 200 OK\r\nLocation: http://${gateway}:80/d.xml\r\n\r\n`
  const from = upnp_found(answer, gateway)
  expect(from?.href).toBe(`http://${gateway}/d.xml`)
  const service = (kind: string, control: string) =>
    `<service><serviceType>${kind}</serviceType><controlURL>${control}</controlURL></service>`
  const wan = upnp_services[1]
  expect(upnp_control(service(wan, '/ctl'), from!)?.url.href).toBe(`http://${gateway}/ctl`)
  // Another kind of service; orders sent elsewhere; a description past all bounds.
  expect(upnp_control(service('urn:other:service:Layer3Forwarding:1', '/ctl'), from!)).toBeNull()
  expect(upnp_control(service(wan, 'http://192.168.1.66/ctl'), from!)).toBeNull()
  expect(upnp_control(service(wan, `http://${gateway}:81/ctl`), from!)).toBeNull()
  expect(upnp_control(service(wan, '/ctl') + ' '.repeat(600_000), from!)).toBeNull()
  // The first of a kind known is taken, past one that is not.
  const both = service('urn:other:service:X:1', '/no') + service(wan, '/yes')
  expect(upnp_control(both, from!)?.url.pathname).toBe('/yes')

  const order = upnp_order(wan, 'AddPortMapping', { NewExternalPort: 50_000, NewProtocol: 'UDP' })
  expect(order.headers.soapaction).toBe(`"${wan}#AddPortMapping"`)
  expect(order.body).toContain('<NewExternalPort>50000</NewExternalPort>')
  expect(() => upnp_order(wan, 'AddPortMapping', { NewRemoteHost: '<x>' })).toThrow()

  const said = '<NewExternalIPAddress>8.8.4.4</NewExternalIPAddress>'
  expect(upnp_address_read(said)).toBe('8.8.4.4')
  expect(upnp_address_read('<NewExternalIPAddress>evil.example</NewExternalIPAddress>')).toBeNull()
})
