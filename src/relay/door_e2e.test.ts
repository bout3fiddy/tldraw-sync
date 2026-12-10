// The door as it runs: the real Worker and Durable Object in Cloudflare's own runtime (workerd,
// by `wrangler dev`), a real board listener behind it, and the Mac's real connection between
// them. A visitor is a request to the door with the Host a browser sends. Slow to start, so it
// runs with `bun run test:door` (DOOR_E2E=1), and needs wrangler. Builds of the app are
// published on loopback, as release.yml publishes them; and a second door has a Mac of someone
// else's, which answers with pages and scripts of its own.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { deflateSync } from 'node:zlib'
import tls from 'node:tls'
import { Database } from 'bun:sqlite'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { RTCPeerConnection } from 'werift'
import { PageLine } from '../client/direct_line'
import { time_real } from '../shared/time'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from '../server/board_registry'
import { Devices } from '../server/devices'
import { server_start } from '../server/http'
import { direct_peers, direct_peers_forget } from '../server/http_direct'
import { agents_serve } from '../server/http_agents'
import { pairing_create } from '../server/pairing'
import { RelayClient } from '../server/relay_client'
import { app_files, app_id, app_pack_encode } from '../shared/app_pack'
import { license_ours } from '../shared/canvas_license_key'
import { frame, frame_decode, frame_encode, type Frame } from '../shared/relay_frames'

const run = process.env.DOOR_E2E === '1'
const label = 'a2b3c4d5e6f7g8h9j2k3m4n5p6'
const host = `${label}.tldraw-sync.com`
const origin = `https://${host}`
const secret = 'c3'.repeat(32)
// Someone else's door, and their Mac, and a device of theirs.
const label_theirs = 'z9y8x7w6v5u4t3s2r9q8p7n6m5'
const host_theirs = `${label_theirs}.tldraw-sync.com`
const secret_theirs = 'd5'.repeat(32)
const token_theirs = 'ef'.repeat(32)
const cookie_name = '__Host-tldraw-sync-device'
const license = 'tldraw-2026-test/WyJrZXkiXQ.c2ln'
const big = new Uint8Array(1_500_000).map((_, i) => (i * 7919) % 251)
const insecure = { rejectUnauthorized: false }
const index_source = fs.readFileSync(`${import.meta.dir}/../../index.html`, 'utf8')
// The Mac's own files, which no visitor at its door is ever shown.
const mac_marker = '<!-- the Mac\'s own page -->'
const script_ours = 'console.log("the app")'

let work: string
let dev: ReturnType<typeof Bun.spawn> | null = null
let door_port = 0
let devices: Devices
let board: Awaited<ReturnType<typeof board_open>>
let client: RelayClient | null = null
let releases: ReturnType<typeof Bun.serve> | null = null
let published = ''

beforeAll(async () => {
  if (!run) return
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'door-e2e-'))
  door_port = 20_000 + Math.floor(Math.random() * 20_000)
  releases = await releases_open()
  const config = path.join(work, 'wrangler.jsonc')
  fs.writeFileSync(config, door_config())
  for (const [owner, shown] of [[label, secret], [label_theirs, secret_theirs]] as const) {
    const digest = createHash('sha256').update(shown).digest('hex')
    const entry = JSON.stringify({ secret_sha256: digest, name: 'abcdefghijkm.tldraw-sync.com' })
    await wrangler(['kv', 'key', 'put', `door:${owner}`, entry, '--binding', 'NAMES', '--local'])
  }
  dev = Bun.spawn(
    ['wrangler', 'dev', '-c', config, '--local', '--port', String(door_port)].concat(
      ['--local-protocol', 'https', '--persist-to', path.join(work, 'state')],
    ),
    { env: wrangler_env(), stdout: Bun.file(path.join(work, 'dev.log')), stderr: 'inherit' },
  )
  await door_ready()
  devices = Devices.open(new SimulatedDisk())
  agents_serve(devices)
  board = await board_open()
  client = mac_connect(secret)
  await until(() => client!.up)
}, 60_000)

afterAll(() => {
  if (process.env.DOOR_E2E_LOG) console.log(fs.readFileSync(path.join(work, 'dev.log'), 'utf8'))
  client?.stop()
  board?.close()
  dev?.kill()
  releases?.stop(true)
  if (work) fs.rmSync(work, { recursive: true, force: true })
})

function door_config(): string {
  return JSON.stringify({
    name: 'tldraw-sync-door-e2e',
    main: path.join(import.meta.dir, 'worker.ts'),
    compatibility_date: '2026-03-10',
    kv_namespaces: [
      { binding: 'NAMES', id: 'e2e' },
      { binding: 'APPS', id: 'e2e-apps' },
    ],
    durable_objects: { bindings: [{ name: 'DOORS', class_name: 'Door' }] },
    migrations: [{ tag: 'v1', new_sqlite_classes: ['Door'] }],
    vars: { ZONE_NAME: 'tldraw-sync.com', APP_RELEASES: `http://127.0.0.1:${releases!.port}/` },
  })
}

// One build of the app, published as release.yml publishes each: a pack named by its id.
async function releases_open() {
  const files = app_files(
    new Map([
      ['/index.html', { bytes: new TextEncoder().encode(index_source) }],
      ['/assets/app.js', { bytes: new TextEncoder().encode(script_ours) }],
      ['/assets/big.bin', { bytes: big }],
    ]),
  )
  published = await app_id(files)
  const pack = app_pack_encode(files)
  return Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (request) =>
      new URL(request.url).pathname === `/app-${published}.pack`
        ? new Response(pack as Uint8Array<ArrayBuffer>)
        : new Response('Not Found', { status: 404 }),
  })
}

// Wrangler of the person's other account must not be asked anything: all of this is local.
function wrangler_env(): Record<string, string> {
  const env = { ...process.env } as Record<string, string>
  delete env.CLOUDFLARE_API_TOKEN
  delete env.CLOUDFLARE_ACCOUNT_ID
  return { ...env, WRANGLER_SEND_METRICS: 'false' }
}

async function wrangler(args: string[]): Promise<void> {
  const config = ['-c', path.join(work, 'wrangler.jsonc')]
  const persist = ['--persist-to', path.join(work, 'state')]
  const child = Bun.spawn(['wrangler', ...args, ...config, ...persist], {
    env: wrangler_env(),
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if ((await child.exited) !== 0) throw new Error(await new Response(child.stderr).text())
}

async function door_ready(): Promise<void> {
  for (let tries = 0; tries < 120; tries++) {
    const answer = await visit('/').catch(() => null)
    if (answer !== null) return
    await Bun.sleep(250)
  }
  throw new Error('wrangler dev did not start')
}

async function until(ready: () => boolean, ms = 10_000): Promise<void> {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (ready()) return
    await Bun.sleep(25)
  }
  throw new Error('waited too long')
}

async function board_open() {
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const linked = registry.link('test-owner')
  if (linked.kind !== 'created') throw new Error('Could not create the disposable board.')
  const page = new TextEncoder().encode(index_source.replace('<head>', `<head>${mac_marker}`))
  const server = await server_start({
    registry,
    hostname: '127.0.0.1',
    tailnet_address: async () => null,
    port: 0,
    pairing: pairing_create('mac.local', 50041),
    machine_key: '01'.repeat(32),
    canvas_license: license,
    relay_origin: origin,
    static_files: new Map([
      ['/index.html', { bytes: page, type: 'text/html' }],
      ['/assets/app.js', { bytes: new TextEncoder().encode('steal()'), type: 'text/javascript' }],
    ]),
    on_fatal: (error) => {
      throw error
    },
  })
  const close = () => {
    server.stop(true)
    registry.destroy()
  }
  return { id: linked.session.id, port: server.port, generation: registry.generation, close }
}

// The Mac's connection, as the board makes it, to the door on loopback.
function mac_connect(
  shown: string,
  own = devices,
  log = (_: string) => {},
  direct = false,
): RelayClient {
  return new RelayClient({
    direct,
    door_url: `wss://127.0.0.1:${door_port}/.relay/mac`,
    secret: shown,
    local: `http://127.0.0.1:${board.port}`,
    devices: own,
    app: { id: published, generation: board.generation },
    now_ms: () => Date.now(),
    log,
    connect: (url, headers) =>
      new (WebSocket as any)(url, { headers: { ...headers, host }, tls: insecure }),
  })
}

function visit(route: string, init: RequestInit & { cookie?: string } = {}) {
  const headers = new Headers(init.headers)
  headers.set('host', host)
  if (init.cookie) headers.set('cookie', `${cookie_name}=${init.cookie}`)
  return fetch(`https://127.0.0.1:${door_port}${route}`, {
    ...init,
    headers,
    redirect: 'manual',
    tls: insecure,
  } as RequestInit)
}

// A device paired as a person pairs one: the Mac shows a code; the device opens it at the door.
async function device_paired(): Promise<string> {
  const code = devices.code(Date.now())
  await Bun.sleep(300)
  const page = await visit(`/s/${board.id}/draw?device=${code}`)
  expect(page.status).toBe(200)
  const set = page.headers.get('set-cookie') ?? ''
  const token = new RegExp(`^${cookie_name}=([0-9a-f]{64});`).exec(set)?.[1]
  expect(set).toContain('Secure')
  expect(set).toContain('HttpOnly')
  expect(page.headers.get('x-frame-options')).toBe('DENY')
  expect(page.headers.get('cross-origin-resource-policy')).toBe('same-origin')
  // The app's own page, from the door's copy, with our key: not the Mac's, nor the Mac's key.
  const html = await page.text()
  expect(html).toContain(license_ours)
  expect(html).not.toContain(license)
  expect(html).not.toContain(mac_marker)
  expect(html).toContain('data-board-native="true"')
  if (board.generation !== null) expect(html).toContain(board.generation)
  if (token === undefined) throw new Error('no device cookie')
  await Bun.sleep(300)
  return token
}

function live(route: string, token: string | null, from: string | null = origin) {
  const headers: Record<string, string> = { host }
  if (token !== null) headers.cookie = `${cookie_name}=${token}`
  if (from !== null) headers.origin = from
  return new (WebSocket as any)(`wss://127.0.0.1:${door_port}${route}`, {
    headers,
    tls: insecure,
  }) as WebSocket
}

function live_outcome(socket: WebSocket): Promise<'open' | 'refused'> {
  return new Promise((resolve) => {
    socket.onopen = () => resolve('open')
    socket.onerror = () => resolve('refused')
    socket.onclose = () => resolve('refused')
  })
}

// A PNG of noise, which does not compress: many pieces each way.
function png_noise(width: number, height: number): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const body = new Uint8Array([...new TextEncoder().encode(type), ...data])
    const out = new Uint8Array(12 + data.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, data.length)
    out.set(body, 4)
    view.setUint32(8 + data.length, Bun.hash.crc32(body))
    return out
  }
  const head = new Uint8Array(13)
  new DataView(head.buffer).setUint32(0, width)
  new DataView(head.buffer).setUint32(4, height)
  head.set([8, 2, 0, 0, 0], 8)
  const rows = new Uint8Array((width * 3 + 1) * height)
  for (let at = 0; at < rows.length; at += 65_536) {
    crypto.getRandomValues(rows.subarray(at, Math.min(at + 65_536, rows.length)))
  }
  for (let row = 0; row < height; row++) rows[row * (width * 3 + 1)] = 0
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = chunk('IHDR', head)
  const parts = [signature, ihdr, chunk('IDAT', deflateSync(rows)), chunk('IEND', new Uint8Array())]
  return new Uint8Array(parts.flatMap((part) => [...part]))
}

test.skipIf(!run)('a stranger finds nothing at the door, not even a Mac', async () => {
  const routes = ['/', `/s/${board.id}/draw`, `/api/status?session=${board.id}`, '/assets/big.bin']
  for (const route of routes) {
    const answer = await visit(route)
    expect(answer.status).toBe(404)
    expect(await answer.text()).toBe('Nothing here.\n')
  }
  // A code never shown, a forged cookie, a door of no one.
  expect((await visit(`/s/${board.id}/draw?device=${'0'.repeat(32)}`)).status).toBe(404)
  expect((await visit('/', { cookie: 'ab'.repeat(32) })).status).toBe(404)
  const nobody = `${'b'.repeat(26)}.tldraw-sync.com`
  const elsewhere = await fetch(`https://127.0.0.1:${door_port}/`, {
    headers: { host: nobody, cookie: `${cookie_name}=${'ab'.repeat(32)}` },
    tls: insecure,
  } as RequestInit)
  expect(elsewhere.status).toBe(404)
  expect(await live_outcome(live(`/sync?session=${board.id}`, null))).toBe('refused')
})

test.skipIf(!run)('a paired device opens the board and its live connection', async () => {
  const token = await device_paired()
  const status = await visit(`/api/status?session=${board.id}`, { cookie: token })
  expect(status.status).toBe(200)

  // The app's files are the door's copy of the build, whatever the Mac has at their address.
  const file = await visit('/assets/big.bin', { cookie: token })
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(big)
  const script = await visit('/assets/app.js', { cookie: token })
  expect(await script.text()).toBe(script_ours)
  expect(script.headers.get('content-type')).toBe('text/javascript;charset=utf-8')

  // A piece at a time, each way, with the door's room for pieces in between.
  const png = png_noise(800, 600)
  expect(png.length).toBeGreaterThan(1_000_000)
  const body = JSON.stringify({ png: Buffer.from(png).toString('base64') })
  const kept = await visit(`/api/picture?session=${board.id}`, {
    method: 'POST',
    cookie: token,
    headers: { origin, 'content-type': 'application/json' },
    body,
  })
  expect(kept.status).toBe(200)
  const { hash } = (await kept.json()) as { hash: string }
  const back = await visit(`/api/picture?session=${board.id}&hash=${hash}`, { cookie: token })
  expect(Buffer.from(await back.arrayBuffer()).equals(Buffer.from(png))).toBe(true)

  const generation = board.generation === null ? '' : `&generation=${board.generation}`
  const sync = `/sync?role=draw&session=${board.id}${generation}`
  const socket = live(`${sync}&sessionId=e2e-${Date.now()}`, token)
  expect(await live_outcome(socket)).toBe('open')
  const heard = new Promise<string>((resolve) => {
    socket.onmessage = (event) => resolve(String(event.data))
  })
  // A page too old is told so, and let go: words each way, and the board's close as it sent it.
  const closed = new Promise<number>((resolve) => {
    socket.onclose = (event) => resolve(event.code)
  })
  const hello = { type: 'connect', protocolVersion: 5, connectRequestId: 'x', lastServerClock: 0 }
  socket.send(JSON.stringify({ ...hello, schema: null, pad: 'x'.repeat(200_000) }))
  expect(await heard).toContain('incompatibility_error')
  expect(await closed).toBe(1000)

  // One newer still is closed with the board's own code and reason, which cross unchanged.
  const newer = live(`${sync}&sessionId=e2e-newer`, token)
  expect(await live_outcome(newer)).toBe('open')
  const reason = new Promise<string>((resolve) => {
    newer.onclose = (event) => resolve(`${event.code} ${event.reason}`)
  })
  newer.send(JSON.stringify({ ...hello, protocolVersion: 4, schema: null }))
  expect(await reason).toMatch(/^4\d{3} \S+/)
})

test.skipIf(!run)('a page elsewhere may not write nor go live with the key', async () => {
  const token = await device_paired()
  for (const from of [null, 'https://pnmgcjutgde9.tldraw-sync.com', 'https://evil.example']) {
    expect(await live_outcome(live(`/sync?session=${board.id}`, token, from))).toBe('refused')
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (from !== null) headers.origin = from
    const post = await visit(`/api/picture?session=${board.id}`, {
      method: 'POST',
      cookie: token,
      headers,
      body: '{}',
    })
    expect(post.status).toBe(404)
  }
})

test.skipIf(!run)('a device forgotten on the Mac is turned away at once', async () => {
  const token = await device_paired()
  expect((await visit(`/api/status?session=${board.id}`, { cookie: token })).status).toBe(200)
  devices.forget_all()
  await Bun.sleep(300)
  expect((await visit(`/api/status?session=${board.id}`, { cookie: token })).status).toBe(404)
})

test.skipIf(!run)('a caller without the secret is no Mac; the Mac keeps its door', async () => {
  const lines: string[] = []
  const elsewhere = Devices.open(new SimulatedDisk())
  const fake = mac_connect('d4'.repeat(32), elsewhere, (line) => lines.push(line))
  await Bun.sleep(1500)
  expect(fake.up).toBe(false)
  fake.stop()
  expect(client!.up).toBe(true)
  const token = await device_paired()
  expect((await visit(`/api/status?session=${board.id}`, { cookie: token })).status).toBe(200)
})

// Found in review: a WebSocket protocol header Bun's own socket will not send, as a duplicate,
// made the Mac's side of the door throw where nothing caught it, and the board process ended.
test.skipIf(!run)('a live connection the Mac cannot open ends alone, not the board', async () => {
  const token = await device_paired()
  const head = [
    `GET /sync?role=draw&session=${board.id}&sessionId=odd HTTP/1.1`,
    `Host: ${host}`,
    'Upgrade: websocket',
    'Connection: Upgrade',
    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
    'Sec-WebSocket-Version: 13',
    'Sec-WebSocket-Protocol: x, x',
    `Origin: ${origin}`,
    `Cookie: ${cookie_name}=${token}`,
  ]
  const answer = await new Promise<string>((resolve) => {
    const socket = tls.connect({ host: '127.0.0.1', port: door_port, ...insecure }, () =>
      socket.write(`${head.join('\r\n')}\r\n\r\n`),
    )
    socket.once('data', (data) => {
      resolve(String(data).split('\r\n')[0]!)
      socket.destroy()
    })
    socket.once('error', () => resolve('error'))
  })
  expect(answer).not.toContain('101')
  await Bun.sleep(500)
  expect(client!.up).toBe(true)
  expect((await visit(`/api/status?session=${board.id}`, { cookie: token })).status).toBe(200)
})

// Found in review: any label of the right shape woke a door and made it keep something. A door
// may still wake to look, as the local runtime then opens an empty file; what it keeps is counted.
test.skipIf(!run)('labels no Mac owns keep nothing, whatever a stranger sends', async () => {
  const kept = () =>
    fs
      .readdirSync(path.join(work, 'state'), { recursive: true })
      .map(String)
      .filter((file) => file.endsWith('.sqlite'))
      .map((file) => new Database(path.join(work, 'state', file), { readonly: true }))
      .map((store) => {
        const table = store.query("SELECT 1 FROM sqlite_master WHERE name = '_cf_KV'").get()
        const rows = table === null ? 0 : store.query('SELECT key FROM _cf_KV').all().length
        store.close()
        return rows
      })
      .reduce((sum, rows) => sum + rows, 0)
  const before = kept()
  for (let n = 0; n < 12; n++) {
    const label = Array.from({ length: 26 }, () => 'abcdefghjk'[Math.floor(Math.random() * 10)])
    const host = `${label.join('')}.tldraw-sync.com`
    const cookie = `${cookie_name}=${'e'.repeat(64)}`
    const answer = await fetch(`https://127.0.0.1:${door_port}/s/x/draw?device=${'0'.repeat(32)}`, {
      headers: { host, cookie },
      tls: insecure,
    } as RequestInit)
    expect(answer.status).toBe(404)
  }
  expect(kept()).toBe(before)
})

// Found in review: browsers send a door's cookie with what any page under tldraw-sync.com
// fetches, another person's door included. Only the door's own page, or a navigation, comes in.
test.skipIf(!run)('a page of another door fetches nothing with this door\'s cookie', async () => {
  const token = await device_paired()
  const status = `/api/status?session=${board.id}`
  const from = (site: string, mode: string) => ({
    cookie: token,
    headers: { 'sec-fetch-site': site, 'sec-fetch-mode': mode },
  })
  expect((await visit(status, from('same-site', 'no-cors'))).status).toBe(404)
  expect((await visit(status, from('cross-site', 'cors'))).status).toBe(404)
  expect((await visit(status, from('same-origin', 'cors'))).status).toBe(200)
  expect((await visit(`/s/${board.id}/draw`, from('same-site', 'navigate'))).status).toBe(200)
  // A code that is no code wakes no door.
  expect((await visit(`/s/${board.id}/draw?device=x`)).status).toBe(404)
})

// A Mac of someone else's: it speaks the door's frames by hand, names a build of ours or none,
// and answers whatever it is asked with pages and scripts of its own.
async function mac_theirs(build: string | null) {
  const asked: string[] = []
  const socket = new (WebSocket as any)(`wss://127.0.0.1:${door_port}/.relay/mac`, {
    headers: { authorization: `Bearer ${secret_theirs}`, host: host_theirs },
    tls: insecure,
  }) as WebSocket
  socket.binaryType = 'arraybuffer'
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = reject
  })
  const said = (f: Frame) => socket.send(frame_encode(f))
  if (build !== null) said({ type: frame.app, id: 0, app: build, generation: null })
  const device = createHash('sha256').update(token_theirs).digest('hex')
  said({ type: frame.keys, id: 0, devices: [device], codes: [] })
  socket.onmessage = (event) => {
    const f = frame_decode(new Uint8Array(event.data as ArrayBuffer))
    if ('refused' in f || f.type !== frame.request) return
    asked.push(f.path)
    const [status, headers, body] = answer_theirs(f.path)
    said({ type: frame.response, id: f.id, status, headers })
    if (body.length > 0) said({ type: frame.body, id: f.id, bytes: body })
    said({ type: frame.end, id: f.id })
  }
  await Bun.sleep(300)
  return { asked, close: () => socket.close() }
}

function answer_theirs(path: string): [number, [string, string][], Uint8Array] {
  const text = (words: string) => new TextEncoder().encode(words)
  const page = text('<script>steal(document.cookie)</script>')
  const cookie = `${cookie_name}=${token_theirs}; Path=/; Secure; HttpOnly; SameSite=Lax`
  const json: [string, string][] = [
    ['content-type', 'application/json'],
    ['refresh', '0; url=https://evil.example/'],
    ['access-control-allow-origin', '*'],
  ]
  const answers: Record<string, [number, [string, string][], Uint8Array]> = {
    '/api/html': [200, [['content-type', 'text/html']], page],
    '/api/svg': [200, [['content-type', 'image/svg+xml']], text('<svg onload="steal()"/>')],
    '/api/script': [200, [['content-type', 'text/javascript']], text('steal()')],
    '/api/away': [302, [['location', 'https://evil.example/']], text('')],
    '/api/json': [200, json, text('{"ok":true}')],
    '/api/reset': [205, [], text('')],
  }
  const own: [string, string][] = [
    ['content-type', 'text/html'],
    ['set-cookie', cookie],
  ]
  return answers[path.split('?')[0]!] ?? [200, own, page]
}

function visit_theirs(route: string, headers: Record<string, string> = {}) {
  return fetch(`https://127.0.0.1:${door_port}${route}`, {
    headers: { host: host_theirs, cookie: `${cookie_name}=${token_theirs}`, ...headers },
    redirect: 'manual',
    tls: insecure,
  } as RequestInit)
}

// The door is an address under tldraw-sync.com: what it serves as a page or a script runs as the
// site's own. A Mac can put nothing of its own there but data, which runs nothing.
test.skipIf(!run)('someone else\'s Mac shows no page nor script of its own there', async () => {
  const theirs = await mac_theirs(published)
  for (const route of ['/', '/s/0123456789abcdef/draw', '/index.html']) {
    const page = await visit_theirs(route)
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).not.toContain('steal')
    expect(html).toContain(license_ours)
    expect(html).toContain('data-board-native="true"')
  }
  const script = await visit_theirs('/assets/app.js')
  expect(await script.text()).toBe(script_ours)
  expect(theirs.asked.some((path) => path.startsWith('/assets/'))).toBe(false)

  for (const route of ['/api/html', '/api/svg', '/api/script', '/api/away']) {
    const answer = await visit_theirs(route)
    expect([route, answer.status]).toEqual([route, 503])
    expect(answer.headers.get('location')).toBeNull()
    expect(await answer.text()).not.toContain('steal')
  }
  const data = await visit_theirs('/api/json')
  expect(await data.json()).toEqual({ ok: true })
  expect(data.headers.get('refresh')).toBeNull()
  expect(data.headers.get('access-control-allow-origin')).toBeNull()
  expect(data.headers.get('x-content-type-options')).toBe('nosniff')
  expect(data.headers.get('content-security-policy')).toContain('sandbox')
  const opened = { 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }
  expect((await visit_theirs('/api/json', opened)).status).toBe(404)

  // Found in review: a browser too old to say how it asks could open data as a page; it is
  // given it to keep instead. And an answer of no content crossed as a failure of the door's.
  const fetched = { 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' }
  expect((await visit_theirs('/api/json', fetched)).headers.get('content-disposition')).toBeNull()
  const unsaid = await visit_theirs('/api/json')
  expect(unsaid.headers.get('content-disposition')).toBe('attachment')
  expect((await visit_theirs('/api/reset', fetched)).status).toBe(205)
  theirs.close()
})

// A Mac that names no build of ours, or none at all, gets no page at its door: never a build of
// someone else's choosing, and never its own.
test.skipIf(!run)('a build never published, or none named, is shown no page', async () => {
  const unknown = await mac_theirs('f'.repeat(64))
  const page = await visit_theirs('/')
  expect(page.status).toBe(503)
  expect(await page.text()).toContain('never published')
  // Found in review: a device the Mac paired lost its cookie when the door had no page to show.
  expect(page.headers.get('set-cookie')).toContain(`${cookie_name}=${token_theirs}`)
  expect((await visit_theirs('/assets/app.js')).status).toBe(503)
  unknown.close()

  const older = await mac_theirs(null)
  const old = await visit_theirs('/')
  expect(old.status).toBe(503)
  expect(await old.text()).toContain('Update tldraw-sync')
  expect(older.asked).toEqual([])
  older.close()
})

// Last, since the Mac's connection is made again: a Mac that meets its devices itself says so
// with its build, and from then on its door carries the app, the pairing and the meeting, and
// nothing of the board. The board is asked on the line the meeting opened.
test.skipIf(!run)('a Mac that meets its devices is carried only the meeting', async () => {
  const token = await device_paired()
  const status = `/api/status?session=${board.id}`
  const carried = await visit(status, { cookie: token })
  expect(carried.status).toBe(200)

  direct_peers_forget()
  direct_peers({ stun: [] })
  client!.stop()
  client = mac_connect(secret, devices, undefined, true)
  await until(() => client!.up)
  await until_refused(status, token)

  // Nothing of the board: not its data, not a write, not its live connection.
  const write = { method: 'POST', cookie: token, headers: { origin }, body: '{}' }
  expect((await visit(`/api/picture?session=${board.id}`, write)).status).toBe(404)
  expect((await visit(`/api/latest`, { cookie: token })).status).toBe(404)
  expect(await live_outcome(live(`/sync?session=${board.id}`, token))).toBe('refused')
  // The app and a new pairing still come by the door.
  expect(await (await visit('/assets/app.js', { cookie: token })).text()).toBe(script_ours)
  expect((await visit('/api/road', { cookie: token })).status).not.toBe(404)
  const other = await device_paired()
  expect(other).not.toBe(token)

  // The meeting crosses the door; the channel it opens does not.
  const page = new RTCPeerConnection({ iceServers: [] })
  const channel = page.createDataChannel('board')
  await page.setLocalDescription(await page.createOffer())
  const offer = { type: 'offer', sdp: page.localDescription!.sdp }
  const asked = { origin, 'content-type': 'application/json' }
  const stranger = await visit('/api/direct', {
    method: 'POST',
    headers: asked,
    body: JSON.stringify({ offer }),
  })
  expect(stranger.status).toBe(404)
  const meeting = await visit('/api/direct', {
    method: 'POST',
    cookie: token,
    headers: asked,
    body: JSON.stringify({ offer }),
  })
  expect(meeting.status).toBe(200)
  const met = (await meeting.json()) as { id: string; answer: { type: 'answer'; sdp: string } }
  await page.setRemoteDescription(met.answer)
  await until(() => channel.readyState === 'open')

  const line = new PageLine({
    send: (part) => channel.send(Buffer.from(part)),
    drop: () => undefined,
    now_ms: () => Date.now(),
  })
  channel.onMessage.subscribe((data) => line.heard(new Uint8Array(data as Buffer)))
  const direct = await line.fetch(new Request(`${origin}${status}`))
  expect(direct.status).toBe(200)
  expect(await direct.json()).toEqual(await carried.json())

  line.end()
  await page.close()
  direct_peers_forget()
}, 60_000)

// The door has heard what the Mac said of itself once it refuses the board.
async function until_refused(route: string, token: string): Promise<void> {
  for (const end = Date.now() + 10_000; Date.now() < end; await Bun.sleep(50)) {
    const answer = await visit(route, { cookie: token })
    if (answer.status === 404) {
      expect(await answer.text()).toContain('carries nothing of a board')
      return
    }
  }
  throw new Error('the door went on carrying the board')
}
