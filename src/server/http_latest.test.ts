// The latest route on real boards of a registry: its answers beside the news of the list of
// boards, what one agent asked another left out, pages carried, boards by when they were
// touched, closed boards opened a few at a request, and the route behind the server's own handshake
// server.

import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { about_valid } from '../shared/board_about'
import { agents_now_valid } from '../shared/board_agents_now'
import { ask_days_valid, asks_valid, type Ask } from '../shared/board_asks'
import { latest_valid, path_latest, type Latest } from '../shared/board_latest'
import { initial_member } from '../shared/board_member'
import type { BoardNews } from '../shared/board_news'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import type { Board } from './board'
import { BoardRegistry, board_idle_close_ms } from './board_registry'
import { server_start, static_files_load } from './http'
import { latest_opens_max, latest_response } from './http_latest'
import { sessions_list_response } from './http_sessions'
import { settings_serve } from './http_settings'
import { pairing_create } from './pairing'

const hash = '1'.repeat(16)
const sprocket = { id: `m-${'a'.repeat(16)}-1`, label: 'Sprocket' }
let made = 0

const request_id = () => {
  made += 1
  return `00000000-${made.toString(16).padStart(4, '0')}-7aaa-8000-000000000000`
}

// A board with an agent of its own, unless it is to outlive a restart, which a link's key must.
function board_make(registry: BoardRegistry, name: string, linked = true): Board {
  const created = registry.create(name, linked ? `owner-${name}` : undefined)

  if (created.kind !== 'created') throw new Error('The list is full.')

  const lookup = registry.board(created.session.id)

  if (lookup.kind !== 'board') throw new Error('The board did not open.')

  return lookup.board
}

// A person's words sent at one time and answered at another, as the board's agent would.
function answered(board: Board, sent_ms: number, at_ms: number, reply: string, page?: object) {
  const request = { request_id: request_id(), text: 'Do it', include_sketch: false, ...page }
  const event = board.events.queue('sketch_notify', hash, sent_ms, crypto.randomUUID(), request)

  if (typeof event === 'string') throw new Error(event)

  expect(board.events.poll()).toMatchObject([{ id: event.id }])
  expect(board.events.ack(event.id, 'received')).toMatchObject({ state: 'received' })
  const at = { revision: 0, now_ms: at_ms }
  const ended = board.events.ack(event.id, 'updated', reply, at, initial_member.id)
  expect(ended).toMatchObject({ state: 'updated', answered_at_ms: at_ms })
}

const latest_read = async (registry: BoardRegistry) => {
  const response = latest_response(registry)
  expect(response.headers.get('cache-control')).toBe('no-store')
  const latest: unknown = await response.json()

  if (!latest_valid(latest)) throw new Error('The route sent what a page refuses.')

  // Where and when each board is placed; what it is about has a test of its own.
  return { ...latest, boards: latest.boards.map(({ id, at_ms }) => ({ id, at_ms })) }
}
const news_read = async (registry: BoardRegistry) =>
  (await sessions_list_response(registry).json()).news as Record<string, BoardNews>

// One board's entries as its news names them: by place among its answers, newest first.
const places = (latest: Latest, id: string) =>
  latest.entries
    .filter((entry) => entry.board === id)
    .sort((a, b) => b.seq - a.seq)
    .map(({ seq, chat }) => [seq, chat])

test('the latest answers are the ones the news counts, with words, page and time', async () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const now_ms = time.now_ms()
  const board = board_make(registry, 'Plans')
  const id = board.session
  const page = { page: 'page:two', page_name: 'Second thoughts' }
  answered(board, now_ms + 10, now_ms + 20, '## Drawn\n\nThe header is in.', page)
  answered(board, now_ms + 30, now_ms + 60, 'Moved it.\n\nComments on shapes:\n1. [shape:a] Here')
  const key = request_id()
  expect(board.events.say(key, 'By the way: tests pass', now_ms + 40, sprocket)).toMatchObject({
    answer_seq: 3,
  })

  // What one agent asked another is answered between them: no news, and no entry.
  const asking = { request_id: request_id(), text: 'Measure it', include_sketch: false }
  const between = { by: sprocket, to: initial_member }
  const asked = board.events.ask(between, hash, now_ms + 50, crypto.randomUUID(), asking)

  if (typeof asked === 'string') throw new Error(asked)

  expect(board.events.poll(initial_member)).toMatchObject([{ id: asked.id }])
  expect(board.events.ack(asked.id, 'received')).toMatchObject({ state: 'received' })
  const at = { revision: 0, now_ms: now_ms + 90 }
  const told = board.events.ack(asked.id, 'updated', 'Measured.', at)
  expect(told).toMatchObject({ answer_seq: 4, asked: { by: sprocket } })

  const latest = await latest_read(registry)
  const news = await news_read(registry)
  expect(places(latest, id)).toEqual((news[id] ?? []).map((answer) => [...answer]))
  const first = { board: id, seq: 1, chat: 'initial', who: 'Agent' }
  expect(latest.entries).toEqual([
    {
      board: id,
      seq: 2,
      chat: 'initial',
      who: 'Agent',
      text: 'Moved it.',
      page: null,
      page_name: null,
      at_ms: now_ms + 60,
    },
    {
      board: id,
      seq: 3,
      chat: sprocket.id,
      who: 'Sprocket',
      text: 'By the way: tests pass',
      page: null,
      page_name: null,
      at_ms: now_ms + 40,
    },
    { ...first, text: 'Drawn', ...page, at_ms: now_ms + 20 },
  ])
  expect(JSON.stringify(latest)).not.toContain('Measured')
  expect(JSON.stringify(latest)).not.toContain('The header is in')
  registry.destroy()
})

test('boards come most recently touched first, and closed ones open a few at a time', async () => {
  const time = new VirtualTime()
  const env = registry_environment_simulated(time)
  const registry = BoardRegistry.open(env)
  const now_ms = time.now_ms()
  const [quiet, asked, answering] = ['Quiet', 'Asked', 'Answering'].map((name) =>
    board_make(registry, name, false),
  )
  const closed = registry.create('Closed')

  if (closed.kind !== 'created') throw new Error('The list is full.')

  // One board answered, one only sent words, one neither: each is placed by its last touch.
  answered(answering!, now_ms + 100, now_ms + 300, 'Done.')
  const waiting = { request_id: request_id(), text: 'Anyone?', include_sketch: false }
  asked!.events.queue('sketch_notify', hash, now_ms + 500, crypto.randomUUID(), waiting)
  const open_count = registry.open_count()
  const latest = await latest_read(registry)

  expect(latest.boards.slice(0, 2)).toEqual([
    { id: asked!.session, at_ms: now_ms + 500 },
    { id: answering!.session, at_ms: now_ms + 300 },
  ])
  expect(latest.boards).toHaveLength(registry.list().length)
  expect(latest.boards).toContainEqual({ id: quiet!.session, at_ms: now_ms })
  const made_ms = closed.session.created_at_ms
  expect(latest.boards).toContainEqual({ id: closed.session.id, at_ms: made_ms })
  expect(latest.entries.map((entry) => entry.board)).toEqual([answering!.session])
  // The closed board was read, and closed again: Home keeps no board open.
  expect(registry.board_open(closed.session.id)).toBeNull()
  expect(registry.summary(closed.session.id)?.touched_ms).toBe(made_ms)
  expect(registry.open_count()).toBe(open_count)

  // After a restart nothing is in memory. Each request reads two boards, so the answers of
  // every board are back within a few requests, and no request reads them all at once.
  registry.close()
  const again = BoardRegistry.open(env)
  const kept = again.open_count()
  const cold = await latest_read(again)
  expect(again.list().map(({ id }) => again.summary(id) !== null)).toEqual([
    true,
    true,
    true,
    false,
    false,
  ])
  expect(latest_opens_max).toBe(2)
  expect(cold.entries).toEqual([])
  expect(cold.boards).toHaveLength(again.list().length)
  await latest_read(again)
  const warm = await latest_read(again)
  expect(again.open_count()).toBe(kept)
  expect(warm.entries.map((entry) => entry.board)).toEqual([answering!.session])
  expect(warm.boards[0]).toEqual({ id: asked!.session, at_ms: now_ms + 500 })
  again.destroy()
})

// Every board Home read stayed open, and Home read them all. Now a board closes when nobody
// uses it, and Home tells of it as it was: the same answers, asks and days as were it open.
test('a closed board is told of as it was, and Home opens none to tell of it', async () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const now_ms = time.now_ms()
  const board = board_make(registry, 'Plans')
  const id = board.session
  answered(board, now_ms + 10, now_ms + 20, 'Title: Header colour\n\nIt is green.')
  const waiting = { request_id: request_id(), text: 'Sort the notes', include_sketch: false }
  board.events.queue('sketch_notify', hash, now_ms + 30, crypto.randomUUID(), waiting)
  const listened = board_make(registry, 'Listened')
  answered(listened, now_ms + 40, now_ms + 50, 'Drawn.')
  registry.subscribe(listened.session, () => {})
  const read = async () => JSON.stringify(await latest_response(registry).json())
  const later = (ms: number) => {
    const until_ms = time.now_ms() + ms

    while (time.run_next(until_ms)) {}

    expect(registry.boards_close_idle()).toEqual([])
  }

  later(1)
  const open = await read()
  const news = await news_read(registry)
  later(board_idle_close_ms)
  expect(registry.board_open(id)).toBeNull()
  expect(registry.board_open(listened.session)).not.toBeNull()
  const closed = await read()
  expect(closed).toBe(open)
  expect(await news_read(registry)).toEqual(news)
  expect(registry.board_open(id)).toBeNull()
  expect(Object.keys(news)).toEqual([id, listened.session])

  // Eight days on, the answered asks are done and past their week: gone, as from an open board.
  const titles = (latest: string) => JSON.parse(latest).asks.map((ask: Ask) => ask.title)
  expect(titles(closed)).toEqual(['Do it', 'Sort the notes', 'Header colour'])
  later(8 * 24 * 3_600_000)
  const aged = await read()
  expect(titles(aged)).toEqual(['Sort the notes'])
  registry.board(id)
  expect(await read()).toBe(aged)
  registry.destroy()
})

test('the agents that are there are told of, at work or idle, and none that are away', async () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const now_ms = time.now_ms()
  const [busy, idle, away] = ['Busy', 'Idle', 'Away'].map((name) => board_make(registry, name))
  const agents_read = async () => {
    const { agents } = (await latest_response(registry).json()) as { agents: unknown }

    if (!agents_now_valid(agents)) throw new Error('The route sent agents a page refuses.')

    return agents.map(({ board, name, state, text, since_ms }) => [
      board,
      name,
      state,
      text,
      since_ms,
    ])
  }

  // Nobody listens yet: a board's agent that is not there is not on the list.
  expect(await agents_read()).toEqual([])

  for (const board of [busy!, idle!, away!]) {
    const asking = { request_id: request_id(), text: 'Draw it', include_sketch: false }
    const event = board.events.queue('sketch_notify', hash, now_ms + 7, crypto.randomUUID(), asking)

    if (typeof event === 'string') throw new Error(event)

    if (board === idle) continue

    expect(board.events.poll()).toMatchObject([{ id: event.id }])
    expect(board.events.ack(event.id, 'received')).toMatchObject({ state: 'received' })
    const working = board.events.ack(event.id, 'working', 'Drawing the header')
    expect(working).toMatchObject({ state: 'working' })
  }

  const left = [busy!, idle!].map((board) => registry.subscribe(board.session, () => {}))
  const name = initial_member.label
  expect(await agents_read()).toEqual([
    [busy!.session, name, 'working', 'Drawing the header', now_ms + 7],
    [idle!.session, name, 'idle', '', 0],
  ])

  // One that stops listening in the middle of its work is no longer told of.
  left[0]?.()
  expect(await agents_read()).toEqual([[idle!.session, name, 'idle', '', 0]])
  registry.destroy()
})

test('each board comes with what it is about, from its folder, and its pages', async () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-latest-home-')))
  const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
  const [told, untold] = ['Told', 'Untold'].map((name) => board_make(registry, name))
  const folder = path.join(home, 'boards', `Told (${told!.session})`)
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'AGENTS.md'), '# Told\n\nAbout: The tide tables.\n\nMore.')
  const boards_read = async () => {
    const { boards } = (await latest_response(registry).json()) as {
      boards: { id: string; told: unknown }[]
    }
    return new Map(boards.map((board) => [board.id, about_valid(board.told) ? board.told : null]))
  }

  try {
    // No folders served, as under test: the pages alone are told.
    const bare = await boards_read()
    expect(bare.get(told!.session)).toEqual({ about: '', pages: 1, page_names: ['Page 1'] })

    settings_serve(home)
    const served = await boards_read()
    expect(served.get(told!.session)?.about).toBe('The tide tables.')
    expect(served.get(untold!.session)).toEqual({ about: '', pages: 1, page_names: ['Page 1'] })

    // The words are read as a plain file only: a link in their place says nothing.
    fs.rmSync(path.join(folder, 'AGENTS.md'))
    fs.writeFileSync(path.join(home, 'elsewhere.md'), 'About: Somewhere else.')
    fs.symlinkSync(path.join(home, 'elsewhere.md'), path.join(folder, 'AGENTS.md'))
    expect((await boards_read()).get(told!.session)?.about).toBe('')
  } finally {
    settings_serve(null)
    registry.destroy()
    fs.rmSync(home, { recursive: true })
  }
})

test('many boards answer in a few kilobytes: twenty answers, ten of one board', async () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const now_ms = time.now_ms()
  const long = `${'A long answer goes on and on. '.repeat(60)}\n\n${'More. '.repeat(200)}`
  const boards = ['One', 'Two', 'Three'].map((name) => board_make(registry, name))

  boards.forEach((board, place) => {
    for (let count = 0; count < 12; count += 1) {
      const at_ms = now_ms + count * 10 + place
      answered(board, at_ms, at_ms, long)
    }
  })

  const latest = await latest_read(registry)
  const news = await news_read(registry)
  expect(latest.entries).toHaveLength(20)
  expect(latest.entries[0]).toMatchObject({ board: boards[2]!.session, seq: 12 })

  // The newest board answered last each round: its ten are all here, as its news has them.
  for (const board of boards) {
    const mine = places(latest, board.session)
    const told = news[board.session]!.map((answer) => [...answer])
    expect(mine.length).toBeLessThanOrEqual(10)
    expect(mine).toEqual(told.slice(0, mine.length))
  }

  // The asks have a budget of their own: a short line each, whatever the answer's length.
  const { asks, ...rest } = latest as typeof latest & { asks: unknown[] }
  expect(JSON.stringify(rest).length).toBeLessThan(8_000)
  expect(asks).toHaveLength(36)
  expect(JSON.stringify(asks).length).toBeLessThan(asks.length * 300)
  registry.destroy()
})

test('the server answers GET /api/latest and no other method', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-latest-static-'))
  const page = '<!doctype html><html><title>Board</title></html>'
  fs.writeFileSync(path.join(directory, 'index.html'), page)
  const registry = BoardRegistry.open(registry_environment_simulated(new VirtualTime()))
  const server = await server_start({
    registry,
    port: 0,
    hostname: '127.0.0.1',
    static_files: static_files_load(directory),
    pairing: pairing_create('test.local', 5173),
    on_fatal: (error) => {
      throw error
    },
  })
  const address = `http://127.0.0.1:${server.port}${path_latest}`

  try {
    const board = board_make(registry, 'Served')
    answered(board, 5, 9, 'Served.')
    const response = await fetch(address)
    const latest: unknown = await response.json()
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(latest_valid(latest) && latest.entries.map((entry) => entry.text)).toEqual(['Served.'])
    expect((await fetch(address, { method: 'POST', body: '{}' })).status).toBe(405)
  } finally {
    server.stop(true)
    registry.destroy()
    fs.rmSync(directory, { recursive: true })
  }
})

test('what the person asked of every board is told of, newest first, by its title', async () => {
  const time = new VirtualTime()
  const registry = BoardRegistry.open(registry_environment_simulated(time))
  const now_ms = time.now_ms()
  const [plans, notes] = ['Plans', 'Notes'].map((name) => board_make(registry, name))
  answered(plans!, now_ms + 10, now_ms + 20, 'Title: Header colour\n\nIt is green.')
  const text = 'Sort the notes by date'
  const waiting = { request_id: request_id(), text, include_sketch: false }
  notes!.events.queue('sketch_notify', hash, now_ms + 30, crypto.randomUUID(), waiting)

  // What one agent asks another is theirs: no ask of the person's.
  const asking = { request_id: request_id(), text: 'Measure it', include_sketch: false }
  const between = { by: sprocket, to: initial_member }
  notes!.events.ask(between, hash, now_ms + 40, crypto.randomUUID(), asking)

  const { asks, days } = (await latest_response(registry).json()) as {
    asks: unknown
    days: unknown
  }

  if (!asks_valid(asks)) throw new Error('The route sent asks a page refuses.')

  // Each board asked anything has two weeks of days, the person's asks counted on today's.
  if (!ask_days_valid(days)) throw new Error('The route sent days a page refuses.')

  expect(days.map(({ board, days }) => [board, days.at(-1)])).toEqual([
    [plans!.session, 1],
    [notes!.session, 1],
  ])

  // Answered before asks could be ticked, the first is done; the second is still open.
  expect(asks.map(({ board, title, state, who }) => [board, title, state, who])).toEqual([
    [notes!.session, 'Sort the notes by date', 'working', null],
    [plans!.session, 'Header colour', 'done', 'Agent'],
  ])
  expect(asks[1]).toMatchObject({ seq: 1, chat: 'initial', ended_ms: now_ms + 20 })
  registry.destroy()
})
