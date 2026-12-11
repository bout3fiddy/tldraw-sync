// The home road, as an attacker and as the handshake server's own page would take it: a real
// listener for the handshake server's side and one for the computer's own name, addressed over
// loopback with the Host a device at home would send. A ticket must open the computer to the
// handshake server's page at home, and to nothing and no one else.

import fs from 'node:fs'
import { beforeEach, expect, test } from 'bun:test'
import { path_projects_delete, path_sessions_delete } from '../shared/constants'
import { time_real } from '../shared/time'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { Devices } from './devices'
import { road_header, road_ticket_mint, road_tickets_forget, road_token } from './home_road'
import { server_start } from './http'
import { agents_serve } from './http_agents'
import { test_pair } from './own_https_fixture'
import { pairing_create } from './pairing'

const handshake = 'https://a2b3c4d5e6f7g8h9j2k3m4n5p6.tldraw-sync.com'
const own = 'https://k7m2p4q6r8s2.tldraw-sync.com:50443'
const own_host = new URL(own).host
const entry_page = new Uint8Array(fs.readFileSync(`${import.meta.dir}/../../index.html`))
const tls = test_pair('k7m2p4q6r8s2.tldraw-sync.com')
let devices = Devices.open(new SimulatedDisk())

beforeEach(() => {
  devices = Devices.open(new SimulatedDisk())
  agents_serve(devices)
  road_tickets_forget()
})

// One computer: its handshake server's listener, the https listener a device at home reaches by
// name, and its plain one. `linked` is whether its connection to the handshake server is up.
type Origins = { own?: string | null; handshake?: string | null; linked?: boolean }

async function computer(origins: Origins = {}) {
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const linked = registry.link('test-owner')

  if (linked.kind !== 'created') throw new Error('Could not create the disposable board.')

  const shared = {
    registry,
    hostname: '127.0.0.1',
    tailnet_address: async () => null,
    port: 0,
    pairing: pairing_create('mac.local', 50041),
    machine_key: '01'.repeat(32),
    canvas_license: 'tldraw-2026-test/WyJrZXkiXQ.c2ln',
    own_origin: () => (origins.own === undefined ? own : origins.own),
    handshake_origin: () => (origins.linked === false ? null : shared.handshake_name()),
    handshake_name: () => (origins.handshake === undefined ? handshake : origins.handshake),
    static_files: new Map([['/index.html', { bytes: entry_page, type: 'text/html' }]]),
    on_fatal: (error: Error) => {
      throw error
    },
  }
  const by_handshake = await server_start({ ...shared, relay_origin: handshake })
  const at_home = await server_start({ ...shared, tls })
  const plainly = await server_start(shared)
  const call = (at: string) => (route: string, init: RequestInit = {}) =>
    fetch(`${at}${route}`, { ...init, tls: { rejectUnauthorized: false } } as RequestInit)
  return {
    id: linked.session.id,
    generation: registry.generation,
    handshake: call(`http://127.0.0.1:${by_handshake.port}`),
    home: call(`https://127.0.0.1:${at_home.port}`),
    plain: call(`http://127.0.0.1:${plainly.port}`),
    close() {
      by_handshake.stop(true)
      at_home.stop(true)
      plainly.stop(true)
      registry.destroy()
    },
  }
}

function paired(): string {
  const token = devices.pair(devices.code(Date.now()), Date.now())
  if (token === null) throw new Error('Could not pair.')
  return token
}

const by_cookie = (token: string) => ({ cookie: `__Host-tldraw-sync-device=${token}` })
const from_handshake = (ticket: string) => ({
  host: own_host,
  origin: handshake,
  [road_header]: ticket,
})

async function ticket_asked(board: Awaited<ReturnType<typeof computer>>, token: string) {
  const answer = await board.handshake('/api/road', { headers: by_cookie(token) })
  expect(answer.status).toBe(200)
  expect(answer.headers.get('cache-control')).toBe('no-store')
  const said = (await answer.json()) as { home: string | null; ticket: string | null }
  expect(said.home).toBe(own)
  expect(said.ticket).toMatch(/^[0-9a-f]{64}$/)
  expect(said.ticket).not.toBe(token)
  return said.ticket!
}

async function refused(response: Response, code: string) {
  expect(response.status).toBe(403)
  expect(response.headers.get('access-control-allow-origin')).toBeNull()
  expect(JSON.parse(await response.text()).code).toBe(code)
}

test('a paired device is given a ticket through the handshake server, no one else is', async () => {
  const board = await computer()

  try {
    const token = paired()
    await ticket_asked(board, token)

    await refused(await board.handshake('/api/road'), 'unpaired')
    const unpaired = await board.handshake('/api/road', { headers: by_cookie('0'.repeat(64)) })
    await refused(unpaired, 'unpaired')

    // At the computer's own address there is no road to give, paired or not.
    const here = await board.home('/api/road', {
      headers: { host: own_host, cookie: `tldraw-sync-device=${token}` },
    })
    expect(await here.json()).toEqual({ home: null, ticket: null })
    await refused(await board.home('/api/road', { headers: { host: own_host } }), 'unpaired')

    const written = await board.handshake('/api/road', {
      method: 'POST',
      headers: { ...by_cookie(token), origin: handshake },
    })
    expect(written.status).toBe(405)
  } finally {
    board.close()
  }
})

test('a computer with no name or no handshake server gives no ticket', async () => {
  for (const origins of [{ own: null }, { handshake: null }]) {
    const board = await computer(origins)

    try {
      const token = paired()
      const answer = await board.handshake('/api/road', { headers: by_cookie(token) })
      const said = (await answer.json()) as { home: string | null; ticket: string | null }

      if (origins.own === null) expect(said).toEqual({ home: null, ticket: null })

      // A ticket minted all the same opens nothing where the two addresses are not both known.
      const ticket = said.ticket ?? road_ticket_mint(token, Date.now())
      const read = await board.home(`/api/status?session=${board.id}`, {
        headers: from_handshake(ticket),
      })
      await refused(read, 'unpaired')
      expect(read.headers.get('access-control-allow-origin')).toBeNull()
    } finally {
      board.close()
    }
  }
})

test("the handshake server's page reads and writes at home with its ticket", async () => {
  const board = await computer()

  try {
    const ticket = await ticket_asked(board, paired())

    const status = `/api/status?session=${board.id}`
    const read = await board.home(status, { headers: from_handshake(ticket) })
    expect(read.status).toBe(200)
    expect(read.headers.get('access-control-allow-origin')).toBe(handshake)
    const exposed = (read.headers.get('access-control-expose-headers') ?? '').toLowerCase()
    expect(exposed).toContain('content-range')
    expect(exposed).toContain('accept-ranges')
    expect(read.headers.get('vary')).toContain('origin')
    expect(read.headers.get('set-cookie')).toBeNull()
    expect(((await read.json()) as { session?: string }).session).toBeDefined()

    // The check a page makes that the road is open: the same route, which mints nothing here.
    const probe = await board.home('/api/road', { headers: from_handshake(ticket) })
    expect(probe.status).toBe(200)
    expect(await probe.json()).toEqual({ home: null, ticket: null })

    // A write is let in as the handshake server's page's own: whatever the route makes of an empty
    // event, it is not turned away at the gate.
    const written = await board.home(`/api/whiteboard/event/v2?session=${board.id}`, {
      method: 'POST',
      headers: { ...from_handshake(ticket), 'content-type': 'application/json' },
      body: '{}',
    })
    expect(written.status).not.toBe(403)
    expect(written.headers.get('access-control-allow-origin')).toBe(handshake)
  } finally {
    board.close()
  }
})

// The iPad at home sends its writes from the handshake server's page to this computer's own
// name: two addresses under tldraw-sync.com, which WebKit calls the same site. A delete, which
// refuses another site's page, is still the handshake server's page's own once its ticket is read.
test("the handshake server's page deletes a board and a project at home", async () => {
  const board = await computer()

  try {
    const ticket = await ticket_asked(board, paired())
    const sent = (body: object) => ({
      method: 'POST',
      headers: {
        ...from_handshake(ticket),
        'content-type': 'application/json',
        'sec-fetch-site': 'same-site',
        'sec-fetch-mode': 'cors',
      },
      body: JSON.stringify(body),
    })

    const project = await board.home(path_projects_delete, sent({ project: '0000000000000000' }))
    expect(project.status).not.toBe(403)

    const deleted = await board.home(path_sessions_delete, sent({ session: board.id, name: null }))
    expect(deleted.status).toBe(200)
    expect(await deleted.json()).toEqual({ deleted: board.id })
  } finally {
    board.close()
  }
})

test('the browser is told the handshake server may ask, and no other page may', async () => {
  const board = await computer()

  try {
    const asks = { 'access-control-request-method': 'POST' }
    const wanted = 'content-type,x-board-road,x-board-generation'
    const allowed = await board.home('/api/whiteboard/chat', {
      method: 'OPTIONS',
      headers: {
        host: own_host,
        origin: handshake,
        ...asks,
        'access-control-request-headers': wanted,
      },
    })
    expect(allowed.status).toBe(204)
    expect(allowed.headers.get('access-control-allow-origin')).toBe(handshake)
    expect(allowed.headers.get('access-control-allow-headers')).toBe(wanted)
    expect(allowed.headers.get('access-control-allow-methods')).toContain('POST')
    expect(allowed.headers.get('access-control-allow-private-network')).toBe('true')
    expect(allowed.headers.get('access-control-allow-credentials')).toBeNull()

    const strange = await board.home('/api/whiteboard/chat', {
      method: 'OPTIONS',
      headers: {
        host: own_host,
        origin: handshake,
        ...asks,
        'access-control-request-headers': 'a;b',
      },
    })
    expect(strange.status).toBe(204)
    expect(strange.headers.get('access-control-allow-headers') ?? '').toBe('')

    const other_handshake = handshake.replace('a2b3', 'z9z9')
    for (const headers of [
      { host: own_host, origin: other_handshake, ...asks },
      { host: own_host, origin: 'https://evil.example', ...asks },
      { host: own_host, origin: own.replace(':50443', ''), ...asks },
      { host: '192.168.1.20:50443', origin: handshake, ...asks },
      { host: own_host, ...asks },
    ]) {
      const answer = await board.home('/api/whiteboard/chat', { method: 'OPTIONS', headers })
      expect(answer.status).toBe(403)
      expect(answer.headers.get('access-control-allow-origin')).toBeNull()
    }

    // Asked at the handshake server's own listener, it is no question for the home road.
    const at_handshake = await board.handshake('/api/whiteboard/chat', {
      method: 'OPTIONS',
      headers: { origin: handshake, ...asks },
    })
    expect(at_handshake.headers.get('access-control-allow-origin')).toBeNull()
  } finally {
    board.close()
  }
})

test('a ticket opens nothing from another page, at another address, or misplaced', async () => {
  const board = await computer()

  try {
    const token = paired()
    const ticket = await ticket_asked(board, token)
    const status = `/api/status?session=${board.id}`
    const good = from_handshake(ticket)

    for (const headers of [
      { ...good, origin: 'https://evil.example' },
      { ...good, origin: handshake.replace('a2b3', 'z9z9') },
      { ...good, origin: `${handshake}.evil.example` },
      { ...good, host: '192.168.1.20:50443' },
      { ...good, host: new URL(own).hostname },
      { host: own_host, origin: handshake },
      { host: own_host, [road_header]: ticket },
    ] as Record<string, string>[]) {
      await refused(await board.home(status, { headers }), 'unpaired')
    }

    // The handshake server's own page with a ticket that opens nothing is told so, in words it may
    // read, and takes the handshake server instead.
    for (const shown of ['0'.repeat(64), token, `${ticket}0`, '']) {
      const closed = await board.home(status, { headers: { ...good, [road_header]: shown } })
      expect(closed.status).toBe(403)
      expect(closed.headers.get('access-control-allow-origin')).toBe(handshake)
      expect(JSON.parse(await closed.text()).code).toBe('road_closed')
    }

    // In an address a ticket is read only for a live connection.
    const in_address = await board.home(`${status}&road=${ticket}`, {
      headers: { host: own_host, origin: handshake },
    })
    await refused(in_address, 'unpaired')

    // A write is refused as another site's before the device is asked for.
    const write = await board.home(`/api/whiteboard/event/v2?session=${board.id}`, {
      method: 'POST',
      headers: { ...good, origin: 'https://evil.example', 'content-type': 'application/json' },
      body: '{}',
    })
    await refused(write, 'foreign_origin')

    // The plain listener is no end of the road, whatever name the request gives it.
    await refused(await board.plain(status, { headers: good }), 'unpaired')

    // At the handshake server a ticket is no credential: the handshake server's listener reads only
    // its cookie.
    await refused(
      await board.handshake(status, { headers: { origin: handshake, [road_header]: ticket } }),
      'unpaired',
    )
  } finally {
    board.close()
  }
})

test('a live connection at home shows its ticket in its address', async () => {
  const board = await computer()

  try {
    const ticket = await ticket_asked(board, paired())
    const generation = board.generation === null ? '' : `&generation=${board.generation}`
    const sync = `/sync?session=${board.id}&role=draw&sessionId=abc${generation}`
    const live = { host: own_host, origin: handshake, upgrade: 'websocket' }

    // Let in by the gate: only the handshake a fetch cannot make is missing.
    const opened = await board.home(`${sync}&road=${ticket}`, { headers: live })
    expect(opened.status).toBe(400)
    expect(await opened.text()).toContain('Expected a WebSocket connection.')

    await refused(await board.home(sync, { headers: live }), 'foreign_origin')
    await refused(
      await board.home(sync, { headers: { ...live, [road_header]: ticket } }),
      'foreign_origin',
    )
    await refused(
      await board.home(`${sync}&road=${ticket}`, {
        headers: { ...live, origin: 'https://evil.example' },
      }),
      'foreign_origin',
    )
    await refused(
      await board.home(`${sync}&road=${'0'.repeat(64)}`, { headers: live }),
      'foreign_origin',
    )
    await refused(
      await board.plain(`${sync}&road=${ticket}`, { headers: live }),
      'foreign_origin',
    )

    // Only the live connection reads its address: a request that merely says it upgrades, at
    // any other path or by any other method, shows no ticket by it.
    const status = `/api/status?session=${board.id}&road=${ticket}`
    await refused(await board.home(status, { headers: live }), 'foreign_origin')
    await refused(
      await board.home(`${sync}&road=${ticket}`, { method: 'POST', headers: live }),
      'foreign_origin',
    )
    const page = await board.home(`/?road=${ticket}`, { headers: live })
    expect(page.status).toBe(403)
  } finally {
    board.close()
  }
})

test('a ticket dies with its device, and with time', async () => {
  const board = await computer()

  try {
    const token = paired()
    const ticket = await ticket_asked(board, token)
    const status = `/api/status?session=${board.id}`
    expect((await board.home(status, { headers: from_handshake(ticket) })).status).toBe(200)

    devices.forget_all()
    const closed = await board.home(status, { headers: from_handshake(ticket) })
    expect(closed.status).toBe(403)
    expect(JSON.parse(await closed.text()).code).toBe('road_closed')
  } finally {
    board.close()
  }

  const origins = { own, handshake }
  const url = new URL(`${own}/api/status`)
  const now = 1_000_000
  const token = 'ab'.repeat(32)
  const ticket = road_ticket_mint(token, now)
  const asked = new Request(url, { headers: { origin: handshake, [road_header]: ticket } })
  const hours = 3600 * 1000
  expect(road_token(asked, url, origins, now + 11 * hours)).toBe(token)
  expect(road_token(asked, url, origins, now + 12 * hours)).toBeNull()
  expect(road_token(asked, url, origins, now)).toBeNull()
})

test('the tickets kept are bounded, the oldest giving way', () => {
  const origins = { own, handshake }
  const url = new URL(`${own}/api/status`)
  const device = (index: number) => index.toString(16).padStart(64, '0')
  const first = road_ticket_mint(device(0), 1)
  const minted = Array.from({ length: 256 }, (_, index) => road_ticket_mint(device(index + 1), 1))
  const asked = (ticket: string) =>
    new Request(url, { headers: { origin: handshake, [road_header]: ticket } })
  const shown = (ticket: string) => road_token(asked(ticket), url, origins, 2)

  expect(new Set(minted).size).toBe(256)
  expect(shown(first)).toBeNull()
  expect(shown(minted[0]!)).toBe(device(1))
  expect(shown(minted[255]!)).toBe(device(256))
})

test('a ticket is traded for nothing that outlasts it', async () => {
  const board = await computer()

  try {
    const token = paired()
    const ticket = await ticket_asked(board, token)
    const json = { ...from_handshake(ticket), 'content-type': 'application/json' }

    for (const [route, body] of [
      ['/api/devices/pair', '{}'],
      ['/api/devices/cookie', '{}'],
      ['/api/devices/code', '{}'],
      ['/api/devices/name', '{"name":"Mine now"}'],
      ['/api/devices/forget-one', '{"id":"0000000000000000"}'],
      ['/api/devices/forget', '{}'],
    ]) {
      const answer = await board.home(route!, { method: 'POST', headers: json, body })
      expect(answer.status).toBe(403)
      expect(answer.headers.get('access-control-allow-origin')).toBeNull()
      expect(answer.headers.get('set-cookie')).toBeNull()
      const said = await answer.text()
      expect(said).not.toContain(token)
      expect(said).not.toMatch(/"code":"[0-9a-f]{32}"/)
    }

    const listed = await board.home('/api/devices', { headers: from_handshake(ticket) })
    expect(listed.status).toBe(403)
    expect(devices.paired(token)).toBe(true)
    expect(devices.list(null).length).toBe(1)

    // Nor is the page, or a file of the app, served along the road.
    for (const route of [`/s/${board.id}/draw`, '/index.html', '/']) {
      const answer = await board.home(route, { headers: from_handshake(ticket) })
      expect(answer.headers.get('access-control-allow-origin')).toBeNull()
    }
  } finally {
    board.close()
  }
})

test('a device asking for many tickets loses only its own oldest', async () => {
  const origins = { own, handshake }
  const url = new URL(`${own}/api/status`)
  const asked = (ticket: string) =>
    new Request(url, { headers: { origin: handshake, [road_header]: ticket } })
  const shown = (ticket: string) => road_token(asked(ticket), url, origins, 2)
  const [one, other] = ['11'.repeat(32), '22'.repeat(32)]
  const kept = road_ticket_mint(other, 1)
  const many = Array.from({ length: 300 }, () => road_ticket_mint(one, 1))

  expect(shown(kept)).toBe(other)
  expect(many.filter((ticket) => shown(ticket) === one).length).toBe(8)
  expect(shown(many[299]!)).toBe(one)
  expect(shown(many[0]!)).toBeNull()
})

test('the road at home outlasts the link to the handshake server', async () => {
  const board = await computer({ linked: false })

  try {
    const ticket = road_ticket_mint(paired(), Date.now())
    const status = `/api/status?session=${board.id}`
    const read = await board.home(status, { headers: from_handshake(ticket) })
    expect(read.status).toBe(200)
    expect(read.headers.get('access-control-allow-origin')).toBe(handshake)
    const exposed = (read.headers.get('access-control-expose-headers') ?? '').toLowerCase()
    expect(exposed).toContain('content-range')
    expect(exposed).toContain('accept-ranges')
  } finally {
    board.close()
  }
})
