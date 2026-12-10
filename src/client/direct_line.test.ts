// The page's end of its line, with the computer's side of the frames joined to it in memory
// (direct_line_fixture.ts): what a page sees of a request and of a live connection must be
// what it sees of fetch and of a WebSocket, whatever the line does under them.

import { expect, test } from 'bun:test'
import { line_silent_ms_max } from '../shared/line_parts'
import { streams_max, window_pieces } from '../shared/relay_frames'
import { line_fixture, tick } from './direct_line_fixture'

const at = 'https://handshake.example'
// What reading an answer to its end failed with, if it failed.
async function read_failure(answer: Response): Promise<unknown> {
  const reader = answer.body!.getReader()
  try {
    while (!(await reader.read()).done);
    return null
  } catch (error) {
    return error
  }
}
const bytes_of = (length: number) => new Uint8Array(length).map((_, i) => (i * 31 + 7) & 0xff)

test('a request is answered as fetch answers one, headers and body whole', async () => {
  const { line, seen, board, respond } = line_fixture()
  const said: [string, string][] = [
    ['content-type', 'a/b'],
    ['x-kept', 'yes'],
  ]
  board.answer = (one) => respond(one.id, 201, said, bytes_of(300_000))

  const answer = await line.fetch(
    new Request(`${at}/api/thing?x=1`, {
      method: 'POST',
      headers: { 'content-type': 'text/x', cookie: 'a=b', 'x-mine': '1' },
      body: bytes_of(200_000),
    }),
  )
  expect(answer.status).toBe(201)
  expect(answer.headers.get('content-type')).toBe('a/b')
  expect(answer.headers.get('x-kept')).toBe('yes')
  expect(new Uint8Array(await answer.arrayBuffer())).toEqual(bytes_of(300_000))

  expect(seen).toHaveLength(1)
  expect(seen[0]).toMatchObject({ method: 'POST', path: '/api/thing?x=1', done: true })
  expect(Buffer.concat(seen[0]!.body)).toEqual(Buffer.from(bytes_of(200_000)))
  const sent = Object.fromEntries(seen[0]!.headers)
  expect(sent).toMatchObject({ 'content-type': 'text/x', 'x-mine': '1' })
  expect(sent['content-length']).toBe('200000')
  // A cookie of the page's making is no device's: it stays behind.
  expect(sent.cookie).toBeUndefined()
  expect(line.streams_open).toBe(0)
})

test('an answer with no body has none, and a read asks with none', async () => {
  const { line, seen, board, respond } = line_fixture()

  for (const [method, status] of [['GET', 204], ['GET', 304], ['HEAD', 200]] as const) {
    board.answer = (one) => respond(one.id, status, [['x-n', '1']], new Uint8Array(0))
    const answer = await line.fetch(new Request(`${at}/api/a`, { method }))
    expect(answer.status).toBe(status)
    expect(answer.body).toBeNull()
    expect(seen.at(-1)!.body).toEqual([])
  }

  await tick()
  expect(line.streams_open).toBe(0)
})

test('an answer read slowly is sent slowly: never more in the air than its window', async () => {
  const { line, board, respond, pieces_sent } = line_fixture()
  let id = 0
  board.answer = (one) => {
    id = one.id
    respond(one.id, 200, [], bytes_of(40 * 64 * 1024))
  }

  const answer = await line.fetch(new Request(`${at}/api/big`))
  const reader = answer.body!.getReader()
  await tick()
  // Unread, the board has sent one window and waits.
  expect(pieces_sent(id)).toBe(window_pieces)

  let read = 0
  for (let i = 0; i < 5; i++) read += (await reader.read()).value!.length
  await tick()
  expect(pieces_sent(id)).toBe(window_pieces + 5)

  for (;;) {
    const next = await reader.read()
    if (next.done) break
    read += next.value.length
  }
  expect(read).toBe(40 * 64 * 1024)
  expect(line.streams_open).toBe(0)
})

test('a body is sent as the computer takes it, and says how far it has gone', async () => {
  const { line, seen } = line_fixture()
  const told: number[] = []
  const body = new Blob([bytes_of(20 * 64 * 1024 + 5)])
  const request = new Request(`${at}/api/up`, { method: 'POST', body })
  const answer = await line.fetch(request, (bytes) => told.push(bytes))

  expect(answer.status).toBe(200)
  expect(told.length).toBe(21)
  expect(told).toEqual([...told].sort((a, b) => a - b))
  expect(told.at(-1)).toBe(body.size)
  expect(Buffer.concat(seen[0]!.body).length).toBe(body.size)
})

test('a request given up is failed as fetch fails one, and the computer is told', async () => {
  const { line, seen, board } = line_fixture()
  board.answer = () => undefined
  const gone = new AbortController()
  const asked = line.fetch(new Request(`${at}/api/slow`, { signal: gone.signal }))
  await tick()
  expect(seen).toHaveLength(1)
  gone.abort()
  await expect(asked).rejects.toMatchObject({ name: 'AbortError' })
  expect(seen[0]!.cancelled).toBe(true)
  expect(line.streams_open).toBe(0)

  // Given up before it was sent: nothing crosses.
  const before = AbortSignal.abort()
  const never = line.fetch(new Request(`${at}/api/never`, { signal: before }))
  await expect(never).rejects.toMatchObject({ name: 'AbortError' })
  expect(seen).toHaveLength(1)
})

test('an answer the page stops reading is stopped at the computer', async () => {
  const { line, seen, board, respond } = line_fixture()
  board.answer = (one) => respond(one.id, 200, [], bytes_of(40 * 64 * 1024))
  const answer = await line.fetch(new Request(`${at}/api/big`))
  const reader = answer.body!.getReader()
  await reader.read()
  await reader.cancel()
  await tick()
  expect(seen[0]!.cancelled).toBe(true)
  expect(line.streams_open).toBe(0)
})

test('a request the board fails, fails; one it fails midway breaks its answer', async () => {
  const { line, computer, board, respond, fail } = line_fixture()
  board.answer = (one) => fail(one.id)
  await expect(line.fetch(new Request(`${at}/api/a`))).rejects.toBeInstanceOf(TypeError)

  board.answer = (one) => {
    respond(one.id, 200, [], bytes_of(40 * 64 * 1024))
    fail(one.id)
  }
  const answer = await line.fetch(new Request(`${at}/api/b`))
  expect(await read_failure(answer)).toBeInstanceOf(TypeError)
  expect(line.streams_open).toBe(0)
  expect(computer.streams_open).toBe(0)
})

test('when the line ends, what it carried fails; what had come whole is still read', async () => {
  const { line, board, respond, cut } = line_fixture()
  board.answer = (one) => {
    if (one.path === '/api/whole') respond(one.id, 200, [], bytes_of(1000))
  }
  const whole = await line.fetch(new Request(`${at}/api/whole`))
  const waiting = line.fetch(new Request(`${at}/api/waiting`))
  const socket = line.socket(`${at}/sync`)
  const closes: number[] = []
  socket.onclose = (event) => closes.push((event as CloseEvent).code)
  await tick()
  expect(socket.readyState).toBe(socket.OPEN)

  cut()
  await expect(waiting).rejects.toBeInstanceOf(TypeError)
  expect(closes).toEqual([1006])
  expect(socket.readyState).toBe(socket.CLOSED)
  expect((await whole.arrayBuffer()).byteLength).toBe(1000)
  expect(line.ended).toBe(true)

  // An ended line carries nothing more, and says so as fetch and a WebSocket do.
  await expect(line.fetch(new Request(`${at}/api/after`))).rejects.toBeInstanceOf(TypeError)
  const late = line.socket(`${at}/sync`)
  const late_closes: number[] = []
  late.onclose = (event) => late_closes.push((event as CloseEvent).code)
  await tick()
  expect(late_closes).toEqual([1006])
})

test('a live connection is a WebSocket to the page: its states and events', async () => {
  const { line, lives, say, close_live } = line_fixture()
  const socket = line.socket(`${at}/sync?session=a`, ['tldraw'])
  const events: string[] = []
  socket.onopen = () => events.push('open')
  const heard = (event: Event) => events.push(`heard ${(event as MessageEvent).data}`)
  socket.addEventListener('message', heard)
  socket.onerror = () => events.push('error')
  socket.onclose = (event) => {
    const { code, wasClean } = event as CloseEvent
    events.push(`close ${code} ${wasClean}`)
  }

  expect(socket.readyState).toBe(socket.CONNECTING)
  expect(() => socket.send('early')).toThrow()
  await tick()
  expect(socket.readyState).toBe(socket.OPEN)
  expect(lives[0]!.path).toBe('/sync?session=a')

  socket.send('one')
  socket.send('é'.repeat(100_000))
  say(lives[0]!.id, 'two')
  await tick()
  expect(lives[0]!.heard[0]).toBe('one')
  expect(lives[0]!.heard[1]).toBe('é'.repeat(100_000))
  expect(() => socket.close(1001)).toThrow()

  close_live(lives[0]!.id, 4001)
  await tick()
  expect(events).toEqual(['open', 'heard two', 'close 4001 true'])
  expect(socket.readyState).toBe(socket.CLOSED)
  socket.send('late')
  await tick()
  expect(lives[0]!.heard).toHaveLength(2)
  expect(line.streams_open).toBe(0)

  // Closed by the page: the computer is told, with the page's own code.
  const mine = line.socket(`${at}/sync`)
  const mine_events: string[] = []
  mine.onclose = (event) => mine_events.push(`close ${(event as CloseEvent).code}`)
  await tick()
  mine.close(3000, 'done')
  expect(mine.readyState).toBe(mine.CLOSING)
  await tick()
  expect(mine_events).toEqual(['close 3000'])
  expect(lives[1]!.heard).toEqual(['closed 3000'])
})

test('a live connection the board will not open closes as one that never connected', async () => {
  const { line, board, close_live } = line_fixture()
  board.live = (one) => close_live(one.id, 1006)
  const socket = line.socket(`${at}/sync`)
  const events: string[] = []
  socket.onerror = () => events.push('error')
  socket.onclose = (event) => events.push(`close ${(event as CloseEvent).code}`)
  await tick()
  expect(events).toEqual(['error', 'close 1011'])
  expect(line.streams_open).toBe(0)
})

// Found in review: the request after the last stream was refused, so a board with more
// pictures than streams showed some of them broken.
test('a full line is waited on: the next goes when a stream ends, first come first', async () => {
  const { line, board, seen, respond } = line_fixture()
  board.answer = () => undefined
  const asked = Array.from({ length: streams_max }, (_, i) =>
    line.fetch(new Request(`${at}/api/${i}`)),
  )
  await tick()
  expect(line.streams_open).toBe(streams_max)

  const order: string[] = []
  const waited = ['first', 'second'].map((name) =>
    line.fetch(new Request(`${at}/api/${name}`)).then((answer) => {
      order.push(name)
      return answer.status
    }),
  )
  const gone = new AbortController()
  const given_up = line.fetch(new Request(`${at}/api/given-up`, { signal: gone.signal }))
  await tick()
  // Nothing of those waiting has crossed, and one given up while it waits never does.
  expect(seen).toHaveLength(streams_max)
  gone.abort()
  await expect(given_up).rejects.toMatchObject({ name: 'AbortError' })

  board.answer = (one) => respond(one.id, 204, [], new Uint8Array(0))
  respond(seen[0]!.id, 204, [], new Uint8Array(0))
  expect((await asked[0]!).status).toBe(204)
  expect(await waited[0]!).toBe(204)
  expect(await waited[1]!).toBe(204)
  expect(order).toEqual(['first', 'second'])
  expect(seen.map((one) => one.path)).not.toContain('/api/given-up')

  // Those still waiting when the line ends fail with it.
  board.answer = () => undefined
  const more = Array.from({ length: 3 }, (_, i) => line.fetch(new Request(`${at}/api/m${i}`)))
  await tick()
  expect(line.streams_open).toBe(streams_max)
  const ended = [...asked.slice(1), ...more].map((one) => one.then(() => null, (error) => error))
  line.end()
  for (const error of await Promise.all(ended)) expect(error).toBeInstanceOf(TypeError)
})

// Found in review: an answer whose caller looked only at its status held its stream, and what
// had arrived of it, for as long as the line lasted.
test('an answer never read is let go in time, with its stream; one being read is not', async () => {
  const { line, computer, board, respond } = line_fixture(() => 0, 40)
  board.answer = (one) => respond(one.id, 200, [], bytes_of(40 * 64 * 1024))

  const unread = await line.fetch(new Request(`${at}/api/unread`))
  const slow = await line.fetch(new Request(`${at}/api/slow`))
  const reader = slow.body!.getReader()
  await reader.read()
  expect(unread.status).toBe(200)
  expect(line.streams_open).toBe(2)

  await tick(80)
  expect(line.streams_open).toBe(1)
  expect(computer.streams_open).toBe(1)
  expect(await read_failure(unread)).toBeInstanceOf(TypeError)
  let read = 64 * 1024
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    read += next.value.length
  }
  expect(read).toBe(40 * 64 * 1024)
  expect(line.streams_open).toBe(0)
})

// Found in review: back from sleep, a line that looked open went unasked until its next ping.
test('a line probed answers within the wait or is taken as gone', async () => {
  const there = line_fixture()
  there.line.probe(30)
  await tick(60)
  expect(there.line.ended).toBe(false)
  expect(there.dropped).toEqual([])

  const gone = line_fixture()
  gone.hold()
  const waiting = gone.line.fetch(new Request(`${at}/api/a`))
  gone.line.probe(30)
  await expect(waiting).rejects.toBeInstanceOf(TypeError)
  expect(gone.line.ended).toBe(true)
  expect(gone.dropped).toEqual(['silent'])
  there.line.end()
})

// Found in review: a listener of the page's that threw stopped the line midway through ending.
test('a listener that throws stops nothing: the line ends for everyone else', async () => {
  const { line, board, dropped, cut } = line_fixture()
  board.answer = () => undefined
  const reported: unknown[] = []
  const report = globalThis.reportError
  globalThis.reportError = (error: unknown) => void reported.push(error)

  const first = line.socket(`${at}/sync`)
  const second = line.socket(`${at}/sync`)
  const closes: string[] = []
  first.onclose = () => {
    throw new Error('the page slipped')
  }
  second.onclose = () => closes.push('second')
  const waiting = line.fetch(new Request(`${at}/api/a`))
  await tick()
  cut()
  globalThis.reportError = report

  await expect(waiting).rejects.toBeInstanceOf(TypeError)
  expect(closes).toEqual(['second'])
  expect(first.readyState).toBe(first.CLOSED)
  expect(reported).toHaveLength(1)
  expect(line.ended).toBe(true)
  expect(dropped).toEqual([])
})

test('a computer silent too long is taken as gone; one that answers a ping is not', async () => {
  let now = 0
  const quiet = line_fixture(() => now)
  quiet.hold()
  now = line_silent_ms_max - 1
  quiet.line.ping()
  expect(quiet.line.ended).toBe(false)
  now = line_silent_ms_max + 1
  quiet.line.ping()
  expect(quiet.line.ended).toBe(true)
  expect(quiet.dropped).toEqual(['silent'])

  // A clock put back is no silence, and stops no ping (found in review: it threw).
  const set_back = line_fixture(() => now)
  now -= 3_600_000
  set_back.line.ping()
  expect(set_back.line.ended).toBe(false)
  expect(set_back.state.to_computer).toBe(1)
  set_back.line.end()
  now += 3_600_000

  const lively = line_fixture(() => now)
  for (let i = 0; i < 10; i++) {
    now += line_silent_ms_max - 1
    lively.line.ping()
    await tick()
  }
  expect(lively.line.ended).toBe(false)
  expect(lively.dropped).toEqual([])
  lively.line.end()
})

test('a computer that breaks the rules of the line is left', () => {
  for (const bad of [[9, 9], [0, 99, 0, 0, 0, 1], [2]]) {
    const { line, dropped } = line_fixture()
    line.heard(new Uint8Array(bad))
    expect(line.ended).toBe(true)
    expect(dropped).toHaveLength(1)
  }
})
