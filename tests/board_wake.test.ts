import { afterEach, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import { createServer, type Socket } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { binding_install } from '../src/cli/whiteboard_file'
import { binding_headers } from '../src/cli/whiteboard_scope'
import { whiteboard_protocol, type Binding } from '../src/shared/whiteboard'
import { path_sessions_delete } from '../src/shared/constants'
import { stream_busy, stream_path } from '../src/shared/request_stream'
import { envelope_decode, envelope_encode } from '../src/server/storage'

const receiver = 'r'
const request_id = '00000000-0000-7aaa-8000-000000000001'
const generation = `n1-${'4'.repeat(32)}`
let fence: Record<string, string>
let root: string
let child: ReturnType<typeof launch> | null
let example: Bun.Subprocess | null
let peer: ReturnType<typeof createServer> | null
let port: number
let binding: Binding
let machine: string
let calls = 0
const endpoint = () => path.join(root, '.board-rx', 'r.sock')
const registry = () => path.join(root, 'wake.registry')
const environment = () => ({ ...process.env, HOME: root, BOARD_DATA_DIR: root })

function launch(mode: string) {
  const messages: any[] = []
  let notify: ((message: any) => void) | null = null
  const proc = Bun.spawn([process.execPath, 'tests/fixtures/wake/daemon.ts', root, mode], {
    env: environment(),
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'inherit',
    ipc(message) {
      if (notify) notify(message)
      else messages.push(message)
    },
  })
  const next = async () => {
    if (messages.length) return messages.shift()

    let timeout: ReturnType<typeof setTimeout> | undefined

    try {
      return await new Promise<any>((resolve, reject) => {
        if (notify) throw Error('only one fixture waiter')

        timeout = setTimeout(() => reject(Error('no fixture response')), 5000)
        notify = resolve
      })
    } finally {
      clearTimeout(timeout)
      notify = null
    }
  }
  return { proc, next }
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'w')))
  fs.mkdirSync(path.join(root, 'static'))
  fs.writeFileSync(path.join(root, 'static/index.html'), '<html></html>')
  fs.writeFileSync(path.join(root, 'native.generation'), generation)
  fence = { 'x-board-generation': generation }
  calls = 0
})

afterEach(async () => {
  if (child) await stop(true)

  if (example) {
    example.kill('SIGKILL')
    await example.exited
    example = null
  }

  if (peer) await new Promise<void>((resolve) => peer!.close(() => resolve()))

  peer = null
  fs.rmSync(root, { recursive: true, force: true })
})

async function start(mode = 'stepped') {
  child = launch(mode)
  port = (await child.next()).ready
  expect(port).toBeGreaterThan(0)
  machine = `Bearer ${fs.readFileSync(path.join(root, 'whiteboard.key'), 'utf8')}`
}

async function stop(crash = false) {
  if (crash) child!.proc.kill('SIGKILL')
  else child!.proc.send('stop')

  const code = await child!.proc.exited

  if (!crash) expect(code).toBe(0)

  child = null
}

async function step() {
  child!.proc.send('step')
  return child!.next()
}

async function api(route: string, body?: object, headers: Record<string, string> = {}) {
  const res = await fetch(`http://127.0.0.1:${port}${route}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(3000),
  })
  return { status: res.status, body: await res.json() }
}

const wb = '/api/whiteboard/'
const route = (action: string) => `${wb}${action}?session=${binding.session}`
const operator = () => ({ ...binding_headers(binding), 'x-wake-operator': machine })
const control = (action: string) =>
  api(
    route('wake'),
    {
      action,
      ...(action === 'enable' ? { receiver } : {}),
    },
    operator(),
  )
const poll = () => api(route('poll') + '&protocol=4', undefined, binding_headers(binding))

async function linked(mode?: string) {
  await start(mode)
  const res = await api(
    wb + 'link',
    { owner: 'fixture', protocol: whiteboard_protocol },
    {
      authorization: machine,
      ...fence,
    },
  )
  expect(res.status).toBe(200)
  binding = res.body
  binding_install(path.join(root, 'binding.json'), binding)
}

async function send(text: string) {
  const result = await api(
    route('event/v2'),
    {
      kind: 'sketch_notify',
      text,
      include_sketch: false,
      request_id,
    },
    fence,
  )
  expect(result.status).toBe(200)
  return result.body.id as string
}

async function cli(action: string) {
  const proc = Bun.spawn(
    [
      process.execPath,
      'src/cli/main.ts',
      'whiteboard-wake',
      action,
      '--json',
      '--binding',
      path.join(root, 'binding.json'),
      ...(action === 'enable' ? ['--receiver', 'r'] : []),
    ],
    { env: environment(), timeout: 5000, stdout: 'pipe' },
  )
  const result = JSON.parse(await new Response(proc.stdout).text())
  expect(await proc.exited).toBe(0)
  return result
}

test('clean example receiver shutdown releases its name for the next process', async () => {
  for (let turn = 0; turn < 2; turn++) {
    const process_peer = Bun.spawn([process.execPath, 'src/cli/example_receiver.ts', receiver], {
      env: environment(),
      stdout: 'pipe',
      stderr: 'inherit',
    })
    example = process_peer
    const first = await process_peer.stdout.getReader().read()
    expect(new TextDecoder().decode(first.value)).toBe('Receiver ready.\n')

    if (turn === 1) {
      fs.renameSync(endpoint(), endpoint() + '.retired')
      fs.writeFileSync(endpoint(), 'replacement')
    }

    process_peer.kill('SIGTERM')
    expect(await process_peer.exited).toBe(0)
    example = null

    if (turn === 0) expect(fs.existsSync(endpoint())).toBe(false)
    else expect(fs.readFileSync(endpoint(), 'utf8')).toBe('replacement')
  }
})

async function serve_peer(receive: (socket: Socket, frame: any) => void) {
  fs.mkdirSync(path.dirname(endpoint()), { mode: 0o700, recursive: true })
  peer = createServer((socket) => {
    socket.on('error', () => socket.destroy())
    let bytes = ''
    socket.on('data', (chunk) => {
      bytes += chunk.toString('utf8')

      if (bytes.length > 32768) throw Error('oversized fixture request')

      if (bytes.endsWith('\n')) {
        calls++
        receive(socket, JSON.parse(bytes))
      }
    })
  })
  await new Promise<void>((resolve) => peer!.listen(endpoint(), resolve))
  fs.chmodSync(endpoint(), 0o600)
}

// Observe the durable registry, not a sleep guessed from the daemon's retry delay.
async function checkpoint(matches: (record: any) => boolean) {
  const watcher = fs.promises
    .watch(root, { signal: AbortSignal.timeout(8000) })
    [Symbol.asyncIterator]()

  try {
    for (let n = 0; n < 200; n++) {
      const saved = envelope_decode(fs.readFileSync(registry()), 'wake')

      if (!saved.ok) throw Error('invalid checkpoint')

      if (matches(JSON.parse(Buffer.from(saved.envelope.payload).toString())[0])) return

      await watcher.next()
    }

    throw Error('too many checkpoint changes')
  } finally {
    await watcher.return?.()
  }
}

test('production daemon restarts and the documented receiver answers once', async () => {
  await linked('real')
  expect(await cli('enable')).toMatchObject({ enabled: true, receiver })
  const id = await send('private words only')
  await checkpoint((r) => r.last_error === 'not_started:unavailable' && r.attempt === null)
  expect(await cli('status')).toMatchObject({ oldest_pending: { event: id } })
  await stop(true)
  await start('real')
  example = Bun.spawn([process.execPath, 'src/cli/example_receiver.ts', receiver], {
    env: environment(),
    stdout: 'ignore',
    stderr: 'inherit',
  })
  await checkpoint((r) => r.last_success_ms !== null)
  expect(await send('private words only')).toBe(id)
  await stop(true)
  await start('real')
  const chat = (await api(route('chat'))).body
  expect(chat.answers_count).toBe(1)
  expect(chat.items).toMatchObject([{ id, state: 'updated', reply: 'Received your note.' }])
  expect(await cli('status')).toMatchObject({ oldest_pending: null, last_error: null })
  expect(await cli('disable')).toMatchObject({ enabled: false, receiver: null })
}, 20000)

test('receiver acknowledges a crop reference without claiming pixel access', async () => {
  await linked('real')
  example = Bun.spawn([process.execPath, 'src/cli/example_receiver.ts', receiver], {
    env: environment(),
    stdout: 'pipe',
    stderr: 'inherit',
  })
  expect(new TextDecoder().decode((await example.stdout.getReader().read()).value)).toBe(
    'Receiver ready.\n',
  )
  expect(await cli('enable')).toMatchObject({ enabled: true })
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNYw6sL' +
    'AAJPAOd8TmylAAAAAElFTkSuQmCC'
  const body = {
    kind: 'sketch_notify',
    include_sketch: false,
    request_id,
    crop: { session: binding.session, width: 1, height: 1, png },
  }
  expect((await api(route('event/crop'), body, fence)).status).toBe(200)
  await checkpoint((r) => r.last_success_ms !== null)
  const chat = (await api(route('chat'))).body
  expect(chat.items).toMatchObject([
    {
      cropped: true,
      state: 'updated',
      reply: 'Received a cropped image reference, not the whole sketch.',
    },
  ])
  expect(JSON.stringify(chat).includes(png)).toBe(false)
})

test('standalone say survives a crash without waking a receiver', async () => {
  await linked()
  expect((await control('enable')).status).toBe(200)
  const body = { key: request_id, message: 'Words from the Mac.' }
  const post = () => api(route('say'), body, binding_headers(binding))
  const receipt = await post()
  expect(receipt).toMatchObject({ status: 200, body: { answer_seq: 1 } })
  await stop(true)
  await start()
  expect(await post()).toEqual(receipt)
  expect(await step()).toEqual({ timers: 0 })
  expect((await control('status')).body).toMatchObject({
    oldest_pending: null,
    last_success_ms: null,
  })
})

test('exact local operator, current binding and safe name required before reserving', async () => {
  await linked()
  const body = { action: 'enable', receiver }

  for (const headers of [
    fence,
    binding_headers(binding),
    { ...operator(), authorization: machine },
    { ...operator(), origin: `http://127.0.0.1:${port}` },
  ]) {
    expect((await api(route('wake'), body, headers)).status).toBe(403)
  }

  expect((await api(route('wake'), body, { ...operator(), 'x-board-generation': '' })).status).toBe(
    412,
  )

  for (const name of ['/tmp/peer', '../name', 'http://peer', 'x;id', 'r\n', 'a'.repeat(33)]) {
    expect((await api(route('wake'), { ...body, receiver: name }, operator())).status).toBe(400)
  }

  expect((await control('status')).body.enabled).toBe(false)
  expect((await control('enable')).status).toBe(200)
  const id = await send('reserve')
  expect((await poll()).status).toBe(409)
  expect(
    (await api(route('ack'), { event: id, state: 'received' }, binding_headers(binding))).status,
  ).toBe(409)
  const url = `ws://127.0.0.1:${port}${stream_path}?session=${binding.session}&protocol=4`
  const ws = new WebSocket(url, { headers: binding_headers(binding) })
  expect(
    await new Promise<number>((resolve) => {
      ws.onclose = (e) => resolve(e.code)
    }),
  ).toBe(stream_busy)
})

test('deleting during capped indefinite backoff prevents later delivery', async () => {
  await linked()
  expect((await control('enable')).status).toBe(200)
  await send('retry')

  for (let n = 0; n < 10; n++) expect(await step()).toEqual({ timers: 1 })

  expect((await control('status')).body.last_error).toBe('not_started:unavailable')
  expect((await api(path_sessions_delete, { session: binding.session }, fence)).status).toBe(200)
  await serve_peer(() => {
    throw Error('delivery after deletion')
  })
  expect(await step()).toEqual({ timers: 0 })
  await stop()
  await start()
  expect(await step()).toEqual({ timers: 0 })
  expect((await control('enable')).status).not.toBe(200)
  expect(calls).toBe(0)
})

async function hold() {
  const held = Promise.withResolvers<() => void>()
  await serve_peer((socket, { session, id }) => {
    held.resolve(() =>
      socket.end(JSON.stringify({ version: 1, session, id, reply: 'late' }) + '\n'),
    )
  })
  const id = await send('late')
  child!.proc.send('step')
  return { release: await held.promise, id }
}

test('a terminal ACK reconciles a lost checkpoint without another socket write', async () => {
  await linked()
  await control('enable')
  const { release } = await hold()
  const attempt = fs.readFileSync(registry())
  release()
  await child!.next()
  await stop()
  fs.writeFileSync(registry(), attempt)
  await start()
  expect(await step()).toEqual({ timers: 0 })
  const status = (await control('status')).body
  const chat = (await api(route('chat'))).body
  expect(calls).toBe(1)
  expect(status.last_error).toBeNull()
  expect(chat.answers_count).toBe(1)
  expect(status.last_success_ms).toBe(chat.items[0].answered_at_ms)
})

for (const revoke of ['disable', 'takeover', 'crash', 'shutdown']) {
  test(`a reply after ${revoke} cannot write or cause replay`, async () => {
    await linked()
    expect((await control('enable')).status).toBe(200)
    const { id, release } = await hold()
    const previous = fs.readFileSync(registry())

    if (revoke === 'shutdown' || revoke === 'crash') {
      await stop(revoke === 'crash')
      release()
      await start()
      expect(await step()).toEqual({ timers: 0 })
      expect((await control('status')).body.last_error).toBe('uncertain:restart')
      expect((await control('disable')).status).toBe(200)
    } else {
      if (revoke === 'disable') expect((await control('disable')).status).toBe(200)
      else await takeover()

      release()
      expect(await child!.next()).toEqual({ timers: 0 })

      if (revoke === 'takeover') await takeover('fixture')
    }

    await stop()

    if (revoke === 'takeover') fs.writeFileSync(registry(), previous)

    await start()
    expect(await step()).toEqual({ timers: 0 })
    expect((await control('status')).body.enabled).toBe(false)
    expect((await poll()).body.events).toEqual([])
    const chat = (await api(route('chat'))).body
    expect(chat.items).toMatchObject([{ id, state: 'failed' }])
    expect(chat.items[0].reply).not.toBe('late')
    expect(calls).toBe(1)
  })
}

async function takeover(owner = 'replacement') {
  const fields = { owner, session: binding.session, protocol: whiteboard_protocol }
  const headers = { authorization: machine, ...fence }
  const plan = (await api(wb + 'inspect', fields, headers)).body
  const res = await api(
    wb + 'attach',
    {
      ...fields,
      workflow_version: 1,
      revision: plan.revision,
      leave: plan.leave,
      displace: plan.displace,
      interrupt: plan.recovery,
    },
    headers,
  )
  expect(res.status).toBe(200)
  expect((await control('status')).status).toBe(403)
  binding = res.body
}

test('generation activation drops even a current-owner receiver', async () => {
  fs.unlinkSync(path.join(root, 'native.generation'))
  fence = {}
  await linked()
  await control('enable')
  await send('queued before activation')
  await stop()
  fs.writeFileSync(path.join(root, 'native.generation'), generation)
  await start()
  expect(await step()).toEqual({ timers: 0 })
  expect((await control('status')).status).toBe(412)
  binding = { ...binding, generation }
  expect((await control('status')).body.enabled).toBe(false)
})

test('legacy Codex registration releases the listener until explicit enrollment', async () => {
  await linked()
  await control('enable')
  const id = await send('queued')
  await stop()
  const saved = envelope_decode(fs.readFileSync(registry()), 'wake')

  if (!saved.ok) throw Error('invalid registry')

  const [{ receiver: _, ...rest }] = JSON.parse(Buffer.from(saved.envelope.payload).toString())
  const legacy = {
    ...rest,
    thread: crypto.randomUUID(),
    last_error: 'not_started:isolation',
    tries: 1,
  }
  fs.writeFileSync(
    registry(),
    envelope_encode({ kind: 'wake', label: '-', payload: Buffer.from(JSON.stringify([legacy])) }),
  )
  await start()
  expect((await cli('status')).enabled).toBe(false)
  expect(await step()).toEqual({ timers: 0 })
  expect((await poll()).body.events).toMatchObject([{ id }])

  for (const state of ['received', 'updated']) {
    expect((await api(route('ack'), { event: id, state }, binding_headers(binding))).status).toBe(
      200,
    )
  }

  expect((await cli('enable')).receiver).toBe(receiver)
})

for (const fault of [
  'foreign session',
  'foreign id',
  'wrong version',
  'blank',
  'duplicate',
  'truncated',
  'oversize',
  'invalid utf8',
]) {
  test(`${fault} reply pauses without replay; only authorized words leave`, async () => {
    await linked()
    await control('enable')
    const id = await send('only these words')
    await serve_peer((socket, frame) => {
      expect(frame).toEqual({
        version: 1,
        session: binding.session,
        id,
        kind: 'sketch_notify',
        request_id,
        text: 'only these words',
        include_sketch: false,
      })
      const valid = { version: 1, session: frame.session, id, reply: 'result' }
      const line = JSON.stringify(valid) + '\n'

      switch (fault) {
        case 'foreign session':
          return socket.end(JSON.stringify({ ...valid, session: 'other' }) + '\n')
        case 'foreign id':
          return socket.end(JSON.stringify({ ...valid, id: 'other' }) + '\n')
        case 'wrong version':
          return socket.end(JSON.stringify({ ...valid, version: 0 }) + '\n')
        case 'blank':
          return socket.end(JSON.stringify({ ...valid, reply: ' ' }) + '\n')
        case 'duplicate':
          return socket.end(line + line)
        case 'truncated':
          return socket.end(line.trimEnd())
        case 'oversize':
          return socket.end(' '.repeat(32768) + line)
        case 'invalid utf8': {
          const bytes = Buffer.from(line)
          bytes[bytes.indexOf('result')] = 0xff
          return socket.end(bytes)
        }
        default:
          throw Error('unknown fault')
      }
    })
    expect(await step()).toEqual({ timers: 0 })
    expect((await control('status')).body.last_error).toBe('uncertain:output')
    await stop()
    await start()
    expect(await step()).toEqual({ timers: 0 })
    expect(calls).toBe(1)
    expect((await api(route('chat'))).body.answers_count).toBe(0)
  })
}

for (const unsafe of [
  'directory mode',
  'directory symlink',
  'socket mode',
  'socket symlink',
  'file',
]) {
  test(`no event bytes sent through unsafe ${unsafe}`, async () => {
    await linked()
    await control('enable')
    await send('not shared')
    await serve_peer(() => {
      throw Error('unsafe endpoint reached')
    })
    const dir = path.dirname(endpoint())

    if (unsafe === 'directory mode') fs.chmodSync(dir, 0o755)

    if (unsafe === 'socket mode') fs.chmodSync(endpoint(), 0o666)

    if (unsafe === 'directory symlink' || unsafe === 'socket symlink') {
      const name = unsafe === 'directory symlink' ? dir : endpoint()
      fs.renameSync(name, name + '-target')
      fs.symlinkSync(name + '-target', name)
    }

    if (unsafe === 'file') {
      fs.unlinkSync(endpoint())
      fs.writeFileSync(endpoint(), '', { mode: 0o600 })
    }

    expect(await step()).toEqual({ timers: 0 })
    expect((await control('status')).body.last_error).toBe('not_started:endpoint')
    expect(calls).toBe(0)
  })
}
