// The page's road to its computer from away, with meetings a test decides and real lines
// joined in memory (direct_line_fixture.ts): when a line is met for, what a request does while
// there is none, and that a network in the way is never gone round by the handshake server.

import { expect, test } from 'bun:test'
import { direct_why, found_in, found_read, why_words, blocked_words } from '../shared/direct_why'
import { line_fixture, tick } from './direct_line_fixture'
import type { Met } from './direct_meet'
import { DirectRoad, line_bound, type DirectState } from './direct_road'

const origin = 'https://handshake.example'

// A road whose meetings come out as the test says next, and whose waits end when it says.
function road_fixture(first: 'line' | Met = 'line') {
  const lines: ReturnType<typeof line_fixture>[] = []
  const waits: { ms: number; end: () => void }[] = []
  const handshake: string[] = []
  const noted: DirectState[] = []
  // The clock runs on only when a test says: a line "lasts" by the test moving it.
  const state = { next: first as 'line' | Met | 'throws' | 'never', meetings: 0, now: 100_000 }

  const road = new DirectRoad({
    origin,
    fetch: async (input) => {
      handshake.push(String(input))
      return new Response('handshake', { status: 200 })
    },
    meet: async (ended) => {
      state.meetings += 1
      const next = state.next
      if (next === 'throws') throw new Error('no network')
      if (next === 'never') return new Promise<Met>(() => undefined)
      if (next !== 'line') return next
      const made = line_fixture()
      lines.push(made)
      const cut = made.cut
      made.cut = () => {
        cut()
        ended()
      }
      return { line: made.line, close: made.cut, took_ms: 1 }
    },
    wait: (ms) => new Promise<void>((end) => waits.push({ ms, end })),
    now_ms: () => state.now,
    noted: (now) => noted.push(now),
  })

  return { road, lines, waits, handshake, noted, state }
}

const blocked: Met = { why: 'no_way_between' }
const text = async (answer: Promise<Response>) => (await answer).text()
const failed = (promise: Promise<unknown>) => promise.then(() => null, (error: unknown) => error)

test('only the board\'s own api goes down the line', () => {
  for (const path of ['/api/latest', '/api/picture/abc?x=1', '/api/devices', '/api/roads']) {
    expect(line_bound(path, origin)).toBe(path)
    // However the page names it: its own address in full, a URL, a Request.
    expect(line_bound(origin + path, origin)).toBe(path)
    expect(line_bound(new URL(origin + path), origin)).toBe(path)
    expect(line_bound(new Request(origin + path), origin)).toBe(path)
  }
  const stays = [
    '/api/road',
    '/api/road?x=1',
    '/api/direct',
    '/api/direct/more',
    '/api/devices/pair',
    '/api/devices/cookie',
    '/assets/app.js',
    '/',
    'https://other.example/api/latest',
    '//other.example/api/latest',
    'http://handshake.example/api/latest',
    `${origin}/api/direct`,
    `${origin}/assets/app.js`,
    'not an address',
  ]
  for (const path of stays) expect(line_bound(path, origin)).toBeNull()
  expect(line_bound(new URL('https://other.example/api/latest'), origin)).toBeNull()
  expect(line_bound(new Request('https://other.example/api/latest'), origin)).toBeNull()
})

test('a request named by a URL or a Request goes down the line like any other', async () => {
  const { road, lines, handshake } = road_fixture()
  expect(await text(road.fetch(new URL(`${origin}/api/a?x=1`)))).toBe('/api/a?x=1')
  const request = new Request(`${origin}/api/b`, { method: 'POST', body: 'words' })
  expect(await text(road.fetch(request))).toBe('/api/b')
  expect(handshake).toEqual([])
  const sent = lines[0]!.seen.find((one) => one.path === '/api/b')!
  expect(Buffer.concat(sent.body).toString()).toBe('words')
  expect(sent.method).toBe('POST')
})

// Found in review: a caller's own time limit was not heard while its request waited for a line.
test('a request given up while its line is met for fails then, not later', async () => {
  const { road, state } = road_fixture()
  state.next = 'never'
  const gone = new AbortController()
  const asked = failed(road.fetch('/api/a', { signal: gone.signal }))
  await tick()
  gone.abort()
  expect(await asked).toMatchObject({ name: 'AbortError' })
  const before = failed(road.fetch('/api/b', { signal: AbortSignal.abort() }))
  expect(await before).toMatchObject({ name: 'AbortError' })
  expect(state.meetings).toBe(1)
})

test('the first request meets for a line; those made meanwhile wait for the same', async () => {
  const { road, lines, handshake, noted, state } = road_fixture()
  expect(road.now).toEqual({ at: 'idle' })

  const answers = await Promise.all([
    text(road.fetch('/api/a')),
    text(road.fetch('/api/b', { method: 'POST', body: 'x' })),
    text(road.fetch('/api/c')),
  ])
  expect(answers).toEqual(['/api/a', '/api/b', '/api/c'])
  expect(state.meetings).toBe(1)
  expect(lines).toHaveLength(1)
  expect(handshake).toEqual([])
  expect(noted).toEqual([{ at: 'meeting' }, { at: 'open' }])
  expect(road.open).toBe(true)

  // What is not the board's goes by the handshake server, line or no line.
  expect(await text(road.fetch('/api/road'))).toBe('handshake')
  expect(await text(road.fetch('https://elsewhere.example/x'))).toBe('handshake')
  expect(handshake).toEqual(['/api/road', 'https://elsewhere.example/x'])
  // A write's body is read before it is sent, so it may follow a read asked after it.
  expect(lines[0]!.seen.map((one) => one.path).sort()).toEqual(['/api/a', '/api/b', '/api/c'])
})

test('a network in the way fails the request, and the handshake server is not asked', async () => {
  const { road, handshake, noted, waits, state } = road_fixture(blocked)

  expect(await failed(road.fetch('/api/a'))).toBeInstanceOf(TypeError)
  const write = road.fetch('/api/b', { method: 'POST', body: 'x' })
  expect(await failed(write)).toBeInstanceOf(TypeError)
  expect(handshake).toEqual([])
  expect(road.now).toEqual({ at: 'blocked', why: 'no_way_between' })
  // Asked twice, met for once: the next meeting waits its turn.
  expect(state.meetings).toBe(1)
  expect(waits.map((wait) => wait.ms)).toEqual([1000])

  // The live connection fails here too, as one that could not connect.
  await road.socket(`${origin}/sync`)
  const socket = road.live(`${origin}/sync`)!
  const closes: number[] = []
  socket.onclose = (event) => closes.push((event as CloseEvent).code)
  await tick()
  expect(closes).toEqual([1006])
  expect(handshake).toEqual([])
  expect(noted.at(-1)).toEqual({ at: 'blocked', why: 'no_way_between' })
})

test('a blocked line is tried again after waits that grow, and opens when it can', async () => {
  const { road, waits, state, noted } = road_fixture(blocked)
  await failed(road.fetch('/api/a'))

  for (const expected of [1000, 3000, 8000, 20_000, 60_000, 60_000]) {
    expect(waits.at(-1)!.ms).toBe(expected)
    const meetings = state.meetings
    waits.at(-1)!.end()
    await tick()
    expect(state.meetings).toBe(meetings + 1)
  }

  state.next = 'line'
  let turned = 0
  road.on_turn(() => (turned += 1))
  await road.socket(`${origin}/sync`)
  expect(turned).toBe(0)
  waits.at(-1)!.end()
  await tick()
  expect(road.open).toBe(true)
  expect(noted.at(-1)).toEqual({ at: 'open' })
  // The live connection that could not be made is made again, now there is a line.
  expect(turned).toBe(1)
  expect(await text(road.fetch('/api/a'))).toBe('/api/a')
})

test('the page in sight again tries at once, and the wait cut short ends nothing', async () => {
  const { road, waits, state } = road_fixture(blocked)
  road.look()
  // Nothing has asked for the line yet: looking makes no meeting.
  expect(state.meetings).toBe(0)

  await failed(road.fetch('/api/a'))
  expect(state.meetings).toBe(1)
  road.look()
  await tick()
  expect(state.meetings).toBe(2)
  expect(waits.map((wait) => wait.ms)).toEqual([1000, 3000])

  // The first wait, ending late, neither meets again nor ends the second.
  waits[0]!.end()
  await tick()
  expect(state.meetings).toBe(2)
  await failed(road.fetch('/api/b'))
  expect(state.meetings).toBe(2)
  waits[1]!.end()
  await tick()
  expect(state.meetings).toBe(3)
})

test('no meeting had: the handshake server answers, and a later request asks anew', async () => {
  for (const next of [{ unmet: 'now' } as Met, 'throws' as const]) {
    const { road, handshake, waits, state } = road_fixture()
    state.next = next
    expect(await text(road.fetch('/api/a'))).toBe('handshake')
    expect(road.now).toEqual({ at: 'unmet' })
    expect(await text(road.fetch('/api/b'))).toBe('handshake')
    expect(state.meetings).toBe(1)
    expect(handshake).toEqual(['/api/a', '/api/b'])
    expect(road.live(`${origin}/sync`)).toBeNull()

    // The wait over, nothing is met for until something wants the line.
    waits[0]!.end()
    await tick()
    expect(state.meetings).toBe(1)
    state.next = 'line'
    expect(await text(road.fetch('/api/c'))).toBe('/api/c')
    expect(state.meetings).toBe(2)
  }
})

test('an address no line is made from is asked once; the handshake server answers', async () => {
  const { road, handshake, waits, state } = road_fixture({ unmet: 'off' })
  expect(await text(road.fetch('/api/a'))).toBe('handshake')
  expect(await text(road.fetch('/api/b'))).toBe('handshake')
  road.look()
  await tick()
  expect(state.meetings).toBe(1)
  expect(waits).toEqual([])
  expect(road.now).toEqual({ at: 'off' })
  expect(handshake).toEqual(['/api/a', '/api/b'])
  expect(road.live(`${origin}/sync`)).toBeNull()
})

test('a line lost is met for again at once; a read is made again, a write is not', async () => {
  const { road, lines, state, noted } = road_fixture()
  await text(road.fetch('/api/first'))
  lines[0]!.board.answer = () => undefined

  const read = road.fetch('/api/read')
  const write = road.fetch('/api/write', { method: 'POST', body: 'once' })
  await tick()
  state.now += 60_000
  expect(lines[0]!.seen.map((one) => one.path)).toEqual(['/api/first', '/api/read', '/api/write'])

  lines[0]!.cut()
  expect(await text(read)).toBe('/api/read')
  expect(await failed(write)).toBeInstanceOf(TypeError)
  expect(state.meetings).toBe(2)
  expect(lines[1]!.seen.map((one) => one.path)).toEqual(['/api/read'])
  expect(noted.map((now) => now.at)).toEqual(['meeting', 'open', 'idle', 'meeting', 'open'])
})

test('a read given up is not made again, nor one whose new line cannot be had', async () => {
  const { road, lines, state } = road_fixture()
  await text(road.fetch('/api/first'))
  lines[0]!.board.answer = () => undefined

  const gone = new AbortController()
  const given_up = road.fetch('/api/a', { signal: gone.signal })
  const stranded = road.fetch('/api/b')
  await tick()
  gone.abort()
  expect(await failed(given_up)).toMatchObject({ name: 'AbortError' })

  state.next = blocked
  state.now += 60_000
  lines[0]!.cut()
  expect(await failed(stranded)).toBeInstanceOf(TypeError)
  expect(lines).toHaveLength(1)
  expect(road.now).toEqual({ at: 'blocked', why: 'no_way_between' })
})

test('the live connection is made on the line, and only the board\'s own', async () => {
  const { road, lines } = road_fixture()
  expect(road.live(`${origin}/sync`)).toBeNull()
  const sync = 'wss://handshake.example/sync?a=1'
  expect(await road.socket(sync)).toBe(sync)

  expect(road.live('wss://other.example/sync')).toBeNull()
  expect(road.live('wss://handshake.example/other')).toBeNull()
  expect(road.live('not an address')).toBeNull()

  const socket = road.live('wss://handshake.example/sync?a=1', ['p'])!
  await tick()
  expect(socket.readyState).toBe(socket.OPEN)
  expect(lines[0]!.lives[0]!.path).toBe('/sync?a=1')
})

// Found in review: a line at rest was met for again the moment it closed, and one with the
// live connection on it never closed at all.
test('a line at rest closes once nothing is on it, and is not met for until wanted', async () => {
  const { road, lines, waits, state } = road_fixture()
  await text(road.fetch('/api/a'))
  lines[0]!.board.answer = () => undefined
  const busy = road.fetch('/api/busy', { method: 'POST', body: 'x' })
  await tick()

  road.rest()
  road.rest()
  await tick()
  // Something is still on it: it is looked at again, by one looker.
  expect(road.open).toBe(true)
  expect(waits.map((wait) => wait.ms)).toEqual([2000])
  lines[0]!.respond(lines[0]!.seen.at(-1)!.id, 204, [], new Uint8Array(0))
  expect((await busy).status).toBe(204)
  waits[0]!.end()
  await tick()
  expect(lines[0]!.line.ended).toBe(true)
  expect(road.open).toBe(false)
  state.now += 60_000
  road.look()
  await tick()
  expect(state.meetings).toBe(1)

  expect(await text(road.fetch('/api/again'))).toBe('/api/again')
  expect(lines).toHaveLength(2)
  expect(state.meetings).toBe(2)

  // Wanted again before it closed: it stays.
  road.rest()
  await tick()
  expect(lines[1]!.line.ended).toBe(true)
  expect(await text(road.fetch('/api/more'))).toBe('/api/more')
  lines[2]!.board.answer = () => undefined
  const held = failed(road.fetch('/api/held'))
  await tick()
  road.rest()
  void road.fetch('/api/wanted').catch(() => undefined)
  waits.at(-1)!.end()
  await tick()
  expect(lines[2]!.line.ended).toBe(false)
  state.next = blocked
  state.now += 60_000
  lines[2]!.cut()
  expect(await held).toBeInstanceOf(TypeError)
})

// Found in review: three pages of one device closed each other's lines in turn, each asking
// again at once, some eighty meetings a page in a third of a second.
test('a line that hardly lasted is met for after waits that grow, never at once', async () => {
  const { road, lines, waits, state, handshake } = road_fixture()
  await text(road.fetch('/api/a'))

  for (const [n, expected] of [1000, 3000, 8000, 20_000, 60_000, 60_000].entries()) {
    state.now += 100
    lines.at(-1)!.cut()
    await tick()
    // Lost, and nothing met for yet. What is asked meanwhile waits for the next line: it is
    // not sent by the handshake server, which carries nothing of the board.
    expect(state.meetings).toBe(n + 1)
    expect(waits.at(-1)!.ms).toBe(expected)
    const meanwhile = text(road.fetch(`/api/meanwhile-${n}`))
    await tick()
    expect(handshake).toEqual([])
    waits.at(-1)!.end()
    expect(await meanwhile).toBe(`/api/meanwhile-${n}`)
    expect(state.meetings).toBe(n + 2)
    expect(road.open).toBe(true)
  }

  // One that lasted is met for at once, and the waits begin again from the least.
  state.now += 60_000
  lines.at(-1)!.cut()
  await tick()
  expect(road.open).toBe(true)
  state.now += 100
  lines.at(-1)!.cut()
  await tick()
  expect(waits.at(-1)!.ms).toBe(1000)
})

test('back in sight, an open line is asked whether the computer is still there', async () => {
  const { road, lines } = road_fixture()
  await text(road.fetch('/api/a'))
  const sent = lines[0]!.state.to_computer
  road.look()
  await tick()
  expect(lines[0]!.state.to_computer).toBe(sent + 1)
  expect(road.open).toBe(true)
  lines[0]!.cut()
})

test('where each side was found says why they could not meet', () => {
  const host4 = 'candidate:1 1 udp 2122260223 192.168.1.5 51000 typ host generation 0'
  const name = 'candidate:1 1 udp 2122260223 a1b2c3d4-0000.local 51000 typ host'
  const host6 = 'candidate:2 1 UDP 2122197247 2a02:8109::1 51001 typ host'
  const out4 = 'candidate:3 1 udp 1686052607 203.0.113.9 51002 typ srflx raddr 0.0.0.0 rport 0'
  const tcp = 'candidate:4 1 tcp 1518280447 192.168.1.5 9 typ host tcptype active'
  const relay = 'candidate:5 1 udp 41885439 198.51.100.2 3478 typ relay raddr 0.0.0.0 rport 0'

  expect(found_read(host4)).toEqual({ kind: 'host', v6: false })
  expect(found_read(name)).toEqual({ kind: 'host', v6: false })
  expect(found_read(host6)).toEqual({ kind: 'host', v6: true })
  expect(found_read(out4)).toEqual({ kind: 'outside', v6: false })
  expect(found_read(relay)).toEqual({ kind: 'other', v6: false })
  for (const bad of [tcp, '', 'candidate:', 'candidate:1 1 udp 1 1.2.3.4 5', 'typ host']) {
    expect(found_read(bad)).toBeNull()
  }

  const sdp = ['v=0', `a=${host4}`, 'a=ice-ufrag:x', `a=${out4}`, `a=${tcp}`, ''].join('\r\n')
  expect(found_in(sdp)).toEqual([
    { kind: 'host', v6: false },
    { kind: 'outside', v6: false },
  ])
  expect(found_in('')).toEqual([])

  const of = (...lines: string[]) => lines.map((line) => found_read(line)!)
  expect(direct_why(of(host4, out4), [])).toBe('computer_unseen')
  expect(direct_why(of(host4), of(host4, out4))).toBe('web_only')
  expect(direct_why(of(name), of(host4, host6, out4))).toBe('web_only')
  expect(direct_why(of(host4, out4), of(host4, out4))).toBe('no_way_between')
  expect(direct_why(of(host4, out4), of(host4, host6, out4))).toBe('no_way_between')
  expect(direct_why(of(host6), of(host6, out4))).toBe('turned_away')
  expect(direct_why(of(host6, out4), of(host4))).toBe('no_way_between')

  const network = 'Your computer cannot be reached from this network. '
  for (const why of Object.keys(why_words) as (keyof typeof why_words)[]) {
    const mine = why === 'pages_full' || why === 'browser_cannot'
    // What is not the network's doing does not blame it.
    expect(blocked_words(why).startsWith(network)).toBe(!mine)
    expect(blocked_words(why)).toEndWith('.')
    expect(blocked_words(why)).not.toMatch(/[·—/]/)
  }
})

// Left open by a review: a video sent down the line was first read whole into memory, as part
// of a request. A blob is handed to the line as it is, and cut from as it goes.
test('a blob sent down the line goes as it is, with its kind and its length', async () => {
  const { road, lines } = road_fixture()
  const video = new Blob([new Uint8Array(300_000).fill(7)], { type: 'video/mp4' })
  const told: number[] = []
  const init = { method: 'POST', headers: { 'x-name': 'clip' }, body: video }
  const answer = await road.fetch('/api/video?session=1', init, (bytes) => told.push(bytes))
  expect(answer.status).toBe(200)

  const sent = lines[0]!.seen[0]!
  const headers = Object.fromEntries(sent.headers)
  expect(headers['content-type']).toBe('video/mp4')
  expect(headers['content-length']).toBe('300000')
  expect(headers['x-name']).toBe('clip')
  expect(Buffer.concat(sent.body).equals(Buffer.from(await video.arrayBuffer()))).toBe(true)
  expect(told.at(-1)).toBe(300_000)
  expect(told.length).toBeGreaterThan(1)
})
