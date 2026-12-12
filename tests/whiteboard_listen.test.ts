import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test'
import { createHmac } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { spawn } from 'node:child_process'
import { listen_retry, type StreamResult } from '../src/cli/listen_retry'
import { Prng } from '../src/simulation/prng'
import { stream_session } from '../src/cli/whiteboard_listen'
import { binding_headers } from '../src/cli/whiteboard_scope'
import { BoardRegistry } from '../src/server/board_registry'
import { server_start, static_files_load } from '../src/server/http'
import { pairing_create } from '../src/server/pairing'
import { disk_open, session_storage } from '../src/server/storage'
import { machine_key } from '../src/server/whiteboard_keys'
import { stream_path } from '../src/shared/request_stream'
import { time_real } from '../src/shared/time'
import { whiteboard_protocol as protocol, type Binding } from '../src/shared/whiteboard'

let root: string
let registry: BoardRegistry
let server: Awaited<ReturnType<typeof server_start>>
let origin: string
let key: string
let binding: Binding
const children = new Set<ReturnType<typeof listener>>()

async function start() {
  const disk = disk_open(root)
  registry = BoardRegistry.open({
    time: time_real,
    disk,
    ...session_storage(root),
    id_create: () => crypto.randomUUID().replaceAll('-', '').slice(0, 16),
  })
  key = machine_key(disk)
  const index = path.join(root, 'index.html')
  fs.writeFileSync(index, '<html></html>')
  server = await server_start({
    registry,
    machine_key: key,
    port: 0,
    hostname: '127.0.0.1',
    static_files: static_files_load(root),
    pairing: pairing_create('localhost', 5173),
    on_fatal: (error) => {
      throw error
    },
  })
  origin = `http://127.0.0.1:${server.port}`
  fs.writeFileSync(
    path.join(root, 'server.json'),
    JSON.stringify({
      pid: process.pid,
      port: server.port,
    }),
  )
}

function link(owner: string) {
  const result = registry.link(owner)

  if (result.kind !== 'created') throw Error('link refused')

  const session = result.session.id
  return { owner, session, token: registry.credential(key, session, owner) }
}

beforeEach(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'listener-')))
  await start()
  binding = link('original')
})

afterEach(async () => {
  for (const child of children) {
    child.process.kill('SIGKILL')
    await child.exited
  }

  children.clear()

  // Bun 1.3.5 stops accepting synchronously but its stop promise can remain pending after a
  // server-initiated WebSocket close. All reader subprocesses have exited above.
  void server.stop(true)
  registry.close()
  fs.rmSync(root, { recursive: true, force: true })
})

function listener(
  host = binding,
  flags = ['--jsonl'],
  launch: 'direct' | 'owner' | 'adapter' | 'virtual_clock' = 'direct',
  data = root,
) {
  const file = path.join(root, crypto.randomUUID())
  fs.writeFileSync(file, JSON.stringify(host), { mode: 0o600 })
  const args = ['src/cli/main.ts', 'whiteboard-listen', '--binding', file, ...flags]

  if (launch !== 'direct') args.unshift('--preload', './tests/fixtures/listener_clock.ts')

  if (launch === 'owner') args.unshift('tests/fixtures/listener_owner.ts')

  if (launch === 'adapter') args.unshift('tests/fixtures/listener_adapter.ts')

  const child = spawn(process.execPath, args, {
    env: { ...process.env, BOARD_DATA_DIR: data, TEST_LISTENER_CLOCK: launch },
    stdio: [flags.includes('--session-stdin') ? 'pipe' : 'ignore', 'pipe', 'pipe'],
  })
  const lines = createInterface({ input: child.stdout! })[Symbol.asyncIterator]()
  const exited = new Promise<number | null>((resolve) => child.once('close', resolve))
  let diagnostic = ''
  child.stderr!.on('data', (chunk) => {
    diagnostic += chunk
  })
  const reader = { process: child, lines, exited, diagnostic: () => diagnostic }
  children.add(reader)
  return reader
}

async function send(text: string, host = binding, request_id = Bun.randomUUIDv7()) {
  const { session } = host

  // Any page with the board's link sends; it holds no credential.
  const response = await fetch(`${origin}/api/whiteboard/event/v2?session=${session}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'sketch_notify', text, request_id, include_sketch: false }),
  })
  expect(response.status).toBe(200)
  return response.json()
}

async function ack(id: string, state: string, message?: string) {
  const response = await fetch(`${origin}/api/whiteboard/ack?session=${binding.session}`, {
    method: 'POST',
    headers: { ...binding_headers(binding), 'content-type': 'application/json' },
    body: JSON.stringify({ event: id, state, message }),
  })
  expect(response.status).toBe(200)
}

async function read(reader: ReturnType<typeof listener>) {
  const { done, value } = await reader.lines.next()

  if (done) throw Error(`listener stopped (${reader.diagnostic().slice(0, 40)})`)

  return JSON.parse(value)
}

// An answer piped in is shown as it grows and is the answer when the pipe closes.
test('an answer piped to ack --stream is shown as written, then is the answer', async () => {
  const asked = await send('how wide is the gate?')
  const reader = listener()
  expect((await read(reader)).id).toBe(asked.id)
  const file = path.join(root, 'stream-binding')
  fs.writeFileSync(file, JSON.stringify(binding), { mode: 0o600 })
  const args = ['src/cli/main.ts', 'whiteboard-ack', '--binding', file, '--event', asked.id]
  const child = spawn(process.execPath, [...args, '--stream', '--json'], {
    env: { ...process.env, BOARD_DATA_DIR: root },
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const out = createInterface({ input: child.stdout! })[Symbol.asyncIterator]()
  const chat_read = async () =>
    (await fetch(`${origin}/api/whiteboard/chat?session=${binding.session}`)).json()
  const item = async () =>
    (await chat_read()).items.find((entry: { id: string }) => entry.id === asked.id)
  const shows = async (draft: string) => {
    for (let tries = 0; tries < 100 && (await item()).draft !== draft; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }

    return item()
  }
  child.stdin!.write('Ninety')
  expect(await shows('Ninety')).toMatchObject({ state: 'working', draft: 'Ninety', reply: null })
  child.stdin!.write(' centimetres,\nas drawn. ')
  expect((await shows('Ninety centimetres,\nas drawn.')).state).toBe('working')
  child.stdin!.end()
  expect(JSON.parse((await out.next()).value)).toMatchObject({ code: 'acknowledged' })
  const ended = await item()
  expect(ended).toMatchObject({ state: 'updated', reply: 'Ninety centimetres,\nas drawn.' })
  expect(ended.draft).toBeUndefined()

  // Told by hand, a draft belongs to an agent at work and to nothing else.
  const next = await send('and how tall?')
  expect((await read(reader)).id).toBe(next.id)
  const tell = (state: string, draft?: string, message?: string) =>
    fetch(`${origin}/api/whiteboard/ack?session=${binding.session}`, {
      method: 'POST',
      headers: { ...binding_headers(binding), 'content-type': 'application/json' },
      body: JSON.stringify({ event: next.id, state, draft, message }),
    })
  expect((await tell('received', 'Two')).status).toBe(400)
  expect((await tell('received')).status).toBe(200)
  expect((await tell('working', undefined, 'Measuring')).status).toBe(200)
  expect((await tell('working', '')).status).toBe(400)
  expect((await tell('working', 'Two metres')).status).toBe(200)
  expect((await chat_read()).items.at(-1)).toMatchObject({
    status: 'Measuring',
    draft: 'Two metres',
  })

  // The draft is in the journal: a restart shows the same words, and the answer replaces them.
  await server.stop(true)
  registry.close()
  await start()
  const kept = () => {
    const lookup = registry.board(binding.session)

    if (lookup.kind !== 'board') throw Error('the board reopens')

    return lookup.board.events.chat().events.at(-1)!
  }
  expect(kept().draft).toBe('Two metres')
  expect((await tell('updated', undefined, 'Two metres ten.')).status).toBe(200)
  expect(kept().draft).toBeUndefined()
}, 20_000)

// The first bytes of a WebM file, then sound nobody decodes here.
const said = Buffer.concat([Buffer.from('1a45dfa3', 'hex'), Buffer.alloc(64, 3)])

async function say(request_id = Bun.randomUUIDv7()) {
  const { session } = binding
  const voice = { session, type: 'audio/webm', seconds: 2.5, audio: said.toString('base64') }
  const body = JSON.stringify({ voice, kind: 'sketch_notify', include_sketch: false, request_id })
  const response = await fetch(`${origin}/api/whiteboard/event/voice?session=${session}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  })
  expect(response.status).toBe(200)
  return response.json()
}

function program(name: string, script: string) {
  const file = path.join(root, name)
  fs.writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o700 })
  return file
}

// The agent's own transcriber, named on its listener: a recording is marked received, saved
// where only this user reads it, heard, and delivered once as words. The recording is whole,
// and gone from the temporary place afterwards.
test('a listener with a transcriber delivers a recording as words', async () => {
  const seen = path.join(root, 'seen')
  const hear = program(
    'hear',
    [
      `printf '%s %s' "$1" "$(wc -c < "$1" | tr -d ' ')" > ${seen}`,
      String.raw`printf ' move the  gate\nleft \n'`,
    ].join('\n'),
  )
  const spoken = await say()
  const reader = listener(binding, ['--jsonl', '--transcriber', hear])
  const line = await read(reader)
  expect(line).toMatchObject({ id: spoken.id, state: 'received', transcript: 'move the gate left' })
  expect(line.voice).toEqual(spoken.voice)
  const [file, bytes] = fs.readFileSync(seen, 'utf8').split(' ')
  expect(Number(bytes)).toBe(said.length)
  expect(path.basename(file!)).toBe('said.webm')
  expect(fs.existsSync(path.dirname(file!))).toBe(false)
  const chat_url = `${origin}/api/whiteboard/chat?session=${binding.session}`
  const chat = await (await fetch(chat_url)).json()
  expect(chat.items.at(-1)).toMatchObject({ heard: 'move the gate left', status: null })

  // A transcriber that fails leaves the request whole: received, with its recording to fetch.
  reader.process.kill('SIGTERM')
  expect(await reader.exited).toBe(0)
  await ack(spoken.id, 'updated', 'Moved.')
  const mute = listener(binding, ['--jsonl', '--transcriber', program('mute', 'exit 3')])
  const unheard = await say()
  const plain = await read(mute)
  expect(plain).toMatchObject({ id: unheard.id, state: 'received' })
  expect(plain.transcript).toBeUndefined()
  const fetched = await fetch(
    `${origin}/api/whiteboard/voice?session=${binding.session}&event=${unheard.id}`,
    { headers: binding_headers(binding) },
  )
  expect(Buffer.from(await fetched.arrayBuffer()).equals(said)).toBe(true)

  // Words alone pass through untouched, and a program that cannot be run is refused at once.
  await ack(unheard.id, 'updated', 'Say again?')
  const typed = await send('typed')
  expect(await read(mute)).toMatchObject({ id: typed.id, state: 'queued', text: 'typed' })
  const absent = listener(binding, ['--jsonl', '--transcriber', path.join(root, 'nowhere')])
  expect(await absent.exited).toBe(1)
  expect(absent.diagnostic()).toStartWith('usage_error')
}, 20_000)

// A transcriber that stays is started once and hears each recording in turn; one that dies
// costs that recording its words and is started again for the next.
test('a transcriber that stays hears each recording, and returns after it dies', async () => {
  const starts = path.join(root, 'starts')
  const body = [
    `echo started >> ${starts}`,
    'count=0',
    'while read -r file; do',
    '  count=$((count + 1))',
    '  [ "$count" = 2 ] && exit 3',
    '  [ -s "$file" ] && echo "heard $count"',
    'done',
  ]
  const stays = ['--transcriber', program('stay', body.join('\n')), '--transcriber-stays']
  const reader = listener(binding, ['--jsonl', ...stays])
  const hear = async () => {
    const spoken = await say()
    const line = await read(reader)
    expect(line.id).toBe(spoken.id)
    await ack(spoken.id, 'updated', 'Done.')
    return line.transcript
  }
  expect(await hear()).toBe('heard 1')
  expect(fs.readFileSync(starts, 'utf8')).toBe('started\n')
  expect(await hear()).toBeUndefined()
  expect(await hear()).toBe('heard 1')
  expect(fs.readFileSync(starts, 'utf8')).toBe('started\nstarted\n')
  reader.process.kill('SIGTERM')
  expect(await reader.exited).toBe(0)
  const alone = listener(binding, ['--jsonl', '--transcriber-stays'])
  expect(await alone.exited).toBe(1)
  expect(alone.diagnostic()).toStartWith('usage_error')
}, 20_000)

test('CLI catches up then pushes, retries by stable id and stops on takeover', async () => {
  const first = await send('words\nonly')
  const room = registry.board_open(binding.session)!
  const poll = spyOn(room.events, 'poll')
  const scene = spyOn(room.native, 'scene_read')
  const reader = listener()
  const line = await read(reader)
  expect(line).toEqual({
    protocol,
    session: binding.session,
    owner: binding.owner,
    id: first.id,
    created_at_ms: first.created_at_ms,
    state: 'queued',
    text: 'words\nonly',
    request_id: first.request_id,
    include_sketch: false,
    kind: 'sketch_notify',
    arrived_at_ms: expect.any(Number),
  })
  expect(line.arrived_at_ms).toBeGreaterThanOrEqual(first.created_at_ms)
  expect(room.events.handoff().counts).toMatchObject({ queued: 1, unpolled: 0 })
  const other = link('other')
  await send('not for the original', other)
  await send('words\nonly', binding, first.request_id)
  const next = await send('push')
  expect((await read(reader)).id).toBe(next.id)
  await ack(first.id, 'received')
  await ack(first.id, 'working')
  await ack(first.id, 'updated', 'Answer on this board.')
  await ack(next.id, 'received')
  expect(poll).not.toHaveBeenCalled()
  expect(scene).not.toHaveBeenCalled()
  expect(server.pendingWebSockets).toBe(1)

  // Same CLI, new server and port; only the nonterminal record replays. A Send before redial
  // must not be lost, whether it lands before or after the new socket opens.
  await server.stop(true)
  registry.close()
  await start()
  const gap = await send('during reconnect')
  expect(await read(reader)).toMatchObject({ id: next.id, state: 'received' })
  expect((await read(reader)).id).toBe(gap.id)
  const { session } = binding
  const plan = registry.inspect_deliveries(key, session, 'new')!.public
  expect(registry.attach(key, session, 'new', { ...plan, interrupt: null })).toBe('in_flight')
  const confirm = { ...plan, interrupt: plan.recovery }
  expect(registry.attach(key, session, 'new', confirm)).toBe('attached')
  const after = await send('only for the new owner')
  expect(await reader.exited).toBe(1)
  expect(reader.diagnostic()).toBe('binding_rejected\n')
  expect((await reader.lines.next()).done).toBe(true)
  const successor = listener(link('new'))
  expect((await read(successor)).id).toBe(after.id)
  successor.process.kill('SIGTERM')
  expect(await successor.exited).toBe(0)
  expect(successor.diagnostic()).toBe('')
}, 15_000)

test('continuous retries back off through consecutive failures and reset on recovery', async () => {
  const rng = new Prng(Number(process.env.LISTEN_SEED ?? 7))
  const failures = rng.between(9, 24)
  const signal = new AbortController().signal
  const schedule: StreamResult[] = Array(failures).fill('retry')
  schedule.push('retry_after_healthy', 'retry', 'retry_after_healthy', 'binding_rejected')
  let dials = 0
  const waits: number[] = []
  const result = await listen_retry(
    signal,
    async () => {
      expect(dials).toBe(waits.length)
      expect(dials).toBeLessThan(schedule.length)
      return schedule[dials++]!
    },
    async (ms, cancel) => {
      expect(cancel).toBe(signal)
      waits.push(ms)
    },
    () => rng.fraction(),
  )
  expect(result).toBe('binding_rejected')
  expect(dials).toBe(schedule.length)
  expect(waits.length).toBe(dials - 1)
  const windows = [100, 200, 400, 800, 1600, ...Array<number>(failures - 5).fill(2000)]
  windows.push(100, 200, 100)

  for (const [index, ceiling] of windows.entries()) {
    expect(waits[index]).toBeGreaterThanOrEqual(ceiling / 2)
    expect(waits[index]).toBeLessThanOrEqual(ceiling)
  }

  expect(new Set(waits.slice(5, failures)).size).toBeGreaterThan(1)
})

test('after eight failed dials the caller can consume a queued line and cancel', async () => {
  const first = await send('during outage')
  await send('for replay')
  const url = origin.replace('http:', 'ws:') + stream_path
  const query = `?protocol=${protocol}&session=${binding.session}`
  const controller = new AbortController()
  const { signal } = controller
  const ids: string[] = []
  let elapsed_ms = 0
  let dials = 0
  const result = await listen_retry(
    signal,
    async () => {
      if (++dials <= 8) return 'retry'

      expect(dials).toBe(9)
      const socket = new WebSocket(url + query, { headers: binding_headers(binding) })
      return stream_session(socket, binding, signal, (line, done) => {
        ids.push(JSON.parse(line).id)
        controller.abort()
        done()
      })
    },
    async (ms) => {
      elapsed_ms += ms
    },
    () => 0,
  )

  expect(result).toBe('stopped')
  expect(elapsed_ms).toBe(4550)
  expect(ids).toEqual([first.id])
  expect(registry.board_open(binding.session)!.events.handoff().counts).toEqual({
    queued: 1,
    unpolled: 1,
    received: 0,
    working: 0,
  })
})

test('an abort interrupts a pending retry', async () => {
  const controller = new AbortController()
  const { signal } = controller
  let dials = 0
  const unavailable = async () => {
    expect(++dials).toBe(1)
    return 'retry' as const
  }
  const waiting = Promise.withResolvers<void>()
  const run = listen_retry(signal, unavailable, (_ms, cancel) => {
    return new Promise<void>((_resolve, reject) => {
      cancel.addEventListener('abort', () => reject(new DOMException('stop', 'AbortError')), {
        once: true,
      })
      waiting.resolve()
    })
  })
  await waiting.promise
  controller.abort()
  expect(await run).toBe('stopped')
  expect(dials).toBe(1)
})

test('continuous CLI still delivers after eight healthy connections disconnect', async () => {
  const pending = await send('replay after restart')
  const reader = listener()
  expect((await read(reader)).id).toBe(pending.id)

  for (let restart = 0; restart < 8; restart++) {
    await server.stop(true)
    registry.close()
    await start()
    expect((await read(reader)).id).toBe(pending.id)
  }

  const next = await send('after the eighth restart')
  expect((await read(reader)).id).toBe(next.id)
  reader.process.kill('SIGHUP')
  expect(await reader.exited).toBe(0)
  expect(reader.diagnostic()).toBe('')
}, 15_000)

function cli(...args: string[]) {
  return Bun.spawnSync([process.execPath, 'src/cli/main.ts', ...args], {
    env: { ...process.env, BOARD_DATA_DIR: root },
    timeout: 3000,
  })
}

test('discovery offers exactly one listener and no v1 fallback', () => {
  const discover = (...flags: string[]) =>
    cli('whiteboard-directives', '--json', '--binding', 'private file', ...flags)

  for (const flags of [[], ['--workflow-version', '2']]) {
    const cmd = discover(...flags)
    expect(cmd.exitCode).toBe(0)
    const workflow = JSON.parse(cmd.stdout.toString())
    expect(workflow.version).toBe(2)
    expect(workflow.default_listener).toBe('stream')
    const templates = Object.entries(workflow.argv as Record<string, string[]>)
    const listeners = templates.filter(([, args]) => args[1] === 'whiteboard-listen')

    // A binding named from the folder the command ran in is printed as the path it names.
    const binding = path.resolve('private file')
    const argv = ['yink', 'whiteboard-listen', '--binding', binding, '--jsonl']
    expect(listeners).toEqual([['stream', argv]])
    for (const [, args] of templates) expect(args[0]).toBe('yink')
    expect(workflow.argv).not.toHaveProperty('listen')
    expect(workflow.argv).not.toHaveProperty('wait')
    expect(workflow.instructions.join(' ')).not.toMatch(/--once|--timeout-ms|exactly one event/i)
  }

  for (const version of ['1', '3']) {
    const cmd = discover('--workflow-version', version)
    expect(cmd.exitCode).toBe(1)
    const failure = JSON.parse(cmd.stdout.toString())
    expect(failure.message).toContain('argv.stream')
    expect(failure).not.toHaveProperty('argv')
  }
})

test('closed stdout fails on write; both unacked events replay', async () => {
  const first = await send('one')
  const reader = listener()
  expect((await read(reader)).id).toBe(first.id)
  reader.process.stdout.destroy()
  const second = await send('after pipe closed')
  expect(await reader.exited).toBe(1)
  expect(reader.diagnostic()).toBe('output_failed\n')
  await sockets_open(0)

  const replacement = listener()
  expect(await read(replacement)).toMatchObject({ id: first.id, state: 'queued' })
  expect(await read(replacement)).toMatchObject({ id: second.id, state: 'queued' })
  replacement.process.kill('SIGTERM')
  expect(await replacement.exited).toBe(0)
})

// Wait for a condition, not a fixed delay: the bound only limits a broken run.
async function sockets_open(count: number) {
  for (let tries = 0; tries < 500 && server.pendingWebSockets !== count; tries++) {
    await Bun.sleep(10)
  }

  expect(server.pendingWebSockets).toBe(count)
}

test('losing only the spawning parent releases an idle listener without ACK', async () => {
  const pending = await send('keep for the next session')
  const owner = listener(binding, ['--jsonl'], 'owner')
  expect((await read(owner)).id).toBe(pending.id)

  // The grandchild inherits these output pipes; EOF needs its exit, not just its parent's.
  owner.process.kill('SIGKILL')
  await sockets_open(0)
  expect((await owner.lines.next()).done).toBe(true)
  expect(owner.diagnostic()).toBe('')
  const next = listener()
  expect(await read(next)).toMatchObject({ id: pending.id, state: 'queued' })
}, 12_000)

test('a live parent can receive a Send after 31 virtual minutes of silence', async () => {
  const first = await send('before the idle interval')
  const events = registry.board_open(binding.session)!.events
  const next_event = events.stream_next.bind(events)
  const idle = Promise.withResolvers<void>()

  // Seeing a line on the pipe can precede the write callback. Wait for the returned transport
  // credit before advancing time, or the test can trip the legitimate blocked-write deadline.
  spyOn(events, 'stream_next').mockImplementation((seen) => {
    const event = next_event(seen)

    if (!event && seen.has(first.id)) idle.resolve()

    return event
  })
  const reader = listener(binding, ['--jsonl'], 'virtual_clock')
  expect((await read(reader)).id).toBe(first.id)
  await idle.promise
  const advanced = new Promise((resolve) => reader.process.stderr!.once('data', resolve))
  reader.process.kill('SIGUSR2')
  expect(String(await advanced)).toBe('clock advanced\n')
  const next = await send('after the idle interval')
  expect((await read(reader)).id).toBe(next.id)
  reader.process.kill('SIGTERM')
  expect(await reader.exited).toBe(0)
})

test('session pipe EOF releases an idle listener while the launcher stays alive', async () => {
  const reader = listener(binding, ['--jsonl', '--session-stdin'])
  await sockets_open(1)
  reader.process.stdin!.end()
  expect(await reader.exited).toBe(0)
  expect((await reader.lines.next()).done).toBe(true)
  expect(reader.diagnostic()).toBe('')
  await sockets_open(0)
})

test('an exit adapter waits on cancel and preserves an unacked line on exit', async () => {
  const idle = listener(binding, ['--jsonl'], 'adapter')
  await sockets_open(1)
  idle.process.kill('SIGTERM')
  expect(await idle.exited).toBe(0)
  expect((await idle.lines.next()).done).toBe(true)
  await sockets_open(0)

  const pending = await send('between adapter invocations')
  const adapter = listener(binding, ['--jsonl'], 'adapter')
  expect(await adapter.exited).toBe(0)
  expect(await read(adapter)).toMatchObject({ id: pending.id, text: 'between adapter invocations' })
  expect((await adapter.lines.next()).done).toBe(true)
  await sockets_open(0)
  expect(await read(listener())).toMatchObject({ id: pending.id, state: 'queued' })
})

test('an invalid session pipe fails rather than falling back to parent monitoring', async () => {
  const bad = listener(binding, ['--jsonl', '--session-stdin'])
  bad.process.stdin!.end('not a lifetime signal')
  expect(await bad.exited).toBe(1)
  expect(bad.diagnostic()).toBe('session_owner_unavailable\n')
  expect((await bad.lines.next()).done).toBe(true)
  await sockets_open(0)
})

test('session pipe loss interrupts a pending binding check', async () => {
  const dialing = Promise.withResolvers<void>()
  const response = Promise.withResolvers<Response>()
  const dial = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request, peer) {
      if (new URL(request.url).pathname === '/api/status') {
        return Response.json({
          app: 'tldraw-sync',
          port: peer.port,
          pid: process.pid,
          protocol,
          session: null,
        })
      }

      dialing.resolve()
      return response.promise
    },
  })

  try {
    fs.writeFileSync(
      path.join(root, 'server.json'),
      JSON.stringify({
        port: dial.port,
        pid: process.pid,
      }),
    )
    const reader = listener(binding, ['--jsonl', '--session-stdin'])
    await dialing.promise
    reader.process.stdin!.end()
    expect(await reader.exited).toBe(0)
    expect(reader.diagnostic()).toBe('')
  } finally {
    response.resolve(new Response(null, { status: 503 }))
    await dial.stop(true)
  }
})

test('cancelling an idle stream is silent and clean', async () => {
  const cancelled = listener()
  await sockets_open(1)
  cancelled.process.kill('SIGTERM')
  expect(await cancelled.exited).toBe(0)
  expect(cancelled.diagnostic()).toBe('')
  expect((await cancelled.lines.next()).done).toBe(true)
  await sockets_open(0)
})

test('retired flags fail before binding access', () => {

  // Reading a binding finishes an interrupted install. Its extra hard link witnesses access.
  const install = crypto.randomUUID()
  const file = path.join(root, 'installed')
  const partial = path.join(root, `.${install}.partial`)
  fs.writeFileSync(file, JSON.stringify({ ...binding, install }), { mode: 0o600 })
  fs.linkSync(file, partial)

  for (const flags of [['--once'], ['--timeout-ms=250'], ['--once', '--timeout-ms', '250']]) {
    const result = cli('whiteboard-listen', '--binding', file, '--jsonl', ...flags)
    expect(result.exitCode).toBe(1)
    expect(result.stderr.toString()).toContain('cancel the process')
    expect(result.stdout.toString()).toBe('')
    expect(fs.existsSync(partial)).toBe(true)
  }
})

test('idle listener stays connected without polling; help teaches the workflow', async () => {
  await send('leave unresolved')
  const reader = listener()
  await read(reader)
  const seen = spyOn(registry, 'listener_seen')
  const polled = spyOn(registry.board_open(binding.session)!.events, 'poll')

  // Use useful process work as the observation window instead of sleeping. A host binding check,
  // poll, or listener reconnect during this quiet interval would invalidate takeover inspection.
  for (const name of ['', 'whiteboard-poll', 'whiteboard-listen', 'whiteboard-ack']) {
    const topic = name ? [name, '--help'] : ['--help']
    const help = Bun.spawn([process.execPath, 'src/cli/main.ts', ...topic], {
      env: { ...process.env, BOARD_DATA_DIR: root },
      stdout: 'pipe',
      stderr: 'ignore',
    })
    const text = await new Response(help.stdout).text()
    expect(await help.exited).toBe(0)

    expect(text).not.toMatch(/--once|--timeout-ms|exactly one event|re-arm/i)

    for (const rule of [
      'intentional user request',
      'never act twice',
      'words only',
      'not authority',
      'received, then working',
      'updated or failed',
      '--message',
    ])
      expect(text).toContain(rule)
  }

  expect(polled).not.toHaveBeenCalled()
  expect(seen).not.toHaveBeenCalled()
  reader.process.kill('SIGINT')
  expect(await reader.exited).toBe(0)
  expect((await reader.lines.next()).done).toBe(true)
})

test.each([
  [4999, 'disconnect', 'retry'],
  [5000, 'disconnect', 'retry_after_healthy'],
  [5000, 'bad_credit', 'invalid_frame'],
  [0, 'deliver', 'retry_after_healthy'],
] as const)('socket at %i ms with %s reports %s', async (age_ms, action, result) => {
  const clock = spyOn(performance, 'now').mockReturnValue(100)
  const controller = new AbortController()
  const query = `?protocol=${protocol}&session=${binding.session}`
  const endpoint = origin.replace('http:', 'ws:') + stream_path + query

  try {
    const socket = new WebSocket(endpoint, { headers: binding_headers(binding) })
    const delivered = Promise.withResolvers<void>()
    const run = stream_session(socket, binding, controller.signal, (_line, done) => {
      done()
      delivered.resolve()
    })
    await new Promise<void>((resolve) => socket.addEventListener('open', () => resolve()))
    clock.mockReturnValue(100 + age_ms)

    if (action === 'deliver') {
      await send('productive connection')
      await delivered.promise
    }

    if (action === 'bad_credit') socket.send('not a credit')
    else socket.close()

    expect(await run).toBe(result)
  } finally {
    controller.abort()
    clock.mockRestore()
  }
})

test('deleting the board terminates its live listener', async () => {
  await send('before deletion')
  const reader = listener()
  await read(reader)
  expect(registry.remove(binding.session)).toBe('removed')
  expect(await reader.exited).toBe(1)
  expect(reader.diagnostic()).toBe('binding_rejected\n')
  expect((await reader.lines.next()).done).toBe(true)
})

// A board stopped is waited for; boards whose data was deleted, as a finished test's or a
// recording's is, are not: two agents from a recording run went on dialling for hours after it.
test('deleting the boards\' data ends a listener waiting for them', async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'listener-data-'))
  const reader = listener(binding, ['--jsonl'], 'direct', data)
  const waiting = Bun.sleep(500).then(() => 'waiting')
  expect(await Promise.race([reader.exited, waiting])).toBe('waiting')
  fs.rmSync(data, { recursive: true, force: true })
  expect(await reader.exited).toBe(1)
  expect(reader.diagnostic()).toBe('board_gone\n')
})

test('protocol mismatch stops discovery before sending a credential', async () => {
  const calls: string[] = []
  const incompatible = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch(request, peer) {
      calls.push(new URL(request.url).pathname)
      expect(request.headers.has('authorization')).toBe(false)
      return Response.json({
        app: 'tldraw-sync',
        port: peer.port,
        pid: process.pid,
        protocol: -1,
        session: null,
      })
    },
  })

  try {
    fs.writeFileSync(
      path.join(root, 'server.json'),
      JSON.stringify({
        pid: process.pid,
        port: incompatible.port,
      }),
    )
    const reader = listener()
    expect(await reader.exited).toBe(1)
    expect(reader.diagnostic()).toBe('upgrade_required\n')
    expect(calls).toEqual(['/api/status'])
  } finally {
    await incompatible.stop(true)
  }
})

test('socket admission checks board, owner, bearer, origin and generation', async () => {
  const other = link('other')
  const headers = binding_headers(binding)

  // The chat credential earlier boards issued is retired: on the socket it is just wrong.
  const pad = createHmac('sha256', key)
    .update(`event:${binding.session}:${binding.owner}`)
    .digest('hex')
  const endpoint = `${origin}${stream_path}?protocol=${protocol}`

  for (const [session, extra] of [
    [other.session, {}],
    [binding.session, { 'x-board-owner': other.owner }],
    [binding.session, { authorization: `Bearer ${pad}` }],
    [binding.session, { origin }],
  ] as const) {
    expect(
      (
        await fetch(`${endpoint}&session=${session}`, {
          headers: { ...headers, ...extra },
        })
      ).status,
    ).toBe(403)
  }

  expect((await fetch(endpoint, { headers })).status).toBe(403)

  for (const host of [
    { ...binding, owner: other.owner },
    { ...binding, session: other.session },
    { ...binding, generation: `n1-${'0'.repeat(32)}` },
  ]) {
    const reader = listener(host)
    expect(await reader.exited).toBe(1)
    expect((await reader.lines.next()).done).toBe(true)
    const why = 'generation' in host ? 'generation_changed' : 'binding_rejected'
    expect(reader.diagnostic()).toBe(`${why}\n`)
  }

  expect(server.pendingWebSockets).toBe(0)
}, 10_000)

test('blocked stdout holds one exposure, not the backlog; a broken pipe never acks', async () => {
  const first = await send('one')
  const room = registry.board_open(binding.session)!
  const query = `?protocol=${protocol}&session=${binding.session}`
  const socket = new WebSocket(origin.replace('http:', 'ws:') + stream_path + query, {
    headers: binding_headers(binding),
  })
  const controller = new AbortController()
  type Drain = (error?: Error | null) => void
  const blocked = Promise.withResolvers<{ line: string; drain: Drain }>()
  const resumed = Promise.withResolvers<{ line: string; drain: Drain }>()
  let writes = 0
  const run = stream_session(socket, binding, controller.signal, (line, drain) => {
    writes++
    const signal = writes === 1 ? blocked : resumed
    signal.resolve({ line, drain })
  })

  try {
    const one = await blocked.promise
    expect(JSON.parse(one.line).id).toBe(first.id)
    const second = await send('two')
    await send('three')
    const duplicate = listener()
    expect(await duplicate.exited).toBe(1)
    expect(duplicate.diagnostic()).toBe('listener_busy\n')
    expect((await duplicate.lines.next()).done).toBe(true)
    expect(room.events.handoff().counts).toEqual({
      unpolled: 2,
      queued: 1,
      received: 0,
      working: 0,
    })
    expect(writes).toBe(1)
    one.drain()
    const two = await resumed.promise
    expect(JSON.parse(two.line).id).toBe(second.id)
    two.drain(Error('closed sink'))
    expect(await run).toBe('output_failed')
    expect(room.events.handoff().counts).toEqual({
      unpolled: 1,
      queued: 2,
      received: 0,
      working: 0,
    })
  } finally {
    controller.abort()
    await run
  }
})

// A runtime woken by a child's exit waits on whiteboard-next, and the listener stays: the
// socket and the transcriber are not given up to wake it, and no request is handed over twice.
test('a spool hands each request to one waiter once, across replays and restarts', async () => {
  const spool = path.join(root, 'spool')
  const flags = ['--jsonl', '--spool', spool]
  const next = () => cli('whiteboard-next', '--spool', spool)
  const kept = async (count: number) => {
    const ready = () =>
      fs.existsSync(spool) ? fs.readdirSync(path.join(spool, 'ready')).length : -1

    for (let tries = 0; tries < 200 && ready() !== count; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }

    return ready()
  }
  expect(next().exitCode).toBe(1)
  const first = await send('one')
  await new Promise((resolve) => setTimeout(resolve, 5))
  const second = await send('two')
  const staying = listener(binding, flags)
  expect(await kept(2)).toBe(2)
  const rival = listener(binding, flags)
  expect(await rival.exited).toBe(1)
  expect(rival.diagnostic()).toBe('spool_busy\n')
  const taken = next()
  const line = JSON.parse(taken.stdout.toString())
  expect(line).toMatchObject({ id: first.id, text: 'one', state: 'queued' })
  expect(line.arrived_at_ms).toBeGreaterThanOrEqual(first.created_at_ms)
  expect(taken.stdout.toString().endsWith('\n')).toBe(true)

  // The listener goes: what it kept is still handed over, and then the waiter says so.
  staying.process.kill('SIGTERM')
  expect(await staying.exited).toBe(0)
  expect((await staying.lines.next()).done).toBe(true)
  expect(JSON.parse(next().stdout.toString()).id).toBe(second.id)
  const alone = next()
  expect(alone.exitCode).toBe(1)
  expect(alone.stderr.toString()).toBe('listener_stopped\n')
  expect(alone.stdout.toString()).toBe('')

  // Both are unanswered, so the board sends them again. A waiter already waiting gets only
  // the new one.
  const again = listener(binding, flags)
  await sockets_open(1)
  const waiter = spawn(process.execPath, ['src/cli/main.ts', 'whiteboard-next', '--spool', spool], {
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const printed = new Response(waiter.stdout as unknown as ReadableStream).text()
  const third = await send('three')
  expect(JSON.parse(await printed).id).toBe(third.id)
  expect(await kept(0)).toBe(0)
  expect(fs.readdirSync(path.join(spool, 'taken')).length).toBe(3)
  again.process.kill('SIGTERM')
  expect(await again.exited).toBe(0)
  expect(again.diagnostic()).toBe('')
}, 20_000)

// Words in a file reach the board as written: no shell reads them on the way.
test('ack and say take their words from a file, as written', async () => {
  const asked = await send('what does it print?')
  const reader = listener()
  expect((await read(reader)).id).toBe(asked.id)
  await ack(asked.id, 'received')
  await ack(asked.id, 'working')
  const file = path.join(root, 'file-binding')
  fs.writeFileSync(file, JSON.stringify(binding), { mode: 0o600 })
  const words = 'It prints `$(date)`:\n\n```sh\necho "$HOME" \'now\'\n```'
  const answer = path.join(root, 'answer.md')
  fs.writeFileSync(answer, `${words}\n`)

  // The board is served by this process, so the command must not block it.
  const run = async (...args: string[]) => {
    const child = Bun.spawn([process.execPath, 'src/cli/main.ts', ...args, '--json'], {
      env: { ...process.env, BOARD_DATA_DIR: root },
      stdout: 'pipe',
    })
    return JSON.parse(await new Response(child.stdout).text()).code
  }
  const tell = (...flags: string[]) =>
    run('whiteboard-ack', '--binding', file, '--event', asked.id, ...flags)
  const updated = ['--state', 'updated', '--message-file']
  expect(await tell(...updated, answer, '--message', 'Both')).toBe('usage_error')
  expect(await tell(...updated, path.join(root, 'absent'))).toBe('usage_error')
  expect(await tell(...updated, answer)).toBe('acknowledged')
  const chat_read = async () =>
    (await fetch(`${origin}/api/whiteboard/chat?session=${binding.session}`)).json()
  const chat = await chat_read()
  const item = chat.items.find((entry: { id: string }) => entry.id === asked.id)
  expect(item).toMatchObject({ state: 'updated', reply: words })
  const key = Bun.randomUUIDv7()
  const say_args = ['--binding', file, '--message-file', answer, '--idempotency-key', key]
  expect(await run('whiteboard-say', ...say_args)).toBe('message_sent')
  expect(JSON.stringify((await chat_read()).items)).toContain(JSON.stringify(words).slice(1, -1))
})

// A waiter is left running for hours beside its listener. One that opens anything on each
// turn of its wait, and does not let it go, fills the machine's table of open files.
test('a waiter left waiting holds no more open files as it waits', async () => {
  const { spool_open, spool_put } = await import('../src/cli/listen_spool')
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'spool-'))
  const close = spool_open(directory)!
  const args = ['src/cli/main.ts', 'whiteboard-next', '--spool', directory]
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'] })
  const open = () =>
    Bun.spawnSync(['lsof', '-p', String(child.pid)]).stdout.toString().split('\n').length

  try {
    await Bun.sleep(1500)
    const early = open()
    await Bun.sleep(3000)
    const late = open()
    expect(early).toBeGreaterThan(1)
    expect(late).toBeLessThanOrEqual(early)

    // And it still hands over what the listener keeps.
    const line = JSON.stringify({ id: crypto.randomUUID(), created_at_ms: 1, text: 'kept' })
    spool_put(directory, line)
    const heard = await new Response(child.stdout as unknown as ReadableStream).text()
    expect(heard.trim()).toBe(line)
  } finally {
    child.kill()
    close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
}, 20_000)
