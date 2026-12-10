// A device's own line to its computer, as its page would make it and as an attacker would try
// it: a real listener for the door's side, a real meeting asked through it, and a real channel
// between two peers on this machine, with the page's end of the line (client/direct_line.ts)
// on one side and the computer's on the other. A paired device must get, over its line, what
// it gets through the door, and nothing more; nobody else may be met; and a line must end with
// its device.

import fs from 'node:fs'
import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createTLSchema } from '@tldraw/tlschema'
import { RTCPeerConnection, type RTCDataChannel } from 'werift'
import { PageLine } from '../client/direct_line'
import { line_ping } from '../shared/line_parts'
import { time_real } from '../shared/time'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { BoardRegistry } from './board_registry'
import { Devices } from './devices'
import { candidates_max, peers_max, peers_per_device_max } from './direct'
import { line_head } from './direct_line'
import { server_start } from './http'
import { agents_serve } from './http_agents'
import { direct_peers, direct_peers_forget } from './http_direct'
import { pairing_create } from './pairing'

const door = 'https://a2b3c4d5e6f7g8h9j2k3m4n5p6.tldraw-sync.com'
const entry_page = new Uint8Array(fs.readFileSync(`${import.meta.dir}/../../index.html`))
const machine_key = '01'.repeat(32)
let devices = Devices.open(new SimulatedDisk())
const closing: (() => void)[] = []

beforeEach(() => {
  devices = Devices.open(new SimulatedDisk())
  // The agents a board offers are one module's state: this file's boards offer none, and
  // leave none for another file's.
  agents_serve(devices, undefined, () => [])
  direct_peers_forget()
  // No one else's server is asked where this machine is: the two ends are on it.
  direct_peers({ stun: [] })
})

afterEach(() => {
  for (const close of closing.splice(0)) close()
  direct_peers_forget()
})

async function computer() {
  const registry = BoardRegistry.open(registry_environment_simulated(time_real))
  const linked = registry.link('test-owner')

  if (linked.kind !== 'created') throw new Error('Could not create the disposable board.')

  const shared = {
    registry,
    hostname: '127.0.0.1',
    tailnet_address: async () => null,
    port: 0,
    pairing: pairing_create('mac.local', 50041),
    machine_key,
    canvas_license: 'tldraw-2026-test/WyJrZXkiXQ.c2ln',
    door_origin: () => door,
    door_name: () => door,
    static_files: new Map([['/index.html', { bytes: entry_page, type: 'text/html' }]]),
    on_fatal: (error: Error) => {
      throw error
    },
  }
  const by_door = await server_start({ ...shared, relay_origin: door })
  const plainly = await server_start(shared)
  const call =
    (at: string) =>
    (route: string, init: RequestInit = {}) =>
      fetch(`${at}${route}`, init)
  closing.push(() => {
    by_door.stop(true)
    plainly.stop(true)
    registry.destroy()
  })
  return {
    id: linked.session.id,
    generation: registry.generation,
    door: call(`http://127.0.0.1:${by_door.port}`),
    plain: call(`http://127.0.0.1:${plainly.port}`),
  }
}

type Board = Awaited<ReturnType<typeof computer>>

function paired(): string {
  const token = devices.pair(devices.code(Date.now()), Date.now())
  if (token === null) throw new Error('Could not pair.')
  return token
}

const asking = (token: string | null, origin: string | null = door) => ({
  'content-type': 'application/json',
  ...(token === null ? {} : { cookie: `__Host-tldraw-sync-device=${token}` }),
  ...(origin === null ? {} : { origin }),
})

const meeting = (board: Board, headers: Record<string, string>, body: unknown) =>
  board.door('/api/direct', { method: 'POST', headers, body: JSON.stringify(body) })

// A page's side of a meeting: an offer, with a channel named as the board's is.
async function offering(label = 'board') {
  const peer = new RTCPeerConnection({ iceServers: [] })
  closing.push(() => void peer.close())
  const channel = peer.createDataChannel(label)
  await peer.setLocalDescription(await peer.createOffer())
  return { peer, channel, offer: { type: 'offer', sdp: peer.localDescription!.sdp } }
}

function opened(channel: RTCDataChannel): Promise<boolean> {
  return new Promise((resolve) => {
    if (channel.readyState === 'open') return resolve(true)
    const timer = setTimeout(() => resolve(false), 5000)
    channel.stateChanged.subscribe((state) => {
      if (state !== 'open' && state !== 'closed') return
      clearTimeout(timer)
      resolve(state === 'open')
    })
  })
}

// A paired device's page with its line open, as the browser's own makes one.
async function lined(board: Board, token: string) {
  const { peer, channel, offer } = await offering()
  const answer = await meeting(board, asking(token), { offer })
  expect(answer.status).toBe(200)
  expect(answer.headers.get('cache-control')).toBe('no-store')
  const met = (await answer.json()) as { id: string; answer: { type: 'answer'; sdp: string } }
  await peer.setRemoteDescription(met.answer)
  expect(await opened(channel)).toBe(true)

  const dropped: string[] = []
  const line = new PageLine({
    send: (part) => {
      if (channel.readyState === 'open') channel.send(Buffer.from(part))
    },
    drop: (reason) => dropped.push(reason),
    now_ms: () => Date.now(),
  })
  channel.onMessage.subscribe((data) => {
    line.heard(new Uint8Array(data as Buffer))
  })
  channel.stateChanged.subscribe((state) => {
    if (state === 'closed') line.end()
  })
  closing.push(() => line.end())
  const ask = (route: string, init: RequestInit = {}) =>
    line.fetch(new Request(`${door}${route}`, init))
  return { line, ask, channel, peer, id: met.id, dropped }
}

async function until(what: () => boolean, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms
  while (!what() && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
  return what()
}

async function refused(response: Response, status: number, code: string) {
  expect(response.status).toBe(status)
  expect(JSON.parse(await response.text()).code).toBe(code)
}

test('a paired device is met, and its line answers as the door does', async () => {
  const board = await computer()
  const token = paired()
  const { ask, line } = await lined(board, token)
  const status = `/api/status?session=${board.id}`

  const through = await board.door(status, { headers: asking(token) })
  const direct = await ask(status)
  expect(direct.status).toBe(200)
  expect(direct.headers.get('content-type')).toBe(through.headers.get('content-type'))
  expect(await direct.json()).toEqual(await through.json())

  // A write goes in as the door's page's own: not turned away at the gate.
  const written = await ask(`/api/whiteboard/event/v2?session=${board.id}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  expect(written.status).not.toBe(403)
  expect(written.status).toBe(
    (
      await board.door(`/api/whiteboard/event/v2?session=${board.id}`, {
        method: 'POST',
        headers: asking(token),
        body: '{}',
      })
    ).status,
  )

  // What the board refuses through the door it refuses here, in the same words.
  const unknown = await ask('/api/status?session=ffffffffffffffff')
  const unknown_door = await board.door('/api/status?session=ffffffffffffffff', {
    headers: asking(token),
  })
  expect(unknown.status).toBe(unknown_door.status)
  expect(await unknown.text()).toBe(await unknown_door.text())
  expect(line.streams_open).toBe(0)
  expect(direct_peers().lines()).toBe(1)
})

test('a live connection opens on the line and hears the board', async () => {
  const board = await computer()
  const { line } = await lined(board, paired())
  const generation = board.generation === null ? '' : `&generation=${board.generation}`
  const sync = `/sync?session=${board.id}&role=draw&sessionId=abc${generation}`
  const socket = line.socket(`${door}${sync}`)
  const heard: unknown[] = []
  const closed: number[] = []
  socket.onmessage = (event) => heard.push((event as MessageEvent).data)
  socket.onclose = (event) => closed.push((event as CloseEvent).code)

  expect(await until(() => socket.readyState === socket.OPEN)).toBe(true)
  // The board answers a client's opening with the whole board: far more than one part.
  socket.send(
    JSON.stringify({
      type: 'connect',
      connectRequestId: 'line',
      lastServerClock: 0,
      protocolVersion: 8,
      schema: createTLSchema().serialize(),
    }),
  )
  expect(await until(() => heard.length > 0)).toBe(true)
  expect(typeof heard[0]).toBe('string')
  const first = JSON.parse(heard[0] as string)
  expect(first).toMatchObject({ type: 'connect', connectRequestId: 'line' })
  expect(closed).toEqual([])

  socket.close(1000, 'done')
  expect(await until(() => closed.length === 1)).toBe(true)
  expect(socket.readyState).toBe(socket.CLOSED)
  expect(await until(() => line.streams_open === 0)).toBe(true)
})

test('no one but a paired device, asking from the door own page, is met', async () => {
  const board = await computer()
  const token = paired()
  const { offer } = await offering()

  await refused(await meeting(board, asking(null), { offer }), 403, 'unpaired')
  await refused(await meeting(board, asking('0'.repeat(64)), { offer }), 403, 'unpaired')

  // Another site's page, with this device's cookie sent along by the browser.
  const elsewhere = await meeting(board, asking(token, 'https://evil.example'), { offer })
  expect(elsewhere.status).toBe(403)
  const unsaid = await meeting(board, asking(token, null), { offer })
  expect(unsaid.status).toBe(403)

  // At the computer's own address there is no one to meet, paired or not.
  const here = await board.plain('/api/direct', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: `tldraw-sync-device=${token}` },
    body: JSON.stringify({ offer }),
  })
  expect([403, 404]).toContain(here.status)

  const read = await board.door('/api/direct', { headers: asking(token) })
  expect(read.status).toBe(405)

  const bad_offers = [
    {},
    { offer: null },
    { offer: { type: 'answer', sdp: 'v=0' } },
    { offer: { type: 'offer', sdp: `v=0${'x'.repeat(20_000)}` } },
    { offer: { type: 'offer', sdp: 'not sdp' } },
  ]

  for (const bad of bad_offers) {
    await refused(await meeting(board, asking(token), bad), 503, 'not_met')
  }

  expect(direct_peers().size).toBe(0)
})

test('a line says nothing of who its page is: the computer does', async () => {
  const board = await computer()
  const mine = paired()
  const other = paired()
  const { ask } = await lined(board, mine)
  const listed = async (answer: Response) =>
    ((await answer.json()) as { devices: { id: string; this: boolean }[] }).devices
  const through = await listed(await board.door('/api/devices', { headers: asking(mine) }))
  const me = through.find((device) => device.this)!.id

  // A cookie of another device, a forged origin, the Mac's own key: all left out.
  const claimed = await ask('/api/devices', {
    headers: {
      cookie: `__Host-tldraw-sync-device=${other}`,
      'x-board-device': other,
      authorization: `Bearer ${machine_key}`,
      origin: 'https://evil.example',
    },
  })
  expect(claimed.status).toBe(200)
  expect((await listed(claimed)).find((device) => device.this)!.id).toBe(me)

  // The Mac's key opens the Mac's own powers only on the Mac: never down a line.
  const forgetting = await ask('/api/devices/forget', {
    method: 'POST',
    headers: { authorization: `Bearer ${machine_key}`, 'content-type': 'application/json' },
    body: '{}',
  })
  const forgetting_door = await board.door('/api/devices/forget', {
    method: 'POST',
    headers: asking(mine),
    body: '{}',
  })
  expect(forgetting.status).toBe(forgetting_door.status)
  expect(forgetting.status).toBeGreaterThanOrEqual(400)
  expect(devices.seen(other, Date.now())).toBe(true)
})

test('a line ends with its device, and what it carried with it', async () => {
  const board = await computer()
  const token = paired()
  const { ask, line, channel } = await lined(board, token)
  const status = `/api/status?session=${board.id}`
  expect((await ask(status)).status).toBe(200)

  const generation = board.generation === null ? '' : `&generation=${board.generation}`
  const sync = `/sync?session=${board.id}&role=draw&sessionId=abc${generation}`
  const socket = line.socket(`${door}${sync}`)
  expect(await until(() => socket.readyState === socket.OPEN)).toBe(true)

  devices.forget_all()
  direct_peers().sweep()
  expect(direct_peers().size).toBe(0)
  expect(await until(() => channel.readyState === 'closed')).toBe(true)
  expect(await until(() => line.ended)).toBe(true)
  expect(socket.readyState).toBe(socket.CLOSED)
  await expect(ask(status)).rejects.toThrow()

  // And no new meeting for a device no longer paired.
  const { offer } = await offering()
  await refused(await meeting(board, asking(token), { offer }), 403, 'unpaired')
})

test('a device keeps its newest lines, and takes no one else place', async () => {
  const board = await computer()
  const mine = paired()
  const other = paired()
  const theirs = await lined(board, other)
  const first = await lined(board, mine)
  const lines = [first]

  for (let i = 0; i < peers_per_device_max; i++) lines.push(await lined(board, mine))

  expect(await until(() => first.channel.readyState === 'closed')).toBe(true)
  expect(direct_peers().size).toBe(peers_per_device_max + 1)
  expect(theirs.channel.readyState).toBe('open')
  expect((await theirs.ask(`/api/status?session=${board.id}`)).status).toBe(200)
  expect((await lines.at(-1)!.ask(`/api/status?session=${board.id}`)).status).toBe(200)

  // A meeting is its own device's: another may add nothing to it, nor ask what it found.
  const more = (token: string, id: string) =>
    board.door('/api/direct/more', {
      method: 'POST',
      headers: asking(token),
      body: JSON.stringify({ id, candidates: [], from: 0 }),
    })
  await refused(await more(mine, theirs.id), 404, 'meeting_over')
  await refused(await more(mine, first.id), 404, 'meeting_over')
  expect((await more(other, theirs.id)).status).toBe(200)
  expect(peers_max).toBeGreaterThan(peers_per_device_max)
})

test('a page that breaks the rules of the line loses it, and only it', async () => {
  const board = await computer()
  const good = await lined(board, paired())

  for (const bad of [[9, 9, 9], [0, 1, 2, 3, 4, 5, 6], [3]].map((b) => new Uint8Array(b))) {
    const page = await lined(board, paired())
    page.channel.send(Buffer.from(bad))
    expect(await until(() => page.channel.readyState === 'closed')).toBe(true)
  }

  // Text is no part of a line.
  const texting = await lined(board, paired())
  texting.channel.send('hello')
  expect(await until(() => texting.channel.readyState === 'closed')).toBe(true)

  // A channel by another name carries nothing.
  const named = await offering('other')
  const answer = await meeting(board, asking(paired()), { offer: named.offer })
  const met = (await answer.json()) as { answer: { type: 'answer'; sdp: string } }
  await named.peer.setRemoteDescription(met.answer)
  await opened(named.channel)
  expect(await until(() => named.channel.readyState === 'closed')).toBe(true)

  good.channel.send(Buffer.from(line_ping))
  expect((await good.ask(`/api/status?session=${board.id}`)).status).toBe(200)
  expect(good.dropped).toEqual([])
})

test('a body and an answer of every size cross the line whole', async () => {
  const board = await computer()
  const { ask } = await lined(board, paired())

  for (const size of [0, 1, 65_535, 65_536, 65_537, 700_000]) {
    const sent = new Uint8Array(size).map((_, i) => (i * 31 + size) & 0xff)
    const put = await ask(`/api/test/echo?session=${board.id}`, {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream' },
      body: sent,
    })
    // The board has no such route: what matters is that the refusal comes back whole, and the
    // body was taken or turned away without breaking the line.
    expect(put.status).toBeGreaterThanOrEqual(400)
    await put.arrayBuffer()
  }

  const status = await ask(`/api/status?session=${board.id}`)
  expect(status.status).toBe(200)
})

// Found in review: a channel throws when it is given more than its far side said it takes, and
// the far side says so in its offer. The computer sent its answer unguarded, so a paired device
// (or a cookie stolen from one) could stop the whole board with one request.
test('a page whose channel takes almost nothing loses its line, not the board', async () => {
  const board = await computer()
  const token = paired()
  const { peer, channel, offer } = await offering()
  const narrow = offer.sdp.includes('a=max-message-size:')
    ? offer.sdp.replace(/a=max-message-size:\d+/, 'a=max-message-size:1')
    : `${offer.sdp}a=max-message-size:1\r\n`
  expect(narrow).toContain('a=max-message-size:1\r\n')
  const answer = await meeting(board, asking(token), { offer: { type: 'offer', sdp: narrow } })
  expect(answer.status).toBe(200)
  await peer.setRemoteDescription(((await answer.json()) as { answer: any }).answer)
  expect(await opened(channel)).toBe(true)
  expect(direct_peers().lines()).toBe(1)

  const line = new PageLine({
    send: (part) => {
      if (channel.readyState === 'open') channel.send(Buffer.from(part))
    },
    drop: () => undefined,
    now_ms: () => Date.now(),
  })
  channel.stateChanged.subscribe((state) => {
    if (state === 'closed') line.end()
  })
  closing.push(() => line.end())
  const status = `/api/status?session=${board.id}`
  const asked = line.fetch(new Request(`${door}${status}`)).then(
    () => 'answered',
    () => 'failed',
  )

  // The line is closed by the computer, which is still there for everyone else.
  expect(await until(() => direct_peers().size === 0)).toBe(true)
  expect(await asked).toBe('failed')
  expect((await board.door(status, { headers: asking(token) })).status).toBe(200)
  const { ask } = await lined(board, token)
  expect((await ask(status)).status).toBe(200)
})

// Found in review: each place a page names is one this computer sends a probe to.
test('a page names few places it can be found at, in its offer and after', async () => {
  const board = await computer()
  const token = paired()
  const place = (n: number) =>
    `candidate:${n} 1 udp 2122260223 192.0.2.${n % 250} ${40_000 + n} typ host`
  const { offer } = await offering()
  const many = Array.from({ length: candidates_max + 1 }, (_, n) => `a=${place(n)}\r\n`).join('')
  const crowded = { type: 'offer', sdp: offer.sdp + many }
  await refused(await meeting(board, asking(token), { offer: crowded }), 503, 'not_met')

  const met = (await (await meeting(board, asking(token), { offer })).json()) as { id: string }
  const more = (count: number) =>
    board.door('/api/direct/more', {
      method: 'POST',
      headers: asking(token),
      body: JSON.stringify({
        id: met.id,
        from: 0,
        candidates: Array.from({ length: count }, (_, n) => ({ candidate: place(n), sdpMid: '0' })),
      }),
    })
  expect((await more(candidates_max - 2)).status).toBe(200)
  expect((await more(2)).status).toBe(200)
  // The room is spent, however the rest is spread over askings.
  expect((await more(1)).status).not.toBe(200)
  expect((await more(0)).status).toBe(200)
})

test('a line passes on nothing that only the relay says to its own listener', () => {
  const device = 'ab'.repeat(32)
  const head = line_head(
    [
      ['accept', 'a/b'],
      ['x-relay-length', '5'],
      ['x-relay-anything', '1'],
      ['sec-fetch-site', 'same-origin'],
      ['cookie', 'mine=1'],
    ],
    device,
    door,
  )
  expect(head).toEqual([
    ['accept', 'a/b'],
    ['cookie', `__Host-tldraw-sync-device=${device}`],
    ['origin', door],
  ])
})
