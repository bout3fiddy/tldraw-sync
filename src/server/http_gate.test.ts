// Coming in from elsewhere, as an attacker would: from the home network, and over the handshake
// server. Each case is a request a stranger, another site's page, or a device not paired can make;
// each must see nothing of a board. Method: a real listener, addressed over loopback with the Host
// a visitor from elsewhere would send (or as the handshake server's own listener, which is never
// the Mac).

import fs from 'node:fs'
import net from 'node:net'
import { beforeEach, expect, test } from 'bun:test'
import { time_real } from '../shared/time'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { Devices } from './devices'
import { server_start } from './http'
import { agents_serve } from './http_agents'
import { pairing_create } from './pairing'

const machine_key = '01'.repeat(32)
const handshake = 'https://a2b3c4d5e6f7g8h9j2k3m4n5p6.tldraw-sync.com'
const lan = '192.168.1.20:50041'
const entry_page = new Uint8Array(fs.readFileSync(`${import.meta.dir}/../../index.html`))
const license = 'tldraw-2026-test/WyJrZXkiXQ.c2ln'
let devices = Devices.open(new SimulatedDisk())

beforeEach(() => {
  devices = Devices.open(new SimulatedDisk())
  agents_serve(devices)
})

async function listener(relay_origin?: string) {
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const linked = registry.link('test-owner')

  if (linked.kind !== 'created') throw new Error('Could not create the disposable board.')

  const server = await server_start({
    registry,
    hostname: '127.0.0.1',
    tailnet_address: async () => null,
    port: 0,
    pairing: pairing_create('mac.local', 50041),
    machine_key,
    canvas_license: license,
    ...(relay_origin ? { relay_origin } : {}),
    static_files: new Map([
      ['/index.html', { bytes: entry_page, type: 'text/html' }],
      ['/assets/app.js', { bytes: new TextEncoder().encode('app()'), type: 'text/javascript' }],
    ]),
    on_fatal: (error) => {
      throw error
    },
  })
  const origin = `http://127.0.0.1:${server.port}`
  const call = (route: string, init: RequestInit = {}) => fetch(origin + route, init)
  return {
    registry,
    id: linked.session.id,
    call,
    port: server.port,
    close() {
      server.stop(true)
      registry.destroy()
    },
  }
}

// A token for a device paired the way a page pairs: the Mac mints a code, the device trades it.
function paired(): string {
  const token = devices.pair(devices.code(Date.now()), Date.now())
  if (token === null) throw new Error('Could not pair.')
  return token
}

async function refused(response: Response, code = 'unpaired') {
  expect(response.status).toBe(403)
  expect(response.headers.get('set-cookie')).toBeNull()
  const body = await response.text()
  expect(body).not.toContain(license)
  if (code !== 'page') expect(JSON.parse(body).code).toBe(code)
}

test('a stranger on the home network sees only how to pair', async () => {
  const board = await listener()
  const host = { host: lan }

  try {
    for (const route of [`/s/${board.id}/draw`, `/s/${board.id}`, '/index.html']) {
      const page = await board.call(route, { headers: host })
      expect(await page.clone().text()).toContain('Pair this device first')
      await refused(page, 'page')
    }

    for (const route of [
      `/api/whiteboard/chat?session=${board.id}`,
      `/api/status?session=${board.id}`,
      `/api/pairing?session=${board.id}`,
      `/api/drawing.json?session=${board.id}`,
      `/api/drawing.png?session=${board.id}`,
      '/api/sessions',
      '/api/projects',
      '/api/status?server=1',
    ]) {
      await refused(await board.call(route, { headers: host }))
    }

    // A live connection is refused before it opens.
    const sync = await board.call(`/sync?session=${board.id}`, {
      headers: { ...host, upgrade: 'websocket', origin: `http://${lan}` },
    })
    await refused(sync)

    // No page elsewhere under tldraw-sync.com may frame the board or its pair page.
    const framed = await board.call(`/s/${board.id}/draw`, { headers: host })
    expect(framed.headers.get('x-frame-options')).toBe('DENY')
    expect(framed.headers.get('referrer-policy')).toBe('same-origin')
    await framed.arrayBuffer()

    // The app's own files are the same for everyone, and hold nothing of the person's.
    expect((await board.call('/assets/app.js', { headers: host })).status).toBe(200)
  } finally {
    board.close()
  }
})

test('a bearer that is no binding credential is no one; a real binding is an agent', async () => {
  const board = await listener()
  const chat = `/api/whiteboard/chat?session=${board.id}`
  const bearer = (token: string, owner = 'test-owner') => ({
    host: lan,
    authorization: `Bearer ${token}`,
    'x-board-owner': owner,
  })

  try {
    // Every shape of a made-up credential, and the machine key itself from another computer:
    // only the Mac's own programs use that, from the Mac.
    for (const headers of [
      bearer('x'),
      bearer('0'.repeat(64)),
      bearer('0'.repeat(64), 'nobody'),
      { host: lan, authorization: 'Bearer ' },
      { host: lan, authorization: `Bearer ${machine_key}`, 'x-board-owner': 'test-owner' },
    ]) {
      await refused(await board.call(chat, { headers }))
    }

    const credential = board.registry.credential(machine_key, board.id, 'test-owner')
    expect((await board.call(chat, { headers: bearer(credential) })).status).toBe(200)

    // A credential is for its own board.
    const other = board.registry.link('second')
    if (other.kind !== 'created') throw new Error('Missing second board.')
    const elsewhere = `/api/whiteboard/chat?session=${other.session.id}`
    await refused(await board.call(elsewhere, { headers: bearer(credential) }))
  } finally {
    board.close()
  }
})

test('the machine key opens the Mac\'s own routes, and only from the Mac', async () => {
  const board = await listener()
  const key = { authorization: `Bearer ${machine_key}` }

  try {
    const local = await board.call('/api/devices/code', { method: 'POST', headers: key })
    expect(local.status).toBe(200)
    expect((await local.json()).code).toMatch(/^[0-9a-f]{32}$/)

    const remote = await board.call('/api/devices/code', {
      method: 'POST',
      headers: { ...key, host: lan, origin: `http://${lan}` },
    })
    expect(remote.status).toBe(403)
    expect(await remote.text()).not.toMatch(/[0-9a-f]{32}/)
  } finally {
    board.close()
  }
})

test('a paired device comes in by its cookie or header; another page cannot write', async () => {
  const board = await listener()
  const token = paired()
  const chat = `/api/whiteboard/chat?session=${board.id}`

  try {
    for (const headers of [
      { host: lan, cookie: `tldraw-sync-device=${token}` },
      { host: lan, 'x-board-device': token },
      { host: lan, cookie: `other=1; tldraw-sync-device=${token}` },
      // A page paired again keeps its new cookie, beside the token an older pairing left.
      { host: lan, cookie: `tldraw-sync-device=${token}`, 'x-board-device': '0'.repeat(64) },
    ] as Record<string, string>[]) {
      expect((await board.call(chat, { headers })).status).toBe(200)
    }

    // A cookie named twice is neither; a token not ours is no one's.
    for (const cookie of [
      `tldraw-sync-device=${token}; tldraw-sync-device=${token}`,
      `tldraw-sync-device=${'0'.repeat(64)}`,
      `tldraw-sync-device=${token.slice(1)}`,
    ]) {
      await refused(await board.call(chat, { headers: { host: lan, cookie } }))
    }

    // A page of another site, even in the paired device's own browser, writes nothing.
    const event = `/api/whiteboard/event/v2?session=${board.id}`
    for (const origin of [null, 'http://evil.example', `http://${lan}.evil.example`]) {
      const sent = await board.call(event, {
        method: 'POST',
        headers: {
          host: lan,
          cookie: `tldraw-sync-device=${token}`,
          'content-type': 'application/json',
          ...(origin ? { origin } : {}),
        },
        body: '{}',
      })
      await refused(sent, 'foreign_origin')
    }
  } finally {
    board.close()
  }
})

test('over the handshake server nothing is the Mac; only the secure cookie counts', async () => {
  const board = await listener(handshake)
  const token = paired()
  const chat = `/api/whiteboard/chat?session=${board.id}`
  const secure = { cookie: `__Host-tldraw-sync-device=${token}` }

  try {
    // Its listener is on loopback, yet neither the address nor the machine key make a request
    // the Mac's own.
    for (const headers of [
      {},
      { authorization: `Bearer ${machine_key}` },
      { 'x-board-stage': 'browser-qr' },
      { cookie: `tldraw-sync-device=${token}` },
    ] as Record<string, string>[]) {
      await refused(await board.call(chat, { headers }))
      await refused(await board.call(`/api/pairing?session=${board.id}`, { headers }))
    }

    const code = await board.call('/api/devices/code', {
      method: 'POST',
      headers: { authorization: `Bearer ${machine_key}`, origin: handshake },
    })
    expect(code.status).toBe(403)
    const forget = await board.call('/api/devices/forget', {
      method: 'POST',
      headers: { authorization: `Bearer ${machine_key}`, origin: handshake },
    })
    expect(forget.status).toBe(403)
    expect(devices.paired(token)).toBe(true)

    expect((await board.call(chat, { headers: secure })).status).toBe(200)
    const page = await board.call(`/s/${board.id}/draw`, { headers: secure })
    expect(await page.text()).toContain(`data-canvas-license="${license}"`)

    // A write must come from the handshake server's own address, exactly.
    const event = `/api/whiteboard/event/v2?session=${board.id}`
    const plain = handshake.replace('https', 'http')
    for (const origin of [`http://127.0.0.1:${board.port}`, plain, null]) {
      const sent = await board.call(event, {
        method: 'POST',
        headers: { ...secure, 'content-type': 'application/json', ...(origin ? { origin } : {}) },
        body: '{}',
      })
      await refused(sent, 'foreign_origin')
    }

    // Found on the person's iPad: through the handshake server the chat said "Not authorized for
    // this board", as each route matched the page's address against the listener's own. From the
    // handshake server's address, a write reaches the chat, and the boards' own routes, as at home.
    const own = { ...secure, 'content-type': 'application/json', origin: handshake }
    const said = await board.call(event, { method: 'POST', headers: own, body: '{}' })
    expect(await said.json()).toMatchObject({ code: 'invalid_request' })
    const deleting = { session: '0'.repeat(16) }
    const gone = await board.call('/api/sessions/delete', {
      method: 'POST',
      headers: own,
      body: JSON.stringify(deleting),
    })
    expect(gone.status).toBe(404)
  } finally {
    board.close()
  }
})

test('a page opened with a good code pairs once per code, and keeps a secure cookie', async () => {
  const board = await listener(handshake)
  const route = `/s/${board.id}/draw`

  try {
    const code = devices.code(Date.now())
    const opened = await board.call(`${route}?device=${code}`)
    expect(opened.status).toBe(200)
    const set = opened.headers.get('set-cookie') ?? ''
    expect(set).toMatch(/^__Host-tldraw-sync-device=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Lax/)
    expect(set).toContain('; Secure')
    expect(set).not.toContain('Domain')
    expect(await opened.text()).toContain(license)

    // A made-up code, or one that never was, pairs nothing.
    for (const made of ['0'.repeat(32), 'zz', `${code}0`]) {
      const page = await board.call(`${route}?device=${made}`)
      await refused(page, 'page')
    }

    // A code opens pages only: an API read with it, or a live connection, is still refused.
    const next = devices.code(Date.now())
    await refused(await board.call(`/api/whiteboard/chat?session=${board.id}&device=${next}`))
    expect(devices.pair(next, Date.now())).not.toBeNull()
  } finally {
    board.close()
  }
})

test('a device the Mac forgets is let in nowhere, and its open pages are closed', async () => {
  const board = await listener()
  const token = paired()
  const headers = { host: lan, cookie: `tldraw-sync-device=${token}` }
  const chat = `/api/whiteboard/chat?session=${board.id}`
  const generation = board.registry.generation
  const sync = `/sync?role=draw&session=${board.id}&sessionId=kept${
    generation === null ? '' : `&generation=${generation}`
  }`
  const live = new (WebSocket as any)(`ws://127.0.0.1:${board.port}${sync}`, {
    headers: { ...headers, origin: `http://${lan}` },
  }) as WebSocket
  const closed = new Promise<string>((resolve) => {
    live.onclose = (event) => resolve(`${event.code} ${event.reason}`)
  })

  try {
    await new Promise((resolve) => (live.onopen = resolve))
    expect((await board.call(chat, { headers })).status).toBe(200)
    const forgot = await board.call('/api/devices/forget', {
      method: 'POST',
      headers: { authorization: `Bearer ${machine_key}` },
    })
    expect(forgot.status).toBe(200)
    expect(await closed).toBe('4001 This device was unpaired.')
    await refused(await board.call(chat, { headers }))
  } finally {
    board.close()
  }
})

// Tailscale's front on the Mac (`tailscale serve`) passes a visitor's own Host through, from
// 127.0.0.1: before this, `Host: localhost` from any device on the tailnet was the Mac itself,
// and could start and allow agents. A request a proxy forwarded is from elsewhere.
test('a request a proxy on the Mac forwarded is never the Mac itself', async () => {
  const board = await listener()
  const local = `localhost:${board.port}`
  const key = { authorization: `Bearer ${machine_key}` }

  try {
    const proxied: Record<string, string>[] = [
      { 'x-forwarded-for': '100.101.102.103' },
      { 'x-forwarded-proto': 'https' },
      { 'x-forwarded-host': 'swadhins-mac-mini.tailb8020a.ts.net' },
      { forwarded: 'for=100.101.102.103' },
      { 'tailscale-user-login': 'someone@example.com' },
    ]
    for (const forwarded of proxied) {
      const headers = { host: local, ...forwarded }
      const page = await board.call(`/s/${board.id}/draw`, { headers })
      expect(await page.text()).toContain('Pair this device first')
      const stage = await board.call(`/api/pairing?session=${board.id}`, {
        headers: { ...headers, 'x-board-stage': 'browser-qr' },
      })
      await refused(stage)
      const code = await board.call('/api/devices/code', {
        method: 'POST',
        headers: { ...headers, ...key, origin: `http://${local}` },
      })
      expect(code.status).toBe(403)
      await code.arrayBuffer()
    }

    // The Mac's own programs, with no proxy between, are still the Mac.
    const own = await board.call('/api/devices/code', { method: 'POST', headers: key })
    expect(own.status).toBe(200)
    await own.arrayBuffer()
  } finally {
    board.close()
  }
})

// A web page open in the Mac's own browser reaches the board on localhost too. Before this, its
// WebSocket opened the default board's live connection, to read and write it, with no question.
test('a page elsewhere, in the Mac\'s own browser, may not write nor go live', async () => {
  const board = await listener()
  const local = `localhost:${board.port}`
  const generation = board.registry.generation
  const live = (origin: string | null, host = local) =>
    new Promise<string>((resolve) => {
      const headers: Record<string, string> = origin === null ? {} : { origin }
      const socket = new (WebSocket as any)(
        `ws://${host}/sync?role=draw&sessionId=probe${
          generation === null ? '' : `&generation=${generation}`
        }`,
        { headers },
      ) as WebSocket
      socket.onopen = () => {
        socket.close()
        resolve('open')
      }
      socket.onerror = () => resolve('refused')
    })

  try {
    for (const origin of ['https://evil.example', 'http://localhost:1', 'null']) {
      expect(await live(origin)).toBe('refused')
      const rename = await board.call('/api/sessions/rename', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ session: board.id, name: 'Taken' }),
      })
      expect(rename.status).toBe(403)
      expect((await rename.json()).code).toBe('foreign_origin')
    }

    // The stage, a page of this very address, and the Mac's own programs, with no page at all.
    const loopback = `127.0.0.1:${board.port}`
    expect(await live(`http://${local}`)).toBe('open')
    expect(await live(`http://${loopback}`, loopback)).toBe('open')
    expect(await live(null)).toBe('open')
    expect(await live(`http://${local}`, loopback)).toBe('refused')
  } finally {
    board.close()
  }
})

// Found in review: Bun hands a CONNECT request on with "a:1" for its address, whose path is not
// absolute, and the router's assertion ended the board for anyone on the network to send it.
test('a request with no path of its own is refused, and the board goes on', async () => {
  const board = await listener()

  try {
    const answer = await new Promise<string>((resolve) => {
      const socket = net.connect(board.port!, '127.0.0.1', () =>
        socket.write('CONNECT a:1 HTTP/1.1\r\nHost: a\r\n\r\n'),
      )
      socket.once('data', (data) => {
        resolve(String(data).split('\r\n')[0]!)
        socket.destroy()
      })
      socket.once('error', () => resolve('error'))
    })
    expect(answer).toContain('400')
    expect((await board.call(`/api/pairing?session=${board.id}`)).status).toBe(200)
  } finally {
    board.close()
  }
})
