import { createHmac } from 'node:crypto'
import { takeover_scope } from '../shared/takeover_scope'
import { BindingArchiveFull } from './http_attach'
import { expect, test } from 'bun:test'
import { SimulatedCrash, SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { Prng } from '../simulation/prng'
import { events_count_max, retired_message, whiteboard_protocol } from '../shared/whiteboard'
import { BoardEvents } from './board_events'
import { BoardRegistry } from './board_registry'
import { whiteboard_route } from './http_whiteboard'
import { takeover_key } from './whiteboard_keys'

const key = '1'.repeat(64)
const hash = '1'.repeat(16)
const protocol = whiteboard_protocol
const owner = 'session-one'
const id = (i: number) => i.toString(16).padStart(36, '0')
const request_id = '00000000-0000-7aaa-8000-000000000001'

function request(action: string, token: string, value?: object | string, origin?: string) {
  const body = typeof value === 'string' ? value : JSON.stringify(value)
  return new Request(`http://127.0.0.1/api/whiteboard/${action}`, {
    method: body ? 'POST' : 'GET',
    body,
    headers: {
      authorization: `Bearer ${token}`,
      'x-board-owner': owner,
      ...(body
        ? { 'content-type': 'application/json', 'content-length': `${Buffer.byteLength(body)}` }
        : {}),
      ...(origin ? { origin } : {}),
    },
  })
}

function environment() {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', Buffer.from(key))
  const link = (req: Request, local = true) =>
    whiteboard_route(req, registry, 'default', key, local)
  return { env, registry, link }
}

async function linked() {
  const { env, registry, link } = environment()
  const binding = await (await link(request('link', key, { owner, protocol }))).json()
  const session = String(binding.session)
  const host = String(binding.token)

  // The chat credential earlier boards issued. It is retired and grants nothing; a visitor needs
  // only the board's address, and any bearer a visitor sends is ignored.
  const pad = createHmac('sha256', key).update(`event:${session}:${owner}`).digest('hex')
  const visit = (action: string, value?: object | string, origin?: string) =>
    request(`${action}?session=${session}`, pad, value, origin)
  const run = (req: Request, local = true) => whiteboard_route(req, registry, session, key, local)
  const poll = request(`poll?protocol=${protocol}`, host)
  const { sketch_hash } = await (await run(poll)).json()
  const data = { kind: 'sketch_notify', sketch_hash, text: '筆\n 📝\t ', request_id }
  return { env, registry, session, host, pad, visit, run, poll, data }
}

test('local links require protocol 4, persist before replying and retry safely', async () => {
  const { env, registry, link } = environment()
  const fields = { owner, protocol }
  expect((await link(request('link', hash, fields))).status).toBe(403)
  expect((await link(request('link', key, fields), false)).status).toBe(403)
  expect((await link(request('link?session=ffffffffffffffff', key, fields))).status).toBe(400)
  const old = await link(request('link', key, { owner, protocol: protocol - 1 }))
  expect(await old.json()).toMatchObject({ code: 'upgrade_required' })
  env.disk.write_fault_armed = true
  await expect(link(request('link', key, fields))).rejects.toThrow(SimulatedCrash)
  expect(registry.list()).toHaveLength(1)
  const binding = await (await link(request('link', key, fields))).json()
  expect((await link(request('link', key, fields))).status).toBe(403)
  const reopen = request('link', key, fields)
  reopen.headers.set('x-binding-session', binding.session)
  reopen.headers.set('x-binding-proof', `Bearer ${binding.token}`)
  expect(await (await link(reopen)).json()).toEqual(binding)
  expect(binding).toMatchObject({ protocol, native: true })
  registry.close()
})

test('link access cannot control the room; visitor requests survive restart', async () => {
  const { env, registry, session, host, pad, visit, run, poll, data } = await linked()

  for (const action of ['binding', 'poll', 'ack', 'native/scene', 'native/edit']) {
    expect((await run(request(action, pad))).status).toBe(403)
    expect((await run(request(action, pad, {}))).status).toBe(403)
  }

  expect((await run(request('poll', host))).status).toBe(409)
  expect((await run(request(`poll?protocol=${protocol - 1}`, host))).status).toBe(409)
  expect((await run(poll, false)).status).toBe(403)
  expect((await run(visit('event', data, 'http://other'))).status).toBe(403)

  // A Send that does not name its board in the address is refused, its body drained.
  const refused = request('event', host, data)
  expect((await run(refused)).status).toBe(403)
  expect(refused.bodyUsed).toBe(true)
  expect((await run(visit('event', { ...data, sketch_hash: hash }))).status).toBe(409)
  expect((await (await run(poll)).json()).events).toEqual([])
  expect((await run(visit('event', data), false)).status).toBe(200)
  registry.close()
  const reopened = BoardRegistry.open(env)
  const again = (req: Request) => whiteboard_route(req, reopened, session, key, true)
  expect(reopened.owner(session)).toBe(owner)
  const recovered = await (await again(poll)).json()
  expect(recovered.events).toMatchObject([{ state: 'queued', ...data }])
  expect((await (await again(visit('event', data))).json()).id).toBe(recovered.events[0].id)
  const ink = reopened.board_open(session)!.document_state()

  for (const state of ['received', 'working', 'updated']) {
    const ack = { event: recovered.events[0].id, state, message: 'Answered.' }
    expect((await again(request('ack', host, ack))).status).toBe(200)
  }

  expect(await (await again(poll)).json()).toMatchObject({ events: [], agent_revision: 0 })
  expect(reopened.board_open(session)!.document_state()).toEqual(ink)
  reopened.close()
})

test('stage proofs bind the exact request and never return host tokens', async () => {
  const { registry, env, session, host, pad } = await linked()
  const origin = 'http://127.0.0.1'
  const next = 'other-owner'
  const scope = (action: 'inspect' | 'attach', revision = '') =>
    createHmac('sha256', takeover_key(key, null))
      .update(takeover_scope(action, session, next, revision))
      .digest('hex')
  const inspect = scope('inspect')
  const fields = { session, owner: next, protocol }
  const run = (
    action: string,
    token: string,
    body: object,
    local = true,
    site = origin,
    prepare = () => {},
  ) =>
    whiteboard_route(
      request(`stage-${action}?session=${session}`, token, body, site),
      registry,
      session,
      key,
      local,
      prepare,
    )
  const before = env.disk.read('sessions.registry')

  for (const wrong of ['', key, pad, host, takeover_key(key, null)]) {
    expect((await run('inspect', wrong, fields)).status).toBe(403)
  }

  expect((await run('inspect', inspect, fields, false)).status).toBe(403)
  expect((await run('inspect', inspect, fields, true, 'http://other')).status).toBe(403)
  expect((await run('inspect', inspect, { ...fields, owner })).status).toBe(403)
  expect((await run('inspect', inspect, { ...fields, session: 'default' })).status).toBe(403)
  const plan = await (await run('inspect', inspect, fields)).json()
  const { revision, leave, displace } = plan
  const move = { ...fields, revision, leave, displace, interrupt: null, workflow_version: 1 }
  expect((await run('attach', inspect, move)).status).toBe(403)
  const signed = scope('attach', revision)
  expect((await run('attach', signed, { ...move, revision: '0'.repeat(64) })).status).toBe(403)
  const full = () => {
    throw new BindingArchiveFull()
  }
  expect((await (await run('attach', signed, move, true, origin, full)).json()).code).toBe(
    'binding_archive_full',
  )
  expect(env.disk.read('sessions.registry')).toEqual(before)
  const confirmed = await (await run('attach', signed, move)).json()
  expect(Object.keys(confirmed).sort()).toEqual(['owner', 'revision', 'session'])
  expect(confirmed.session === session && confirmed.revision === revision).toBe(true)
  expect(confirmed.owner === next).toBe(true)
  expect((await run('attach', signed, move)).status).toBe(409)
  registry.close()
})

test('a poll before ACK fences both boards across restart', async () => {
  const { registry, env, session, pad, visit, host, run, poll, data } = await linked()
  const second = registry.link('other')

  if (second.kind !== 'created') throw Error(second.kind)

  const other = second.session.id
  const fields = { protocol, owner, session: other }
  const inspect = () => request('inspect', key, fields)
  expect((await run(inspect(), false)).status).toBe(403)
  expect((await run(request('inspect', pad, fields))).status).toBe(403)
  expect((await run(request('inspect', host, fields))).status).toBe(403)
  expect((await run(request('inspect', key, fields, 'http://127.0.0.1'))).status).toBe(403)
  const plan = await (await run(inspect())).json()
  expect(plan).toMatchObject({ leave: session, displace: 'other' })
  const confirm = ({ leave, displace, revision }: typeof plan) => ({
    leave,
    displace,
    revision,
    interrupt: null,
    workflow_version: 1,
  })
  const confirmed = () => request('attach', key, { ...fields, ...confirm(plan) })
  expect((await run(visit('event', data))).status).toBe(200)
  expect((await (await run(poll)).json()).events).toHaveLength(1)
  const before = env.disk.read('sessions.registry')
  expect(await (await run(confirmed())).json()).toMatchObject({ code: 'assignment_changed' })
  registry.close()
  const reopened = BoardRegistry.open(env)
  const again = (req: Request) => whiteboard_route(req, reopened, session, key, true)
  expect(await (await again(confirmed())).json()).toMatchObject({ code: 'assignment_changed' })
  const take = { session, owner: 'third', protocol }
  const second_plan = await (await again(request('inspect', key, take))).json()
  expect(
    await (await again(request('attach', key, { ...take, ...confirm(second_plan) }))).json(),
  ).toMatchObject({ code: 'event_in_flight' })
  expect(env.disk.read('sessions.registry')).toEqual(before)
  expect(reopened.owner(session)).toBe(owner)
  expect(reopened.owner(other)).toBe('other')
  reopened.close()
})

test('body reads and old credentials are fenced even when the original owner returns', async () => {
  const { registry, session, visit, host, run, poll, data } = await linked()
  const receipt = await (await run(visit('event', data))).json()
  expect((await (await run(poll)).json()).events).toHaveLength(1)
  const waiting = run(request('ack', host, { event: receipt.id, state: 'received' }))
  const edit = run(
    request('native/edit', host, {
      request_id: 'late_edit',
      base_sequence: 1,
      adds: [],
      updates: [],
      deletes: [],
    }),
  )

  // Both handlers authorized their headers, but neither has finished reading its body.
  for (const next of ['another', owner]) {
    const plan = registry.inspect_deliveries(key, session, next)!.public
    const confirmation = { ...plan, interrupt: plan.recovery }
    expect(registry.attach(key, session, next, confirmation)).toBe('attached')
  }

  expect((await waiting).status).toBe(403)
  expect((await edit).status).toBe(403)
  expect((await run(poll)).status).toBe(403)
  expect((await run(request('native/scene', host))).status).toBe(403)
  expect((await run(request('native/edit', host, {}))).status).toBe(403)
  const next = registry.credential(key, session, owner)
  expect(next === host).toBe(false)
  expect((await (await run(request(`poll?protocol=${protocol}`, next))).json()).events).toEqual([])
  expect((await (await run(visit('chat'))).json()).items[0]).toMatchObject({
    id: receipt.id,
    status: 'Interrupted by handoff',
    reply: null,
  })
  registry.close()
})

test('an authorized send awaiting its body cannot cross deletion and relinking', async () => {
  const { registry, session, visit, run, poll, data } = await linked()
  expect(registry.remove('default')).toBe('removed')
  const waiting = run(visit('event/v2', data))
  expect(registry.remove(session)).toBe('removed')
  const next = registry.link(owner)

  if (next.kind !== 'created') throw Error(next.kind)

  expect(next.session.id).not.toBe(session)
  expect((await waiting).status).toBe(404)
  expect((await run(poll)).status).toBe(403)
  expect((await whiteboard_route(poll, registry, next.session.id, key, true)).status).toBe(403)
  const lookup = registry.board(next.session.id)

  if (lookup.kind !== 'board') throw Error(lookup.kind)

  expect(lookup.board.events.latest()).toBeUndefined()
  registry.close()
})

test('only supported requests within the text and UTF-8 body limits are queued', async () => {
  const { registry, visit, run, poll, data } = await linked()
  const send = (value: object | string) => run(visit('event/v2', value))
  const retired = await send({ ...data, kind: 'interpret_request' })
  expect(retired.status).toBe(409)
  expect(await retired.json()).toEqual({ code: 'retired', message: retired_message })
  expect((await send({ ...data, kind: 'run' })).status).toBe(400)

  for (const text of ['a'.repeat(4001), '\x00', '\ud800', '\x0b', null]) {
    expect((await send({ ...data, text })).status).toBe(400)
  }

  const text = '🌱'.repeat(4000)
  const json = JSON.stringify({ ...data, text })
  const exact = json + ' '.repeat(16 * 1024 - Buffer.byteLength(json))
  expect((await send(exact + ' ')).status).toBe(413)
  expect((await (await run(poll)).json()).events).toEqual([])
  expect(await (await send(exact)).json()).toMatchObject({ ...data, text })
  registry.close()
})

test('a full queue refuses without losing a request; only completed slots can be reused', () => {
  const journal = BoardEvents.open(new SimulatedDisk())

  for (let n = 0; n < events_count_max; n++) journal.queue('sketch_notify', hash, n, id(n))

  const before = journal.outstanding()
  expect(journal.queue('sketch_notify', hash, 65, id(65))).toBe('full')
  expect(journal.outstanding()).toEqual(before)
  expect(journal.stream_next(new Set())?.id).toBe(id(0))
  expect(journal.ack(id(0), 'updated')).toBe('transition')
  expect(journal.ack(id(0), 'received')).toMatchObject({ state: 'received' })
  expect(journal.ack(id(0), 'updated')).toMatchObject({ state: 'updated' })
  expect(journal.ack(id(0), 'updated')).toMatchObject({ state: 'updated' })
  expect(journal.ack(id(0), 'working')).toBe('transition')
  expect(journal.queue('sketch_notify', hash, 65, id(65))).toMatchObject({ id: id(65) })
  expect(journal.outstanding().slice(0, -1)).toEqual(before.slice(1))
})

test('journal recovery never exposes an uncommitted transition (replay SEED=n)', () => {
  const first = Number(process.env.SEED ?? 0)

  for (let seed = first; seed < first + (process.env.SEED ? 1 : 12); seed++) {
    const rng = new Prng(seed)
    const disk = new SimulatedDisk()
    let events = BoardEvents.open(disk)
    const event_id = id(seed)

    for (const state of ['queued', 'received', 'working', 'updated'] as const) {
      if (state === 'received') expect(events.stream_next(new Set())?.id).toBe(event_id)

      const transition = () =>
        state === 'queued'
          ? events.queue('sketch_notify', hash, seed, event_id)
          : events.ack(event_id, state)
      const before = events.outstanding()
      disk.write_fault_armed = true
      expect(transition, `seed ${seed}, ${state}`).toThrow(SimulatedCrash)
      expect(events.outstanding()).toEqual(before)

      if (rng.chance(0.5)) events = BoardEvents.open(disk)

      expect(events.outstanding()).toEqual(before)
      expect(transition()).toMatchObject({ state })

      if (rng.chance(0.5)) events = BoardEvents.open(disk)

      expect(events.latest()).toMatchObject({ state })
    }

    expect(BoardEvents.open(disk).outstanding()).toEqual([])
  }
})

// Each device turns its own page, so only the request says where the person was.
test('a request names its page, kept across restart and handed to the host', async () => {
  const { env, registry, session, visit, run, poll } = await linked()
  const words = { kind: 'sketch_notify', request_id, include_sketch: false, text: 'Draw it here.' }
  const send = (value: object) => run(visit('event/v2', value))

  for (const page of ['page', 'shape:a', 5, null, `page:${'a'.repeat(129)}`]) {
    expect((await send({ ...words, page })).status).toBe(400)
  }

  expect((await send({ ...words, page: 'page:second' })).status).toBe(200)
  expect((await (await run(poll)).json()).events).toMatchObject([{ page: 'page:second' }])
  registry.close()
  const reopened = BoardRegistry.open(env)
  const again = (req: Request) => whiteboard_route(req, reopened, session, key, true)
  expect((await (await again(poll)).json()).events).toMatchObject([{ page: 'page:second' }])

  // A retry is the same request wherever the device has turned to since.
  const retried = await (await again(visit('event/v2', { ...words, page: 'page:third' }))).json()
  expect(retried.page).toBe('page:second')
  reopened.close()
})

// The host is told the name the page had, read from the board's own page: a page cannot name
// itself in what it sends.
test('a request from a named page carries its name to the host', async () => {
  const { host, visit, run, poll } = await linked()
  const scene = await (await run(request('native/scene', host))).json()
  const page_edit = {
    request_id: 'named-page', base_sequence: scene.base_sequence, updates: [], deletes: [],
    adds: [{ id: 'page:new-flow', name: 'Login flow' }],
  }
  const edited = await (await run(request('native/edit', host, page_edit))).json()
  const page = edited.minted[0].id as string
  const words = { kind: 'sketch_notify', include_sketch: false, text: 'Draw it here.' }
  const forged = { ...words, request_id, page, page_name: 'Elsewhere' }
  expect((await run(visit('event/v2', forged))).status).toBe(400)
  expect((await run(visit('event/v2', { ...words, request_id, page }))).status).toBe(200)
  const other = '00000000-0000-7aaa-8000-000000000002'
  const unknown = { ...words, request_id: other, page: 'page:gone' }
  expect((await run(visit('event/v2', unknown))).status).toBe(200)
  const events = (await (await run(poll)).json()).events
  expect(events).toMatchObject([{ page, page_name: 'Login flow' }, { page: 'page:gone' }])
  expect(events[1].page_name).toBeUndefined()
})
