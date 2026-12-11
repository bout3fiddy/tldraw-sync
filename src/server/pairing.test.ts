// Nobody can point an iPad at a test run, so the QR code is checked the way a camera would
// check it: rasterise it and hand the pixels to an independent decoder.

import fs from 'node:fs'
import { beforeEach, expect, test } from 'bun:test'
import jsQR from 'jsqr'
import { time_real } from '../shared/time'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { license_ours } from './canvas_license'
import { code_pairs_max, Devices } from './devices'
import { agents_serve } from './http_agents'
import { server_start } from './http'
import { test_pair } from './own_https_fixture'
import { pairing_create, pairing_terminal, type Pairing } from './pairing'
import { tailnet_discovery } from './tailnet'

const quiet_zone_modules = 4
const pixels_per_module = 4

function decode(pairing: Pairing): string | null {
  const size = (pairing.modules.length + quiet_zone_modules * 2) * pixels_per_module
  const pixels = new Uint8ClampedArray(size * size * 4).fill(255)
  pairing.modules.forEach((row, module_y) => {
    for (let module_x = 0; module_x < row.length; module_x += 1) {
      if (row[module_x] !== '1') continue

      for (let offset = 0; offset < pixels_per_module * pixels_per_module; offset += 1) {
        const x = (module_x + quiet_zone_modules) * pixels_per_module + (offset % pixels_per_module)
        const y =
          (module_y + quiet_zone_modules) * pixels_per_module +
          Math.floor(offset / pixels_per_module)
        pixels.fill(0, (y * size + x) * 4, (y * size + x) * 4 + 3)
      }
    }
  })
  return jsQR(pixels, size, size)?.data ?? null
}

const entry_page = new Uint8Array(fs.readFileSync(`${import.meta.dir}/../../index.html`))

test('the code scans to the draw page of the given host', () => {
  const pairing = pairing_create('Swadhins-Mac-mini.local', 5173)
  expect(pairing.url).toBe('http://Swadhins-Mac-mini.local:5173/draw')
  expect(decode(pairing)).toBe(pairing.url)
})

test('codes for many hosts and ports all scan', () => {
  const hosts = ['a.local', '192.168.1.20', 'localhost', `${'long-name-'.repeat(6)}mac.local`]

  for (const host of hosts) {
    for (const port of [1, 80, 5173, 65535]) {
      const pairing = pairing_create(host, port)
      expect(decode(pairing)).toBe(`http://${host}:${port}/draw`)
    }
  }
})

test('the code is square and holds only modules', () => {
  const { modules } = pairing_create('a.local', 5173)

  for (const row of modules) {
    expect(row).toHaveLength(modules.length)
    expect(row).toMatch(/^[01]+$/)
  }
})

test('the terminal rendering covers every module row, with a quiet zone', () => {
  const pairing = pairing_create('a.local', 5173)
  const lines = pairing_terminal(pairing).split('\n')
  const size = pairing.modules.length + quiet_zone_modules * 2
  expect(lines).toHaveLength(Math.ceil(size / 2))

  // The first two terminal lines are the top quiet zone: four blank module rows.
  expect(lines[0]).toBe(`  \x1b[30;47m${' '.repeat(size)}\x1b[0m`)
  expect(lines[1]).toBe(lines[0] as string)
})

test('an impossible port is a programmer error', () => {
  expect(() => pairing_create('a.local', 0)).toThrow('port is positive')
  expect(() => pairing_create('a.local', 70000)).toThrow('port fits sixteen bits')
  expect(() => pairing_create('', 5173)).toThrow('host is not empty')
})

const tail_ip = '100.70.1.2'
const qr = { 'x-board-stage': 'browser-qr' }
type Sheet = Pairing & { local?: Pairing }

// Each test starts with no device paired.
beforeEach(() => agents_serve(Devices.open(new SimulatedDisk())))

// A stage QR is the board's draw link and a code that pairs the device scanning it.
function code_of(url: string): string {
  const code = new URL(url).searchParams.get('device')
  if (code === null || !/^[0-9a-f]{32}$/.test(code)) throw new Error(`No pairing code: ${url}`)
  return code
}

const plain = (url: string) => url.split('?')[0]!

// The cookie a page sets when its code pairs it, as the browser would send it back.
function cookie_of(response: Response): string {
  const set = response.headers.get('set-cookie') ?? ''
  const pair = set.split(';')[0]!
  expect(pair).toMatch(/^(__Host-)?tldraw-sync-device=[0-9a-f]{64}$/)
  return pair
}

async function stage_fixture(
  hostname: string,
  tailnet_address: () => Promise<string | null>,
  front: {
    canvas_license?: string
    secure_origin?: () => Promise<string | null>
    handshake_origin?: () => string | null
    tls?: { cert: string; key: string }
  } = {},
) {
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const linked = registry.link('test-owner')

  if (linked.kind !== 'created') throw new Error('Could not create the disposable board.')

  const id = linked.session.id
  const server = await server_start({
    registry,
    hostname,
    tailnet_address,
    ...front,
    port: 0,
    pairing: pairing_create('mac.local', 5173),
    machine_key: '01'.repeat(32),
    static_files: new Map([['/index.html', { bytes: entry_page, type: 'text/html' }]]),
    on_fatal: (error) => {
      throw error
    },
  })
  const origin = `${front.tls ? 'https' : 'http'}://127.0.0.1:${server.port}`
  // The test certificates are self-signed: this client takes them as they are.
  const get = (route: string, headers?: Record<string, string>) =>
    fetch(origin + route, { headers, tls: { rejectUnauthorized: false } })
  const sheet = async (headers: Record<string, string> = qr, session = id) => {
    const response = await get(`/api/pairing?session=${session}`, headers)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    return (await response.json()) as Sheet
  }

  return {
    registry,
    id,
    get,
    sheet,
    port: server.port,
    close() {
      server.stop(true)
      registry.destroy()
    },
  }
}

// A code pairs the browser, and an icon saved from it, then is spent: a further device
// scanning the same picture is asked to pair. The first device's cookie comes back.
async function code_spent(
  board: Awaited<ReturnType<typeof stage_fixture>>,
  address: string,
  host: { host: string },
): Promise<string> {
  const opened = await board.get(address, host)
  expect(opened.status).toBe(200)
  const cookie = cookie_of(opened)
  await opened.arrayBuffer()

  for (let pairs = 1; pairs < code_pairs_max; pairs += 1) {
    const again = await board.get(address, host)
    expect(again.status).toBe(200)
    expect(cookie_of(again)).not.toBe(cookie)
    await again.arrayBuffer()
  }

  const spent = await board.get(address, host)
  expect(spent.status).toBe(403)
  expect(await spent.text()).toContain('used up')
  expect(spent.headers.get('set-cookie')).toBeNull()
  return cookie
}

// The paired device reads this board's chat on either address, and nothing of a host's.
async function paired_reads(
  board: Awaited<ReturnType<typeof stage_fixture>>,
  addresses: string[],
  cookie: string,
) {
  for (const address of addresses) {
    for (const [action, id, status] of [
      ['chat', board.id, 200],
      ['chat', 'default', 403],
      ['poll', board.id, 403],
      ['native/scene', board.id, 403],
    ] as const) {
      const url = `/api/whiteboard/${action}?session=${id}`
      const response = await board.get(url, { host: address, cookie })
      expect(response.status).toBe(status)
      await response.arrayBuffer()
      const unpaired = await board.get(url, { host: address })
      expect(unpaired.status).toBe(403)
      expect((await unpaired.json()).code).toBe('unpaired')
    }
  }
}

test('both QR addresses scan to the board link, and pair the one device that scans', async () => {
  let connected = true
  let now = 0
  const read = async () =>
    JSON.stringify({
      BackendState: connected ? 'Running' : 'Stopped',
      Self: { Online: true, TailscaleIPs: [tail_ip] },
    })
  const discover = tailnet_discovery(
    read,
    () => ({
      tun: [
        { address: tail_ip, internal: false, family: 'IPv4', mac: '', netmask: '', cidr: null },
      ],
    }),
    () => now,
  )
  const board = await stage_fixture('0.0.0.0', discover)

  try {
    const sheet = await board.sheet()

    if (!sheet.local) throw new Error('Missing local alternative.')

    // The QR leads to the pen's Home, on no board: the device pairs with the Mac. Until
    // 2026-12-09 it led to the board on the Mac's screen, and the person asked for Home.
    const route = '/draw'
    const code = code_of(sheet.url)

    for (const [pair, host] of [
      [sheet, tail_ip],
      [sheet.local, 'mac.local'],
    ] as const) {
      // The address a person could type, and one code both networks' QRs share.
      expect(pair.url).toBe(`http://${host}:${board.port}${route}?device=${code}`)
      expect(decode(pair)).toBe(pair.url)
      expect(Object.keys(pair).sort()).toEqual(
        host === tail_ip ? ['local', 'modules', 'url'] : ['modules', 'url'],
      )
    }

    // Address the actual listener over loopback, as if our synthetic host resolved there.
    const scanned = new URL(decode(sheet)!)
    const host = { host: scanned.host }
    const stranger = await board.get(route, host)
    expect(stranger.status).toBe(403)
    expect(await stranger.text()).toContain('Pair this device first')
    expect(stranger.headers.get('set-cookie')).toBeNull()

    const cookie = await code_spent(board, scanned.pathname + scanned.search, host)
    await paired_reads(board, [scanned.host, new URL(sheet.local.url).host], cookie)

    const status = await (await board.get(`/api/status?session=${board.id}`)).json()
    expect(status.stage_url).toBe(`http://localhost:${board.port}/s/${board.id}`)
    connected = false
    now += 3000
    const local = await board.sheet()
    expect(local.local).toBeUndefined()
    expect(plain(decode(local)!)).toBe(plain(sheet.local.url))
    connected = true
    now += 3000
    expect(plain(decode(await board.sheet())!)).toBe(plain(sheet.url))
  } finally {
    board.close()
  }
})

test('public requests cannot probe the tailnet; a loopback listener stays local', async () => {
  let probes = 0
  const board = await stage_fixture('127.0.0.1', async () => {
    probes += 1
    return tail_ip
  })

  try {
    for (const headers of [
      {},
      { 'x-board-stage': 'qr' },
      { ...qr, origin: 'https://elsewhere.example' },
    ] as Record<string, string>[]) {
      const pair = await board.sheet(headers)
      expect(pair.local).toBeUndefined()
      expect(pair.url).not.toContain('device=')
      expect(decode(pair) === pair.url).toBe(true)
    }

    // A visitor from another address is not even shown a QR until it pairs.
    const remote = await board.get(`/api/pairing?session=${board.id}`, {
      ...qr,
      host: `${tail_ip}:${board.port}`,
    })
    expect(remote.status).toBe(403)
    expect(await remote.text()).not.toContain('device=')
    expect(probes).toBe(0)

    // Showing the QR writes nothing, so even a page of another generation may read it.
    const stale = await board.get(`/api/pairing?session=${board.id}`, {
      ...qr,
      'x-board-generation': `n1-${'7'.repeat(32)}`,
    })
    expect(stale.status).toBe(200)
    const pair = await board.sheet()
    expect(plain(((await stale.json()) as Sheet).url)).toEqual(plain(pair.url))
    expect(pair.local).toBeUndefined()
    expect(new URL(pair.url).hostname).toBe('mac.local')
    expect(decode(pair)).toBe(pair.url)
  } finally {
    board.close()
  }
})

test('the board link reads and sends chat; even on loopback it cannot act as host', async () => {
  const board = await stage_fixture('127.0.0.1', async () => null)
  const origin = `http://127.0.0.1:${board.port}`
  const route = (action: string, id = board.id) =>
    `${origin}/api/whiteboard/${action}?session=${id}`
  const call = (url: string, method = 'GET', from?: string, body?: object) =>
    fetch(url, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...(from ? { origin: from } : {}) },
    })

  try {
    const next = board.registry.link('second')

    if (next.kind !== 'created') throw Error('Missing second board.')

    const other = next.session.id
    const words = {
      kind: 'sketch_notify',
      request_id: '00000000-0001-7aaa-8000-000000000001',
      include_sketch: false,
      text: 'From a page that never paired',
    }
    const sent = await call(route('event/v2'), 'POST', origin, words)
    expect(sent.status).toBe(200)
    const chat = await (await call(route('chat'))).json()
    expect(chat.items.map((item: { text: string }) => item.text)).toEqual([words.text])

    // Each board's chat is its own; another origin and an unlinked board are refused.
    expect((await (await call(route('chat', other))).json()).items).toEqual([])
    expect((await call(route('chat'), 'GET', 'http://elsewhere')).status).toBe(403)
    expect((await call(route('event/v2'), 'POST', 'http://elsewhere', words)).status).toBe(403)
    expect((await call(route('chat', 'default'))).status).toBe(403)

    // No host operation, and no retired pairing route, answers a visitor or hands out a token.
    for (const action of ['link', 'inspect', 'attach', 'ack', 'native/edit', 'enroll', 'forget']) {
      const refused = await call(route(action), 'POST', undefined, {})
      expect(refused.status, action).toBe(403)
      expect(await refused.text()).not.toContain('token')
    }

    for (const action of ['poll', 'binding', 'native/scene', 'stage']) {
      const refused = await call(route(action))
      expect(refused.status, action).toBe(403)
      expect(await refused.text()).not.toContain('token')
    }

    const stage = await fetch(route('stage'), { headers: { 'x-board-stage': 'chat' } })
    expect(stage.status).toBe(403)
    expect(board.registry.owner(board.id)).toBe('test-owner')
  } finally {
    board.close()
  }
})

test('an unlinked board shows its plain link too', async () => {
  const board = await stage_fixture('0.0.0.0', async () => tail_ip)

  try {
    const pair = await board.sheet(qr, 'default')

    if (!pair.local) throw new Error('Missing local alternative.')

    for (const option of [pair, pair.local]) {
      expect(new URL(option.url).pathname).toBe('/draw')
      expect(decode(option) === option.url).toBe(true)
    }
  } finally {
    board.close()
  }
})

test('removing the board during a probe issues neither QR', async () => {
  const probing = Promise.withResolvers<void>()
  const done = Promise.withResolvers<string | null>()
  const board = await stage_fixture('0.0.0.0', () => {
    probing.resolve()
    return done.promise
  })

  try {
    const fetching = board.get(`/api/pairing?session=${board.id}`, qr)
    await probing.promise
    expect(board.registry.remove(board.id)).toBe('removed')
    done.resolve(tail_ip)
    const response = await fetching
    expect(response.status).toBe(404)
    const error = await response.json()
    expect('modules' in error || 'local' in error).toBe(false)
  } finally {
    done.resolve(null)
    board.close()
  }
})

// tldraw's trial ended on 2026-12-16 under a board that had started with it, and in every shell
// that had read it: from then on a paired device's page carries ours, while the board runs.
test("a key of the person's own that has ended gives way to ours on the page", async () => {
  const key = (day: string) => `tldraw-test/${btoa(JSON.stringify(['t', ['*'], 16, day]))}.c2ln`
  const secure_origin = async () => 'https://mac-mini.tail1234.ts.net'
  const fronted = { host: 'mac-mini.tail1234.ts.net' }
  const cases = [
    { license: key('2026-12-01'), carried: license_ours },
    { license: key('2099-01-01'), carried: key('2099-01-01') },
  ]

  for (const { license, carried } of cases) {
    const front = { canvas_license: license, secure_origin }
    const board = await stage_fixture('0.0.0.0', async () => tail_ip, front)

    try {
      const sheet = await board.sheet()
      const opened = await board.get(`/s/${board.id}/draw?device=${code_of(sheet.url)}`, fronted)
      expect(opened.status).toBe(200)
      expect(await opened.text()).toContain(`data-canvas-license="${carried}"`)
    } finally {
      board.close()
    }
  }
})

test('with a licence key the QR is https, and only that page carries the key', async () => {
  const key = 'tldraw-2026-test/WyJrZXkiXQ.c2ln'
  const secure_origin = async () => 'https://mac-mini.tail1234.ts.net'
  const fronted = { host: 'mac-mini.tail1234.ts.net' }
  const licensed = await stage_fixture('0.0.0.0', async () => tail_ip, {
    canvas_license: key,
    secure_origin,
  })
  const bare = await stage_fixture('0.0.0.0', async () => tail_ip, { secure_origin })

  try {
    const sheet = await licensed.sheet()
    const code = code_of(sheet.url)
    expect(sheet.url).toBe(`https://mac-mini.tail1234.ts.net/draw?device=${code}`)
    expect(decode(sheet)).toBe(sheet.url)
    expect(sheet.local?.url.startsWith('http://')).toBe(true)

    // Without a key the canvas would be blank over https, so that address is not offered.
    expect((await bare.sheet()).url.startsWith('http://')).toBe(true)

    // Over https the cookie is the __Host- one, which only a secure page can have set.
    const page = `/s/${licensed.id}/draw`
    const opened = await licensed.get(`${page}?device=${code}`, fronted)
    const cookie = cookie_of(opened)
    expect(cookie.startsWith('__Host-')).toBe(true)
    expect(opened.headers.get('set-cookie')).toContain('Secure')
    expect(await opened.text()).toContain(`data-canvas-license="${key}"`)
    expect(await (await licensed.get(page, { ...fronted, cookie })).text()).toContain(
      `data-canvas-license="${key}"`,
    )

    // Not to a plain-http visitor, a status reader, or anything else the board answers.
    for (const route of [page, `/s/${licensed.id}`, `/api/status?session=${licensed.id}`]) {
      expect(await (await licensed.get(route)).text()).not.toContain(key)
    }

    for (const route of [
      `/api/status?session=${licensed.id}`,
      `/api/pairing?session=${licensed.id}`,
    ]) {
      const response = await licensed.get(route, { ...fronted, cookie })
      expect(response.status).toBe(200)
      expect(await response.text()).not.toContain(key)
    }

    // A page that has not paired is shown how to, and never the key.
    expect(await (await licensed.get(page, fronted)).text()).not.toContain(key)
    const unkeyed = await bare.get(`/s/${bare.id}/draw`, { ...fronted, cookie })
    expect(await unkeyed.text()).not.toContain('license')
  } finally {
    licensed.close()
    bare.close()
  }
})

test('with a handshake server the QR uses it first, and https pages carry the key', async () => {
  const key = 'tldraw-2026-test/WyJrZXkiXQ.c2ln'
  const handshake_origin = () => `https://${'b'.repeat(26)}.tldraw-sync.com`
  const secure_origin = async () => 'https://mac-mini.tail1234.ts.net'
  const plain = await stage_fixture('0.0.0.0', async () => tail_ip, {
    canvas_license: key,
    handshake_origin,
    secure_origin,
  })
  const keyless = await stage_fixture('0.0.0.0', async () => tail_ip, { handshake_origin })
  const secure = await stage_fixture('0.0.0.0', async () => tail_ip, {
    canvas_license: key,
    handshake_origin,
    tls: test_pair('mac-one.example'),
  })

  try {
    // The handshake server comes before a Tailscale front: the iPad needs nothing installed.
    const sheet = await plain.sheet()
    const code = code_of(sheet.url)
    expect(sheet.url).toBe(`${handshake_origin()}/draw?device=${code}`)
    expect(decode(sheet)).toBe(sheet.url)
    expect(sheet.local?.url.startsWith('http://')).toBe(true)
    expect((await keyless.sheet()).url.startsWith('http://')).toBe(true)

    // Over https the page carries the key; over plain http it does not.
    const page = `/s/${secure.id}/draw`
    expect(await (await secure.get(page)).text()).toContain(`data-canvas-license="${key}"`)
    expect(await (await plain.get(`/s/${plain.id}/draw`)).text()).not.toContain(key)
    expect(await (await secure.get(`/api/status?session=${secure.id}`)).text()).not.toContain(key)
  } finally {
    plain.close()
    keyless.close()
    secure.close()
  }
})
