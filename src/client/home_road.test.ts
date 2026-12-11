// The page's side of the home road, against a make-believe network: a handshake server that
// answers, and a computer's own address that answers at home and is silent away.

import { expect, test } from 'bun:test'
import { HomeRoad } from './home_road'

const handshake = 'https://a2b3c4d5e6f7g8h9j2k3m4n5p6.tldraw-sync.com'
const home = 'https://k7m2p4q6r8s2.tldraw-sync.com:50443'
const ticket = 'ab'.repeat(32)

type Sent = { url: string; init: RequestInit | undefined }

function network(start: { at_home: boolean; said?: object | null }) {
  const sent: Sent[] = []
  const state = {
    at_home: start.at_home,
    said: start.said === undefined ? { home, ticket } : start.said,
    closed: false,
    slow: false,
    handshake_fault: false,
    now_ms: 0,
    tickets: 0,
  }
  const answer = (status: number, body: object) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    sent.push({ url, init })

    if (url === '/api/road') {
      if (state.handshake_fault) return answer(503, {})

      state.tickets += 1
      return answer(200, state.said ?? { home: null, ticket: null })
    }

    if (!url.startsWith(home)) return answer(200, { by: 'handshake' })

    if (!state.at_home) throw new TypeError('Load failed')

    if (state.closed) return answer(403, { code: 'road_closed' })

    if (state.slow && !url.endsWith('/api/road')) throw new DOMException('too slow', 'TimeoutError')

    return answer(200, { by: 'home' })
  }
  const noted: string[] = []
  const road = new HomeRoad({
    fetch,
    origin: handshake,
    now_ms: () => state.now_ms,
    timeout: () => new AbortController().signal,
    wait: () => new Promise((done) => setTimeout(done, 20)),
    noted: (now) => noted.push(now),
  })
  return { road, sent, state, noted }
}

const by = async (response: Response) => ((await response.json()) as { by: string }).by
const header = (one: Sent, name: string) => new Headers(one.init?.headers).get(name)

test('away from home everything goes by the handshake server, as it came', async () => {
  const { road, sent, noted } = network({ at_home: false })

  expect(await road.check()).toBe(false)
  expect(road.road).toBe('handshake')
  expect(noted).toEqual([])

  const init = { method: 'POST', body: '{}' }
  expect(await by(await road.fetch('/api/whiteboard/chat?session=1', init))).toBe('handshake')
  expect(sent.at(-1)).toEqual({ url: '/api/whiteboard/chat?session=1', init })
  expect(await road.socket(`${handshake.replace('https', 'wss')}/sync?role=draw`)).toBe(
    `${handshake.replace('https', 'wss')}/sync?role=draw`,
  )
})

test('at home the page talks to the computer, with its ticket and no cookie', async () => {
  const { road, sent, noted } = network({ at_home: true })

  expect(await road.check()).toBe(true)
  expect(road.road).toBe('home')
  expect(noted).toEqual(['home'])
  expect(sent.map((one) => one.url)).toEqual(['/api/road', `${home}/api/road`])
  expect(header(sent[1]!, 'x-board-road')).toBe(ticket)
  expect(sent[1]!.init?.credentials).toBe('omit')

  const init = { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }
  expect(await by(await road.fetch('/api/whiteboard/chat?session=1', init))).toBe('home')
  const direct = sent.at(-1)!
  expect(direct.url).toBe(`${home}/api/whiteboard/chat?session=1`)
  expect(direct.init?.method).toBe('POST')
  expect(direct.init?.body).toBe('{}')
  expect(direct.init?.credentials).toBe('omit')
  expect(header(direct, 'x-board-road')).toBe(ticket)
  expect(header(direct, 'content-type')).toBe('application/json')

  const live = await road.socket(`${handshake.replace('https', 'wss')}/sync?role=draw&session=1`)
  expect(live).toBe(`${home.replace('https', 'wss')}/sync?role=draw&session=1&road=${ticket}`)
})

test('what must stay at the handshake server stays there, at home too', async () => {
  const { road, sent } = network({ at_home: true })
  await road.check()

  for (const path of [
    '/api/devices/pair',
    '/api/devices',
    '/api/devices/code',
    '/api/road',
    '/assets/app.js',
    '//evil.example/api/status',
    'https://evil.example/api/status',
    `${handshake}/api/status`,
  ]) {
    await road.fetch(path)
    expect(sent.at(-1)!.url).toBe(path)
    expect(header(sent.at(-1)!, 'x-board-road')).toBeNull()
  }

  await road.fetch(new URL(`${handshake}/api/status`))
  expect(sent.at(-1)!.url).toBe(`${handshake}/api/status`)

  // A path that only begins like one kept at the handshake server is the road's.
  await road.fetch('/api/devices-of-mine')
  expect(sent.at(-1)!.url).toBe(`${home}/api/devices-of-mine`)
})

test('leaving home, a read goes by the handshake server at once; a write fails once', async () => {
  const { road, sent, state, noted } = network({ at_home: true })
  await road.check()
  state.at_home = false

  expect(await by(await road.fetch('/api/status?session=1'))).toBe('handshake')
  expect(sent.slice(-3).map((one) => one.url)).toContain('/api/status?session=1')
  expect(road.road).toBe('handshake')
  expect(noted).toEqual(['home', 'handshake'])

  // Home again, then out with a write in hand: it fails as a write away fails, and its retry
  // goes by the handshake server.
  state.at_home = true
  state.now_ms += 5000
  expect(await road.check()).toBe(true)
  state.at_home = false
  const write = { method: 'POST', body: '{}' }
  await expect(road.fetch('/api/whiteboard/chat', write)).rejects.toThrow('Load failed')
  expect(road.road).toBe('handshake')
  expect(await by(await road.fetch('/api/whiteboard/chat', write))).toBe('handshake')
})

test('a request the computer never took goes by the handshake server, of any kind', async () => {
  const { road, sent, state } = network({ at_home: true })
  await road.check()
  state.closed = true
  const asked = state.tickets

  const write = { method: 'POST', body: '{}' }
  expect(await by(await road.fetch('/api/whiteboard/chat', write))).toBe('handshake')
  expect(sent.slice(-2).map((one) => one.url)).toContain('/api/whiteboard/chat')
  expect(road.road).toBe('handshake')

  // A new ticket is asked for, and the road opens again with it.
  state.closed = false
  await new Promise((done) => setTimeout(done, 0))
  state.now_ms += 5000
  expect(await road.check()).toBe(true)
  expect(state.tickets).toBeGreaterThan(asked)
})

test("the page's own stop is no fault of the road", async () => {
  const stop = new AbortController()
  const sent: string[] = []
  const road = new HomeRoad({
    fetch: async (input, init) => {
      sent.push(String(input))
      if (String(input) === '/api/road') return Response.json({ home, ticket })
      if (init?.signal?.aborted) throw new DOMException('stopped', 'AbortError')
      return Response.json({})
    },
    origin: handshake,
    now_ms: () => 0,
    timeout: () => new AbortController().signal,
    wait: async () => undefined,
  })
  await road.check()
  stop.abort()

  await expect(road.fetch('/api/status', { signal: stop.signal })).rejects.toThrow('stopped')
  expect(road.road).toBe('home')
  expect(sent.at(-1)).toBe(`${home}/api/status`)
})

test('an address not worth trying is never tried', async () => {
  for (const said of [
    null,
    { home: null, ticket: null },
    { home: handshake, ticket },
    { home: 'http://k7m2p4q6r8s2.tldraw-sync.com:50080', ticket },
    { home: `${home}/path`, ticket },
    { home, ticket: 'short' },
    { home: 'not an address', ticket },
    { home: 'https://evil.example:50443', ticket },
    { home: 'https://k7m2p4q6r8s2.tldraw-sync.com.evil.example', ticket },
    { home: 'https://tldraw-sync.com', ticket },
    { home: 'https://deeper.k7m2p4q6r8s2.tldraw-sync.com', ticket },
    { home: 'https://192.168.1.20:50443', ticket },
  ]) {
    const { road, sent } = network({ at_home: true, said })
    expect(await road.check()).toBe(false)
    expect(sent.map((one) => one.url)).toEqual(['/api/road'])
    await road.fetch('/api/status')
    expect(sent.at(-1)!.url).toBe('/api/status')
  }
})

test('a check just made is not made again, and an old ticket is renewed', async () => {
  const { road, sent, state } = network({ at_home: true })

  await Promise.all([road.check(), road.check(), road.check()])
  expect(sent.length).toBe(2)

  state.now_ms += 1000
  await road.check()
  expect(sent.length).toBe(2)

  state.now_ms += 2000
  await road.check()
  expect(sent.map((one) => one.url).slice(2)).toEqual([`${home}/api/road`])

  state.now_ms += 6 * 3600 * 1000
  await road.check()
  expect(sent.map((one) => one.url).slice(3)).toEqual(['/api/road', `${home}/api/road`])
})

test('a ticket from before the computer restarted is asked for again', async () => {
  const { road, state } = network({ at_home: true })
  await road.check()

  // Restarted: the old ticket opens nothing at home, and the probe fails as a refusal does.
  state.at_home = false
  state.now_ms += 60_000
  expect(await road.check()).toBe(false)
  expect(state.tickets).toBe(2)

  state.at_home = true
  state.now_ms += 60_000
  expect(await road.check()).toBe(true)
})

test('a live connection is made again when its road is no longer the open one', async () => {
  const { road, state } = network({ at_home: false })
  let made_again = 0
  const off = road.on_turn(() => (made_again += 1))
  const through = `${handshake.replace('https', 'wss')}/sync?role=draw`

  // Opened by the handshake server, away. Coming home, it is made again; by then it is sent home.
  expect(await road.socket(through)).toBe(through)
  state.at_home = true
  state.now_ms += 60_000
  await road.check()
  expect(made_again).toBe(1)
  expect(await road.socket(through)).toContain(home.replace('https', 'wss'))

  // Checked again at home, nothing turns. Leaving, it is made again by the handshake server.
  state.now_ms += 60_000
  await road.check()
  expect(made_again).toBe(1)
  state.at_home = false
  state.now_ms += 60_000
  await road.check()
  expect(made_again).toBe(2)

  off()
  state.at_home = true
  state.now_ms += 60_000
  await road.check()
  expect(made_again).toBe(2)
})

test("a slow answer from a computer still at home is the request's own failure", async () => {
  const { road, state, noted } = network({ at_home: true })
  let made_again = 0
  road.on_turn(() => (made_again += 1))
  await road.socket(`${handshake.replace('https', 'wss')}/sync`)
  state.slow = true

  await expect(road.fetch('/api/status')).rejects.toThrow('too slow')
  await expect(road.fetch('/api/whiteboard/chat', { method: 'POST' })).rejects.toThrow('too slow')
  expect(road.road).toBe('home')
  expect(noted).toEqual(['home'])
  expect(made_again).toBe(0)
})

test("the device's own token is not sent along the road", async () => {
  const { road, sent } = network({ at_home: true })
  await road.check()

  await road.fetch('/api/whiteboard/agent/start', {
    method: 'POST',
    headers: { 'x-board-device': 'ef'.repeat(32), 'content-type': 'application/json' },
  })
  expect(sent.at(-1)!.url).toBe(`${home}/api/whiteboard/agent/start`)
  expect(header(sent.at(-1)!, 'x-board-device')).toBeNull()
  expect(header(sent.at(-1)!, 'x-board-road')).toBe(ticket)
})

test('a page last seen away takes the handshake server, not a silent address', async () => {
  const hung: Array<() => void> = []
  let asked = 0
  const road = new HomeRoad({
    fetch: async (input) => {
      if (String(input) === '/api/road') return Response.json({ home, ticket })
      asked += 1
      if (asked === 1) throw new TypeError('Load failed')
      await new Promise<void>((done) => hung.push(done))
      throw new TypeError('Load failed')
    },
    origin: handshake,
    now_ms: () => asked * 10_000,
    timeout: () => new AbortController().signal,
    wait: () => new Promise(() => undefined),
  })
  const through = `${handshake.replace('https', 'wss')}/sync`

  // The first connection learns its road, here that there is none. The next does not wait for
  // an address that says nothing: with a wait that never ends, it still gets its answer.
  expect(await road.socket(through)).toBe(through)
  expect(await road.socket(through)).toBe(through)
  hung.forEach((done) => done())
})

test("a handshake server's fault keeps the ticket; a dead ticket is replaced at once", async () => {
  const { road, state } = network({ at_home: true })
  await road.check()

  // Six hours on the ticket would be renewed, but the handshake server faults: the old one still
  // serves.
  state.handshake_fault = true
  state.now_ms += 6 * 3600 * 1000
  expect(await road.check()).toBe(true)
  expect(await by(await road.fetch('/api/status'))).toBe('home')

  // The computer restarted and says the ticket opens nothing: another is asked for in the
  // same check, however lately one was asked.
  state.handshake_fault = false
  state.closed = true
  state.now_ms += 5000
  const before = state.tickets
  const checking = road.check()
  state.closed = false
  expect(await checking).toBe(true)
  expect(state.tickets).toBe(before + 1)
})

test('a late refusal of an old ticket does not throw away the new one', async () => {
  let said = { home, ticket }
  let refuse: (() => void) | null = null
  const asked: string[] = []
  const road = new HomeRoad({
    fetch: async (input, init) => {
      const url = String(input)
      if (url === '/api/road') return Response.json(said)
      asked.push(new Headers(init?.headers).get('x-board-road') ?? '')
      if (url === `${home}/api/slow`) await new Promise<void>((done) => (refuse = done))
      const shown = new Headers(init?.headers).get('x-board-road')
      return shown === said.ticket
        ? Response.json({ by: 'home' })
        : Response.json({ code: 'road_closed' }, { status: 403 })
    },
    origin: handshake,
    now_ms: () => asked.length * 10_000,
    timeout: () => new AbortController().signal,
    wait: async () => undefined,
  })
  await road.check()

  // A request goes out with the old ticket; meanwhile a new ticket is asked for and in hand.
  const slow = road.fetch('/api/slow')
  said = { home, ticket: 'cd'.repeat(32) }
  await road.fetch('/api/status')
  await new Promise((done) => setTimeout(done, 0))
  expect(await road.check(true)).toBe(true)

  let made_again = 0
  road.on_turn(() => (made_again += 1))
  await road.socket(`${handshake.replace('https', 'wss')}/sync`)
  refuse!()
  await slow
  expect(road.road).toBe('home')
  expect(made_again).toBe(0)
  await road.fetch('/api/status')
  expect(asked.at(-1)).toBe('cd'.repeat(32))
})

// Found in review: a page's first requests were sent on before the first look at home came
// back, so at home every load had a line met for through the handshake server that home made
// needless.
test('a page\'s first request waits a moment to learn it is at home, and goes home', async () => {
  const { road, sent } = network({ at_home: true })
  expect(await by(await road.fetch('/api/status?session=1'))).toBe('home')
  expect(sent.some((one) => one.url === '/api/status?session=1')).toBe(false)

  // What the home road never carries waits for nothing.
  const fresh = network({ at_home: true })
  expect(await by(await fresh.road.fetch('/api/devices'))).toBe('handshake')
  expect(fresh.sent.map((one) => one.url)).toEqual(['/api/devices'])
})

// Found on a slow Mac of the gate's: the first look was raced against a clock (600 ms for a
// request, 300 ms for the live connection), and a computer at home that answered a moment
// later had a line met for all the same. The look is waited for whole.
test('the first look is waited for whole, however slow; one last seen away is not', async () => {
  let say: (answer: Response) => void = () => undefined
  const sent: string[] = []
  const looked: string[] = []
  const slow = new HomeRoad({
    fetch: (input) => {
      sent.push(String(input))
      if (String(input) === '/api/road') return new Promise<Response>((done) => (say = done))
      const by = String(input).startsWith(home) ? 'home' : 'handshake'
      return Promise.resolve(new Response(JSON.stringify({ by })))
    },
    origin: handshake,
    now_ms: () => 0,
    timeout: () => new AbortController().signal,
    // Any wait chosen is over long before the handshake server says where home is.
    wait: async () => undefined,
    looked: (road) => looked.push(road),
  })
  const through = `${handshake.replace('https', 'wss')}/sync`
  const read = slow.fetch('/api/status?session=1')
  const live = slow.socket(through)
  await new Promise((done) => setTimeout(done, 30))
  expect(sent).toEqual(['/api/road'])

  say(Response.json({ home, ticket }))
  expect(await by(await read)).toBe('home')
  expect(await live).toStartWith(`${home.replace('https', 'wss')}/sync?road=`)
  expect(sent.includes('/api/status?session=1')).toBe(false)
  expect(looked).toEqual(['home'])

  const waits: number[] = []
  const away = new HomeRoad({
    fetch: async (input) =>
      String(input) === '/api/road'
        ? new Promise<Response>(() => undefined)
        : new Response(JSON.stringify({ by: 'handshake' })),
    origin: handshake,
    now_ms: () => 0,
    timeout: () => new AbortController().signal,
    wait: (ms) => {
      waits.push(ms)
      return new Promise((done) => setTimeout(done, 20))
    },
    last_away: () => true,
  })
  expect(await by(await away.fetch('/api/status?session=1'))).toBe('handshake')
  expect(await away.socket(`${handshake.replace('https', 'wss')}/sync`)).toStartWith('wss://a2b3')
  expect(waits).toEqual([])
})
