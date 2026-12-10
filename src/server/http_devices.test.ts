// The paired devices' own routes, reached as an attacker and as the person would reach them: the
// list, a name, one device removed, and a code for another. Method as in http_gate.test.ts: a
// real listener, addressed over loopback with the Host a visitor from elsewhere would send, or
// as the handshake server's own listener.

import fs from 'node:fs'
import { beforeEach, expect, test } from 'bun:test'
import { time_real } from '../shared/time'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { device_code_ms, Devices, type DeviceListed } from './devices'
import { server_start } from './http'
import { agents_serve } from './http_agents'
import { pairing_create } from './pairing'

const machine_key = '01'.repeat(32)
const handshake = 'https://a2b3c4d5e6f7g8h9j2k3m4n5p6.tldraw-sync.com'
const lan = '192.168.1.20:50041'
const entry_page = new Uint8Array(fs.readFileSync(`${import.meta.dir}/../../index.html`))
const json = { 'content-type': 'application/json' }
const mac = { authorization: `Bearer ${machine_key}` }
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
    ...(relay_origin ? { relay_origin } : {}),
    static_files: new Map([['/index.html', { bytes: entry_page, type: 'text/html' }]]),
    on_fatal: (error) => {
      throw error
    },
  })
  const origin = `http://127.0.0.1:${server.port}`
  const post = (route: string, headers: Record<string, string>, body: unknown = {}) =>
    fetch(origin + route, {
      method: 'POST',
      headers: { ...json, ...headers },
      body: JSON.stringify(body),
    })
  const get = (route: string, headers: Record<string, string>) =>
    fetch(origin + route, { headers })
  const list = async (headers: Record<string, string>) =>
    ((await (await get('/api/devices', headers)).json()) as { devices: DeviceListed[] }).devices
  return {
    registry,
    id: linked.session.id,
    port: server.port,
    post,
    get,
    list,
    close() {
      server.stop(true)
      registry.destroy()
    },
  }
}

function paired(name?: string): string {
  const token = devices.pair(devices.code(Date.now()), Date.now(), name)
  if (token === null) throw new Error('Could not pair.')
  return token
}

// What a page of a paired device at home sends: its cookie, and the address it writes from.
const home = (token: string) => ({
  host: lan,
  origin: `http://${lan}`,
  cookie: `tldraw-sync-device=${token}`,
})

async function refused(response: Response, code = 'unpaired') {
  expect(response.status).toBe(403)
  expect(response.headers.get('set-cookie')).toBeNull()
  const body = await response.text()
  expect(body).not.toMatch(/[0-9a-f]{16}/)
  expect(JSON.parse(body).code).toBe(code)
}

test('a device not paired gets nothing: no list, no name, no removal, no code', async () => {
  const board = await listener()
  const token = paired('iPad')
  const id = devices.id_of(token)!
  const elsewhere = { host: lan, origin: `http://${lan}` }
  const codes = devices.admitted(Date.now()).codes

  try {
    // From the home network: no token, a made-up one, an id shown as a token, a token's digest,
    // and the Mac's own key, which is the Mac's only on the Mac.
    for (const shown of [
      {},
      { 'x-board-device': 'f'.repeat(64) },
      { 'x-board-device': id },
      { 'x-board-device': id.repeat(4) },
      { cookie: `tldraw-sync-device=${id.repeat(4)}` },
      { 'x-board-device': devices.admitted(Date.now()).devices[0]! },
      mac,
    ] as Record<string, string>[]) {
      const headers = { ...elsewhere, ...shown }
      await refused(await board.get('/api/devices', headers))
      await refused(await board.post('/api/devices/forget-one', headers, { id }))
      await refused(await board.post('/api/devices/name', headers, { name: 'Mine' }))
      await refused(await board.post('/api/devices/code', headers))
    }

    // A program on the Mac without the machine's key is no one either; a wrong key is none.
    for (const headers of [{}, { authorization: `Bearer ${'02'.repeat(32)}` }] as Record<
      string,
      string
    >[]) {
      await refused(await board.get('/api/devices', headers))
      await refused(await board.post('/api/devices/forget-one', headers, { id }))
      await refused(await board.post('/api/devices/name', headers, { name: 'Mine' }))
      await refused(await board.post('/api/devices/code', headers), 'forbidden')
    }

    // A page of another site, in the paired device's own browser, changes nothing.
    const foreign = { ...home(token), origin: 'http://evil.example' }
    await refused(await board.post('/api/devices/forget-one', foreign, { id }), 'foreign_origin')
    await refused(await board.post('/api/devices/name', foreign, { name: 'x' }), 'foreign_origin')
    await refused(await board.post('/api/devices/code', foreign), 'foreign_origin')

    expect(devices.paired(token)).toBe(true)
    expect(devices.list(token)).toMatchObject([{ id, name: 'iPad', this: true }])
    expect(devices.admitted(Date.now()).codes).toEqual(codes)
  } finally {
    board.close()
  }
})

test('a paired device and the Mac see the list; a device names itself and no other', async () => {
  const board = await listener()
  const first = paired('iPad')
  await Bun.sleep(2)
  const second = paired('iPhone')
  const other = devices.id_of(second)!

  try {
    const listed = await board.list(home(first))
    expect(listed.map(({ name, this: own }) => [name, own])).toEqual([
      ['iPhone', false],
      ['iPad', true],
    ])
    expect(Object.keys(listed[0]!).sort()).toEqual(['id', 'name', 'paired_ms', 'seen_ms', 'this'])
    expect(listed[0]!.id).toBe(other)
    const seen = await board.get('/api/devices', home(first))
    expect(seen.headers.get('cache-control')).toBe('no-store')
    const text = await seen.text()
    expect(text.includes(first) || text.includes(second)).toBe(false)
    for (const digest of devices.admitted(Date.now()).devices) expect(text).not.toContain(digest)

    // The Mac, with its key, sees the same list, and none of it is the Mac.
    expect((await board.list(mac)).map((device) => device.this)).toEqual([false, false])

    // A name goes to the device whose token is shown, whatever else the body says.
    const named = await board.post('/api/devices/name', home(first), {
      name: ' Kitchen  iPad ',
      id: other,
    })
    expect(await named.json()).toEqual({ status: 'success', code: 'named', name: 'Kitchen iPad' })
    expect((await board.list(home(second))).map(({ name, this: own }) => [name, own])).toEqual([
      ['iPhone', true],
      ['Kitchen iPad', false],
    ])

    for (const name of ['', 'x'.repeat(25), 'two\nlines', 7, null]) {
      const bad = await board.post('/api/devices/name', home(first), { name })
      expect(bad.status).toBe(400)
      expect((await bad.json()).code).toBe('invalid_name')
    }

    // The Mac's key shows no device: it has none of its own to name.
    await refused(await board.post('/api/devices/name', mac, { name: 'Mac' }))
    expect((await board.list(mac)).map((device) => device.name)).toEqual(['iPhone', 'Kitchen iPad'])
    expect((await board.post('/api/devices', home(first))).status).toBe(405)
  } finally {
    board.close()
  }
})

let lives_count = 0

type Listening = { port: number; id: string; registry: BoardRegistry }

function live(board: Listening, token: string, headers: Record<string, string> = home(token)) {
  lives_count += 1
  const generation = board.registry.generation
  const sync = `/sync?role=draw&session=${board.id}&sessionId=page${lives_count}${
    generation === null ? '' : `&generation=${generation}`
  }`
  const socket = new (WebSocket as any)(`ws://127.0.0.1:${board.port}${sync}`, {
    headers,
  }) as WebSocket
  const opened = new Promise((resolve) => (socket.onopen = resolve))
  const closed = new Promise<string>((resolve) => {
    socket.onclose = (event) => resolve(`${event.code} ${event.reason}`)
  })
  return { socket, opened, closed }
}

test('one device removed is let in nowhere at once; only its own pages are closed', async () => {
  const board = await listener()
  const [kept, gone, third] = [paired('iPad'), paired('iPhone'), paired('Mac')]
  const chat = `/api/whiteboard/chat?session=${board.id}`
  const id = devices.id_of(gone)!
  const lives = [live(board, kept), live(board, gone), live(board, gone), live(board, third)]

  try {
    await Promise.all(lives.map((one) => one.opened))

    for (const bad of [{}, { id: 7 }, { id: gone }, { id: '0'.repeat(16) }, { id: `${id}0` }]) {
      const missed = await board.post('/api/devices/forget-one', home(kept), bad)
      expect(missed.status).toBe(404)
      expect((await missed.json()).code).toBe('unknown_device')
    }
    expect((await board.get(chat, home(gone))).status).toBe(200)

    // One paired device removes another.
    const forgot = await board.post('/api/devices/forget-one', home(kept), { id })
    expect(await forgot.json()).toEqual({ status: 'success', code: 'forgotten', id })
    expect(await lives[1]!.closed).toBe('4001 This device was unpaired.')
    expect(await lives[2]!.closed).toBe('4001 This device was unpaired.')
    expect(devices.paired(gone)).toBe(false)
    await refused(await board.get(chat, home(gone)))
    await refused(await board.get('/api/devices', home(gone)))
    await refused(await board.post('/api/devices/code', home(gone)))

    // The others are as they were, their pages still live.
    await Bun.sleep(50)
    expect(lives[0]!.socket.readyState).toBe(WebSocket.OPEN)
    expect(lives[3]!.socket.readyState).toBe(WebSocket.OPEN)
    expect((await board.get(chat, home(kept))).status).toBe(200)
    expect((await board.list(home(third))).map((device) => device.name)).toEqual(['Mac', 'iPad'])
    expect(devices.admitted(Date.now()).devices).toHaveLength(2)

    // The Mac removes one by its key; a device removes itself, and is out with its pages.
    const by_mac = { id: devices.id_of(third)! }
    expect((await board.post('/api/devices/forget-one', mac, by_mac)).status).toBe(200)
    expect(await lives[3]!.closed).toBe('4001 This device was unpaired.')
    const own = { id: devices.id_of(kept)! }
    expect((await board.post('/api/devices/forget-one', home(kept), own)).status).toBe(200)
    expect(await lives[0]!.closed).toBe('4001 This device was unpaired.')
    await refused(await board.get(chat, home(kept)))
    expect(devices.admitted(Date.now()).devices).toEqual([])
  } finally {
    for (const one of lives) one.socket.close()
    board.close()
  }
})

test('a paired device mints a code, and a second device pairs with it', async () => {
  const board = await listener()
  const token = paired('iPad')
  const before = Date.now()

  try {
    const minted = await board.post('/api/devices/code', home(token))
    expect(minted.status).toBe(200)
    expect(minted.headers.get('cache-control')).toBe('no-store')
    const { code, until_ms, ...rest } = (await minted.json()) as { code: string; until_ms: number }
    expect(code).toMatch(/^[0-9a-f]{32}$/)
    expect(rest).toEqual({})
    expect(until_ms).toBeGreaterThanOrEqual(before + device_code_ms)
    expect(until_ms).toBeLessThanOrEqual(Date.now() + device_code_ms)

    // The second device trades the code, as its page does, and is named by what it says it is.
    const agent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1'
    const second = { host: lan, origin: `http://${lan}`, 'user-agent': agent }
    const traded = await board.post('/api/devices/pair', second, { code })
    expect(traded.status).toBe(200)
    const given = ((await traded.json()) as { token: string }).token
    expect(given).not.toBe(token)
    expect(devices.paired(given)).toBe(true)
    expect((await board.list(home(given))).map(({ name, this: own }) => [name, own])).toEqual([
      ['iPhone', true],
      ['iPad', false],
    ])

    // The Mac's own callers get a code as before, and the limits are the same for everyone:
    // four codes wait at a time, and a code pairs three devices.
    const own = (await (await board.post('/api/devices/code', mac)).json()) as { code: string }
    expect(own.code).toMatch(/^[0-9a-f]{32}$/)
    for (let more = 0; more < 4; more += 1) await board.post('/api/devices/code', home(given))
    expect(devices.admitted(Date.now()).codes).toHaveLength(4)
    expect(devices.pair(own.code, Date.now())).toBeNull()
    expect(devices.pair(code, Date.now())).toBeNull()
    const last = (await (await board.post('/api/devices/code', home(token))).json()) as {
      code: string
    }
    const pairing = () => board.post('/api/devices/pair', second, { code: last.code })
    for (let pairs = 0; pairs < 3; pairs += 1) expect((await pairing()).status).toBe(200)
    await refused(await pairing(), 'pair_refused')
  } finally {
    board.close()
  }
})

test('over the handshake server a paired device has the same, by its secure cookie', async () => {
  const board = await listener(handshake)
  const token = paired('iPad')
  const other = paired('iPhone')
  const secure = { origin: handshake, cookie: `__Host-tldraw-sync-device=${token}` }
  const id = devices.id_of(other)!
  // The Mac's end of a live connection that came through the handshake server (relay_client.ts
  // opens it on this listener, with the visitor's secure cookie): closing it is what closes the
  // visitor's.
  const through = (shown: string) =>
    live(board, shown, { origin: handshake, cookie: `__Host-tldraw-sync-device=${shown}` })
  const lives = [through(token), through(other)]

  try {
    await Promise.all(lives.map((one) => one.opened))

    // Neither the machine key nor the cookie of plain http is anyone at the handshake server.
    for (const shown of [mac, { cookie: `tldraw-sync-device=${token}` }, {}]) {
      const headers = { origin: handshake, ...shown } as Record<string, string>
      await refused(await board.get('/api/devices', headers))
      await refused(await board.post('/api/devices/forget-one', headers, { id }))
      await refused(await board.post('/api/devices/name', headers, { name: 'Mine' }))
      await refused(await board.post('/api/devices/code', headers))
    }
    expect(devices.list(null)).toHaveLength(2)

    expect((await board.list(secure)).map((device) => device.this)).toEqual([false, true])
    expect((await board.post('/api/devices/name', secure, { name: 'Desk' })).status).toBe(200)
    const minted = await board.post('/api/devices/code', secure)
    expect(((await minted.json()) as { code: string }).code).toMatch(/^[0-9a-f]{32}$/)
    expect((await board.post('/api/devices/forget-one', secure, { id })).status).toBe(200)
    expect(devices.paired(other)).toBe(false)
    expect(await lives[1]!.closed).toBe('4001 This device was unpaired.')
    await Bun.sleep(50)
    expect(lives[0]!.socket.readyState).toBe(WebSocket.OPEN)
    expect((await board.list(secure)).map((device) => device.name)).toEqual(['Desk'])
  } finally {
    for (const one of lives) one.socket.close()
    board.close()
  }
})
