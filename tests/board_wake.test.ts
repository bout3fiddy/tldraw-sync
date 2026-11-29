import { afterEach, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { binding_install } from '../src/cli/whiteboard_file'
import { binding_headers } from '../src/cli/whiteboard_scope'
import { whiteboard_protocol, type Binding } from '../src/shared/whiteboard'
import { path_sessions_delete } from '../src/shared/constants'
import { stream_busy, stream_path } from '../src/shared/request_stream'

const thread = '01234567-89ab-4def-89ab-0123456789ab'
const request_id = '00000000-0000-7aaa-8000-000000000001'
const generation = `n1-${'4'.repeat(32)}`
let fence: Record<string, string>
let root: string
let child: ReturnType<typeof launch> | null
let port: number
let binding: Binding
let machine: string

function launch(mode: string) {
  const messages: any[] = []
  let notify: ((message: any) => void) | null = null
  const proc = Bun.spawn([process.execPath, 'tests/fixtures/codex-wake/daemon.ts', root, mode], {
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
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wake-test-')))
  fs.writeFileSync(path.join(root, 'index.html'), '<html></html>')
  fs.writeFileSync(path.join(root, 'native.generation'), generation)
  fence = { 'x-board-generation': generation }
})

afterEach(async () => {
  if (child) {
    child.proc.kill('SIGKILL')
    await child.proc.exited
    child = null
  }

  fs.rmSync(root, { recursive: true, force: true })
})

async function start(mode = 'fixture') {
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
      ...(action === 'enable' ? { thread } : {}),
    },
    operator(),
  )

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
      ...(action === 'enable' ? ['--codex-thread', thread] : []),
    ],
    { env: { ...process.env, BOARD_DATA_DIR: root }, timeout: 5000, stdout: 'pipe' },
  )
  const result = JSON.parse(await new Response(proc.stdout).text())
  expect(await proc.exited).toBe(0)
  return result
}

test('a standalone send survives a crash without waking the registered receiver', async () => {
  await linked()
  expect((await cli('enable')).enabled).toBe(true)
  const body = { key: request_id, message: 'Words from the Mac.' }
  const post = () => api(route('say'), body, binding_headers(binding))
  const receipt = await post()
  expect(receipt).toMatchObject({ status: 200, body: { answer_seq: 1 } })
  await stop(true)
  await start()
  expect(await post()).toEqual(receipt)
  expect(await step()).toMatchObject({ calls: 0, timers: 0 })
  expect(await cli('status')).toMatchObject({ oldest_pending: null, last_success_ms: null })
  expect((await api(route('chat'))).body).toMatchObject({
    answers_count: 1, items: [], messages: [{ text: body.message, answer_seq: 1 }],
  })
}, 20000)

test('offline daemon recovers one durable reply without chat after pre-send crash', async () => {
  await linked()
  expect(await cli('enable')).toMatchObject({ enabled: true, receiver: 'simulated_receiver' })
  const id = await send('offline answer')
  const poll = route('poll') + `&protocol=${whiteboard_protocol}`
  expect((await api(poll, undefined, binding_headers(binding))).status).toBe(409)
  expect(
    (await api(route('ack'), { event: id, state: 'received' }, binding_headers(binding))).status,
  ).toBe(409)
  const url = `ws://127.0.0.1:${port}${stream_path}?session=${binding.session}&protocol=4`
  const peer = new WebSocket(url, { headers: binding_headers(binding) })
  const code = await new Promise<number>((resolve) => {
    peer.onclose = (e) => resolve(e.code)
  })
  expect(code).toBe(stream_busy)
  expect(await cli('status')).toMatchObject({
    oldest_pending: { event: id },
    last_success_ms: null,
  })
  await stop(true)
  await start()
  expect(await step()).toMatchObject({ calls: 1 })
  expect(await send('offline answer')).toBe(id)
  expect(await step()).toMatchObject({ calls: 1, timers: 0 })
  await stop()
  await start()
  expect(await step()).toMatchObject({ calls: 0, timers: 0 })
  const chat = (await api(route('chat'))).body
  expect(chat.answers_count).toBe(1)
  expect(chat.items).toMatchObject([
    { id, state: 'updated', reply: 'offline answer', answer_seq: 1 },
  ])
  expect((await cli('status')).last_success_ms).toBeGreaterThan(0)
  expect((await cli('disable')).enabled).toBe(false)
}, 20000)

test('operator plus binding required; production isolation refusal stays paused', async () => {
  await linked('production')
  const body = { action: 'enable', thread }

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
  expect((await api(route('wake'), { ...body, thread: 'latest' }, operator())).status).toBe(400)
  expect((await control('status')).body.enabled).toBe(false)
  expect((await cli('enable')).receiver).toBe('live_isolation_unsupported')
  const event = await send('no dispatch')
  expect(await step()).toMatchObject({ timers: 0 })
  expect(await cli('status')).toMatchObject({
    oldest_pending: { event },
    last_success_ms: null,
    last_error: 'not_started:isolation',
  })
  await stop()
  await start('production')
  expect(await step()).toMatchObject({ timers: 0 })
  expect((await control('status')).body.last_error).toBe('not_started:isolation')
  const chat = (await api(route('chat'))).body
  expect(chat.answers_count).toBe(0)
  expect(chat.items).toMatchObject([{ id: event, state: 'queued', reply: null }])
}, 15000)

test('deleting during backoff cancels the retry across restart', async () => {
  await linked()
  expect((await control('enable')).status).toBe(200)
  await send('retry')
  expect(await step()).toMatchObject({ calls: 1, timers: 1 })
  expect((await control('status')).body.last_error).toBe('not_started:spawn')
  expect((await api(path_sessions_delete, { session: binding.session }, fence)).status).toBe(200)
  expect(await step()).toMatchObject({ calls: 1, timers: 0 })
  await stop()
  await start()
  expect(await step()).toMatchObject({ calls: 0, timers: 0 })
  expect((await control('enable')).status).not.toBe(200)
})

test('a committed terminal ACK reconciles a lost success checkpoint', async () => {
  await linked()
  expect((await control('enable')).status).toBe(200)
  await send('late')
  expect(await step()).toEqual({ held: true })
  const file = path.join(root, 'wake.registry')
  const attempt = fs.readFileSync(file)
  child!.proc.send('release')
  expect(await child!.next()).toMatchObject({ calls: 1 })
  await stop()

  // Reproduce the durable prefix just after the reply ACK and before clearing the attempt.
  fs.writeFileSync(file, attempt)
  await start()
  expect(await step()).toMatchObject({ calls: 0, timers: 0 })
  const status = (await control('status')).body
  expect(status.last_error).toBeNull()
  const chat = (await api(route('chat'))).body
  expect(chat.answers_count).toBe(1)
  expect(status.last_success_ms).toBe(chat.items[0].answered_at_ms)
})

test('a definite spawn refusal exhausts its retry budget even across restarts', async () => {
  await linked()
  expect((await control('enable')).status).toBe(200)
  await send('retry')
  expect(await step()).toMatchObject({ calls: 1, timers: 1 })
  await stop()
  await start()
  expect(await step()).toMatchObject({ calls: 1, timers: 1 })
  expect(await step()).toMatchObject({ calls: 2, timers: 0 })
  await stop()
  await start()
  expect(await step()).toMatchObject({ calls: 0, timers: 0 })
  expect((await control('status')).body.last_success_ms).toBeNull()
})

test('activating a generation never carries over the old receiver', async () => {
  fs.unlinkSync(path.join(root, 'native.generation'))
  fence = {}
  await linked()
  expect((await control('enable')).status).toBe(200)
  await send('queued before activation')
  await stop()
  fs.writeFileSync(path.join(root, 'native.generation'), generation)
  await start()
  expect(await step()).toMatchObject({ calls: 0, timers: 0 })
  expect((await control('status')).status).toBe(412)
  binding = { ...binding, generation }
  expect((await control('status')).body.enabled).toBe(false)
})

for (const revoke of ['disable', 'takeover', 'restart', 'shutdown']) {
  test(`late completion after ${revoke} cannot write or trigger a second resume`, async () => {
    await linked()
    expect((await control('enable')).status).toBe(200)
    const id = await send('late')
    expect(await step()).toEqual({ held: true })
    const file = path.join(root, 'wake.registry')
    const previous = fs.readFileSync(file)

    if (revoke === 'restart' || revoke === 'shutdown') {
      await stop(revoke === 'restart')
      await start()
      expect(await step()).toMatchObject({ calls: 0, timers: 0 })
      expect((await control('status')).body.last_error).toBe('uncertain:restart')
      expect((await control('disable')).status).toBe(200)
    } else {
      if (revoke === 'disable') expect((await control('disable')).status).toBe(200)
      else await takeover()

      child!.proc.send('release')
      expect(await child!.next()).toMatchObject({ calls: 1, aborted: true, timers: 0 })

      // Return to the original owner name: only the term, not the owner or session, now differs.
      if (revoke === 'takeover') await takeover('fixture')
    }

    await stop()

    // An old private registration left behind at the ownership commit is already powerless.
    if (revoke === 'takeover') fs.writeFileSync(file, previous)

    await start()
    expect(await step()).toMatchObject({ calls: 0, timers: 0 })
    expect((await control('status')).body.enabled).toBe(false)
    const poll = await api(route('poll') + '&protocol=4', undefined, binding_headers(binding))
    expect(poll.body.events).toEqual([])
    const chat = (await api(route('chat'))).body
    expect(JSON.stringify(chat.items)).toContain(id)
    expect(JSON.stringify(chat.items)).not.toContain('late result')
  }, 12000)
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
