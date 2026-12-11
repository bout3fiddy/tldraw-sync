// A board's chat at the routes a pad, the Mac stage and a host use: words alone or with the
// sketch, the host's view of each request, the agent's answer, and who may read any of it:
// anyone with the board's address, and no further.
// Method: drive `whiteboard_route` on a simulated registry, as the network edge would.

import { expect, test } from 'bun:test'
import { SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { VirtualTime } from '../simulation/virtual_time'
import { chat_wait_ms, chat_waiters_max } from '../shared/constants'
import { chat_item, listening_key } from '../shared/board_chat'
import {
  retired_message,
  whiteboard_protocol,
  work_steps_max,
  work_steps_valid,
} from '../shared/whiteboard'
import { BoardEvents } from './board_events'
import { BoardRegistry } from './board_registry'
import { sessions_list_response } from './http_sessions'
import { whiteboard_route } from './http_whiteboard'
import { envelope_encode } from './storage'

const key = '2'.repeat(64)
const protocol = whiteboard_protocol
const request_id = (n: number) =>
  `00000000-${n.toString(16).padStart(4, '0')}-7aaa-8000-00000000000${n % 10}`

type Headers = Record<string, string>

function request(action: string, token: string | null, data?: object, headers: Headers = {}) {
  const body = data ? JSON.stringify(data) : undefined
  return new Request(`http://mac.local/api/whiteboard/${action}`, {
    method: data ? 'POST' : 'GET',
    body,
    headers: {
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      ...(body
        ? { 'content-type': 'application/json', 'content-length': `${Buffer.byteLength(body)}` }
        : {}),
      ...headers,
    },
  })
}

async function linked(owner = 'chat-owner') {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  const link = request('link', key, { owner, protocol })
  const binding = await (await whiteboard_route(link, registry, 'default', key, true)).json()
  const session = binding.session as string
  const owner_header = { 'x-board-owner': owner }
  const host = (action: string, data?: object) =>
    whiteboard_route(
      request(action, binding.token, data, owner_header),
      registry,
      session,
      key,
      true,
    )

  // A page that opened the board's link from another machine: no credential, nothing local.
  const pad = (action: string, data?: object, token: string | null = null) => {
    const address = `${action}${action.includes('?') ? '&' : '?'}session=${session}`
    return whiteboard_route(request(address, token, data), registry, session, key, false)
  }
  const poll = async () => (await (await host(`poll?protocol=${protocol}`)).json()) as any
  const lookup = registry.board(session)

  if (lookup.kind !== 'board') throw Error('the linked board did not open')

  const board = lookup.board
  return { env, registry, session, host, pad, poll, board, token: binding.token }
}

test('standalone text changes only its board chat, not scene, history or delivery', async () => {
  const { env, registry, board, session, host, pad, poll } = await linked()
  const other = registry.link('other')

  if (other.kind !== 'created') throw Error('expected another board')

  const scene = board.native.scene_read()
  const disk = env.disk_board(session)
  const history = disk.read('native.journal')
  const notices: boolean[] = []
  const unsubscribe = registry.subscribe(session, (detached) => notices.push(detached))!
  const message = 'No request needed.\nHere is an update.'
  const body = { key: request_id(1), message }
  const say = () => host(`say?session=${session}`, body)
  const receipt = { session, key: body.key, answer_seq: 1 }
  expect(await (await say()).json()).toEqual(receipt)
  const chat = await (await pad('chat')).json()
  expect(chat.items).toEqual([])
  expect(chat.messages).toEqual([
    { text: message, created_at_ms: env.time.now_ms(), answer_seq: 1 },
  ])
  expect(chat.answers_count).toBe(1)
  const journal = disk.read('events.state')
  expect(await (await say()).json()).toEqual(receipt)
  expect((await host(`say?session=${session}`, { ...body, message: 'Changed' })).status).toBe(409)
  expect(disk.read('events.state')).toEqual(journal)
  expect(await (await pad(`chat?since=${chat.changes_count}`)).json()).toEqual({
    protocol,
    session,
    changes_count: chat.changes_count,
    answers_count: 1,
    items: null,
    listening: ['Agent'],
    crew: ['Agent'],
    members: [{ id: 'initial', label: 'Agent' }],
  })
  expect(notices).toEqual([])
  expect((await poll()).events).toEqual([])
  expect(board.events.stream_next(new Set())).toBeNull()
  expect(board.native.scene_read()).toEqual(scene)
  expect(disk.read('native.journal')).toEqual(history)
  expect(env.disk_board(other.session.id).read('events.state')).toBeNull()
  unsubscribe()
  registry.close()
})

test('say checks current board authority again after the body read', async () => {
  const { env, registry, session, token, host } = await linked()
  const owner = 'chat-owner'
  const other = registry.link('other')

  if (other.kind !== 'created') throw Error('expected another board')

  const target = other.session.id
  const body = { key: request_id(1), message: 'Only to my board.' }
  const send = (local: boolean, auth: string | null, destination: string, headers: Headers) =>
    whiteboard_route(
      request(`say?session=${destination}`, auth, body, headers),
      registry,
      destination,
      key,
      local,
    )
  const headers = { 'x-board-owner': owner }
  expect((await send(false, token, session, headers)).status).toBe(403)
  expect((await send(true, null, session, headers)).status).toBe(403)
  expect((await send(true, token, target, { 'x-board-owner': 'other' })).status).toBe(403)
  expect(
    (await send(true, token, session, { ...headers, origin: 'http://mac.local' })).status,
  ).toBe(403)
  expect((await host('say', body)).status).toBe(403)

  for (const invalid of [
    { ...body, event: 'fake' },
    { ...body, selection: {} },
    { ...body, key: 'bad' },
    { ...body, message: '\u0001' },
    { ...body, message: '   ' },
    { ...body, message: 'x'.repeat(4001) },
  ]) {
    expect((await host(`say?session=${session}`, invalid)).status).toBe(400)
  }

  // No timers: host_route has checked the old token and yielded to body_read. Transfer the
  // board before that read resumes. Even reacquiring the same owner name cannot reuse its token.
  const pending = send(true, token, session, headers)

  for (const incoming of ['replacement', owner]) {
    const plan = registry.inspect_deliveries(key, session, incoming)!.public
    expect(registry.attach(key, session, incoming, { ...plan, interrupt: null })).toBe('attached')
  }

  expect((await pending).status).toBe(403)
  expect((await send(true, token, session, headers)).status).toBe(403)
  expect(env.disk_board(session).read('events.state')).toBeNull()
  expect(env.disk_board(target).read('events.state')).toBeNull()
  registry.close()
})

test('words alone queue without naming a sketch, and need words', async () => {
  const { pad, poll, board, registry } = await linked()
  const words = { kind: 'sketch_notify', request_id: request_id(1), include_sketch: false }
  const text = 'Say the gateway times out instead'

  // Refused without mutation: no words, blank words, a sketch named, a flag that is no flag.
  for (const body of [
    words,
    { ...words, text: '  \n ' },
    { ...words, text, sketch_hash: board.document_state().hash },
    { ...words, text, include_sketch: 'no' },
  ]) {
    expect((await pad('event/v2', body)).status).toBe(400)
  }

  expect(await (await pad('event/v2', words)).json()).toMatchObject({ code: 'text_required' })
  expect((await poll()).events).toEqual([])
  const receipt = await (await pad('event/v2', { ...words, text })).json()
  expect(receipt).toMatchObject({ ...words, text, state: 'queued' })
  expect(receipt.sketch_hash).toBe(board.document_state().hash)

  // The host is handed exactly what it has always had, and whether the sketch went.
  const [polled] = (await poll()).events
  expect(polled).toEqual(receipt)
  expect(Object.keys(polled).sort()).toEqual([
    'created_at_ms',
    'id',
    'include_sketch',
    'kind',
    'request_id',
    'sketch_hash',
    'state',
    'text',
  ])
  expect(board.events.latest()).not.toHaveProperty('shapes_count')
  registry.close()
})

test('a retry is the same request, never a second one, and never a different one', async () => {
  const { pad, poll, board, registry } = await linked()
  const sketch_hash = board.document_state().hash
  const words = {
    kind: 'sketch_notify',
    request_id: request_id(2),
    include_sketch: false,
    text: 'Hi',
  }
  const first = await (await pad('event/v2', words)).json()
  expect(await (await pad('event/v2', words)).json()).toEqual(first)

  // The same key with the sketch added, or other words, is a conflict and changes nothing.
  const with_sketch = { ...words, include_sketch: true, sketch_hash }
  expect((await pad('event/v2', with_sketch)).status).toBe(409)
  expect((await pad('event/v2', { ...words, text: 'Hello' })).status).toBe(409)

  // With the sketch, a retry must name the same sketch; absent means the sketch, as before.
  const sketch = {
    kind: 'sketch_notify',
    request_id: request_id(3),
    sketch_hash,
    include_sketch: true,
  }
  const sent = await (await pad('event/v2', sketch)).json()
  const legacy = { kind: 'sketch_notify', request_id: request_id(3), sketch_hash }
  expect(await (await pad('event/v2', legacy)).json()).toEqual(sent)
  const alone = { kind: 'sketch_notify', request_id: request_id(3), include_sketch: false }
  expect((await pad('event/v2', { ...alone, text: 'x' })).status).toBe(409)
  expect((await poll()).events).toHaveLength(2)
  expect(board.events.latest()).toMatchObject({ shapes_count: 0, revision_sent: 0 })

  // Words alone are the same words whatever the sketch has become since.
  const journal = BoardEvents.open(new SimulatedDisk())
  const request = { request_id: request_id(4), text: 'Again', include_sketch: false }
  const queued = journal.queue('sketch_notify', '1'.repeat(16), 1, '0'.repeat(36), request)
  expect(journal.replay('sketch_notify', '2'.repeat(16), request)).toEqual(queued)
  registry.close()
})

test('the list of boards says where an agent is at work, while it is there', async () => {
  const { pad, host, poll, registry, session } = await linked()
  const working = async () => (await sessions_list_response(registry).json()).working
  const words = { kind: 'sketch_notify', request_id: request_id(6), include_sketch: false }
  const { id } = await (await pad('event/v2', { ...words, text: 'Build it' })).json()
  const ack = (state: string, message?: string) => host('ack', { event: id, state, message })
  expect((await poll()).events).toMatchObject([{ id }])
  const leave = registry.subscribe(session, () => {})!

  // Sent and taken is not yet work.
  expect(await working()).toEqual([])
  expect((await ack('received')).status).toBe(200)
  expect(await working()).toEqual([])
  expect((await ack('working', 'Building')).status).toBe(200)
  expect(await working()).toEqual([session])

  // An agent that went away in the middle of it is not at work, and one that came back is.
  leave()
  expect(await working()).toEqual([])
  const leave_again = registry.subscribe(session, () => {})!
  expect(await working()).toEqual([session])
  expect((await ack('updated', 'Built')).status).toBe(200)
  expect(await working()).toEqual([])
  leave_again()
  registry.close()
})

test('the list of boards says where an agent is there, at work or not, while it is', async () => {
  const { pad, host, poll, registry, session } = await linked()
  const listed = async () => {
    const { listening, working } = await sessions_list_response(registry).json()
    return { listening, working }
  }
  const ack = (event: string, state: string, message?: string) =>
    host('ack', { event, state, message })

  // No listener, no agent there, though one has joined the board.
  expect(await listed()).toEqual({ listening: [], working: [] })
  const leave = registry.subscribe(session, () => {})!
  expect(await listed()).toEqual({ listening: [session], working: [] })

  // At work it is there; its work done, it waits there.
  const words = { kind: 'sketch_notify', request_id: request_id(7), include_sketch: false }
  const { id } = await (await pad('event/v2', { ...words, text: 'Build it' })).json()
  expect((await poll()).events).toMatchObject([{ id }])
  expect((await ack(id, 'received')).status).toBe(200)
  expect((await ack(id, 'working', 'Building')).status).toBe(200)
  expect(await listed()).toEqual({ listening: [session], working: [session] })
  expect((await ack(id, 'updated', 'Built')).status).toBe(200)
  expect(await listed()).toEqual({ listening: [session], working: [] })

  // Gone, it is not there.
  leave()
  expect(await listed()).toEqual({ listening: [], working: [] })
  registry.close()
})

test('a status line is short; the answer is the final acknowledgement and is kept', async () => {
  const { pad, host, poll, board, registry } = await linked()
  const words = { kind: 'sketch_notify', request_id: request_id(5), include_sketch: false }
  const { id } = await (await pad('event/v2', { ...words, text: 'Which path?' })).json()
  const ack = (state: string, message?: string) => host('ack', { event: id, state, message })
  expect((await ack('received')).status).toBe(404)
  expect((await poll()).events).toMatchObject([{ id }])
  expect((await ack('received')).status).toBe(200)
  expect((await ack('working', 'x'.repeat(281))).status).toBe(400)
  expect((await ack('working', 'Reading the sketch')).status).toBe(200)

  // Refused answers change nothing: too long, controls, nothing but blanks.
  for (const message of ['🌱'.repeat(4001), 'a\x00b', '   ']) {
    expect((await ack('updated', message)).status).toBe(400)
  }

  expect(board.events.latest()).toMatchObject({ state: 'working', message: 'Reading the sketch' })
  const answer = '🌱'.repeat(3990) + '\nThe lower'
  expect(await (await ack('updated', answer)).json()).toMatchObject({ state: 'updated' })
  expect(board.events.latest()).toMatchObject({ message: answer, answer_seq: 1 })

  // Repeating the end changes nothing, and the host never sees the answer again.
  expect((await ack('updated', 'Something else')).status).toBe(200)
  expect(board.events.latest()).toMatchObject({ message: answer, answer_seq: 1 })
  expect((await poll()).events).toEqual([])
  registry.close()
})

// Each new status line is a step of the request: kept in order with its time, the newest
// fifty, through the answer and a restart, and read by the page with the rest of the chat.
test('what an agent says it is doing is kept as the steps of its request', async () => {
  const { pad, host, poll, board, registry } = await linked()
  const words = { kind: 'sketch_notify', request_id: request_id(7), include_sketch: false }
  const { id } = await (await pad('event/v2', { ...words, text: 'Fix the paste.' })).json()
  const ack = (state: string, message?: string) => host('ack', { event: id, state, message })
  await poll()
  expect((await ack('received')).status).toBe(200)
  expect(board.events.latest()?.steps).toBeUndefined()
  expect((await ack('working', 'Reading the composer')).status).toBe(200)
  expect((await ack('working', 'Reading the composer')).status).toBe(200)
  expect((await ack('working')).status).toBe(200)
  expect((await ack('working', 'Changing the recorder')).status).toBe(200)
  const steps = board.events.latest()!.steps!
  expect(steps.map((step) => step.text)).toEqual(['Reading the composer', 'Changing the recorder'])
  expect(steps[1]!.at_ms).toBeGreaterThanOrEqual(steps[0]!.at_ms)
  expect(chat_item(board.events.latest()!).steps).toEqual(steps)

  for (let n = 0; n < work_steps_max; n++) await ack('working', `Step ${n}`)

  const kept = board.events.latest()!.steps!
  expect(kept).toHaveLength(work_steps_max)
  expect([kept[0]!.text, kept.at(-1)!.text]).toEqual(['Step 0', `Step ${work_steps_max - 1}`])
  expect((await ack('updated', 'Pasting no longer stops it.')).status).toBe(200)
  expect(board.events.latest()).toMatchObject({ state: 'updated', steps: kept })
  expect(chat_item(board.events.latest()!)).toMatchObject({ reply: 'Pasting no longer stops it.' })
  expect(chat_item(board.events.latest()!).steps).toEqual(kept)
  expect(work_steps_valid([{ at_ms: 2, text: 'b' }, { at_ms: 1, text: 'a' }])).toBe(false)
  expect(work_steps_valid([{ at_ms: 1, text: '' }])).toBe(false)
  registry.close()
})

test('any page with the link reads the chat, every word and receipt', async () => {
  const { pad, host, token, board, registry, session } = await linked()
  const text = 'Good. How long should the hold be?'
  const sketch_hash = board.document_state().hash
  await pad('event/v2', { kind: 'sketch_notify', request_id: request_id(6), sketch_hash })
  const words = { kind: 'sketch_notify', request_id: request_id(7), include_sketch: false, text }
  const { id } = await (await pad('event/v2', words)).json()

  expect((await host(`poll?protocol=${protocol}`)).status).toBe(200)

  for (const state of ['received', 'working']) await host('ack', { event: id, state })

  await host('ack', { event: id, state: 'updated', message: 'Two minutes.' })

  // Not a page from elsewhere, nor one that does not name this board in its address.
  const foreign = request(`chat?session=${session}`, null, undefined, {
    origin: 'http://elsewhere',
  })
  expect((await whiteboard_route(foreign, registry, session, key, false)).status).toBe(403)
  const unnamed = request('chat', null)
  expect((await whiteboard_route(unnamed, registry, session, key, false)).status).toBe(403)
  const other = request('chat?session=abcdabcdabcdabcd', null)
  expect((await whiteboard_route(other, registry, session, key, false)).status).toBe(403)

  // A bearer of any kind changes nothing: the host's own token reads what a stranger reads.
  const chat = await (await pad('chat')).json()
  expect(await (await pad('chat', undefined, token)).json()).toEqual(chat)
  const same_origin = { origin: 'http://mac.local' }
  const page = request(`chat?session=${session}`, null, undefined, same_origin)
  expect(await (await whiteboard_route(page, registry, session, key, false)).json()).toEqual(chat)
  expect(chat).toMatchObject({ protocol, session, answers_count: 1 })
  expect(chat.items).toMatchObject([
    { include_sketch: true, text: null, sketch_hash, shapes_count: 0, state: 'queued' },
    {
      id,
      include_sketch: false,
      text,
      sketch_hash: null,
      state: 'updated',
      status: null,
      reply: 'Two minutes.',
      answer_seq: 1,
      canvas_revision: null,
    },
  ])
  expect(chat.items[1].answered_at_ms).toBeGreaterThanOrEqual(chat.items[1].created_at_ms)

  // Nothing changed since: the answer is the count alone.
  const quiet = await (await pad(`chat?since=${chat.changes_count}`)).json()
  expect(quiet).toEqual({ ...chat, items: null })
  expect((await pad('chat?since=x')).status).toBe(400)
  registry.close()
})

test('a visitor gains no host control, and retired pairing routes hand out nothing', async () => {
  const { registry, session, pad, poll, board } = await linked()
  const words = { kind: 'sketch_notify', request_id: request_id(8), include_sketch: false }
  const { id } = await (await pad('event/v2', { ...words, text: 'Hi' })).json()
  const before = await poll()
  const scene = board.native.scene_read()
  const edit = { request_id: 'visitor_edit', base_sequence: 1, adds: [], updates: [], deletes: [] }

  // Neither a stranger nor this board's own page, from this Mac or not, with the owner named.
  for (const local of [false, true]) {
    const as_visitor = (action: string, data?: object) => {
      const address = `${action}${action.includes('?') ? '&' : '?'}session=${session}`
      const owner = { 'x-board-owner': 'chat-owner' }
      return whiteboard_route(request(address, null, data, owner), registry, session, key, local)
    }

    for (const [action, data] of [
      [`poll?protocol=${protocol}`, undefined],
      ['binding', undefined],
      ['native/scene', undefined],
      ['native/edit', edit],
      ['ack', { event: id, state: 'updated', message: 'Taken over.' }],
      ['inspect', { owner: 'visitor', protocol, session }],
      ['attach', { owner: 'visitor', protocol, session }],
      ['stage-inspect', { owner: 'visitor', protocol, session }],
      ['stage-attach', { owner: 'visitor', protocol, session }],
      ['link', { owner: 'visitor', protocol }],
      ['stage', undefined],
      ['enroll', undefined],
      ['forget', undefined],
    ] as const) {
      const response = await as_visitor(action, data)
      expect(response.status, `${action} from local=${local}`).toBe(403)
      expect(JSON.stringify(await response.json())).not.toMatch(/token/)
    }
  }

  // Nothing moved: the queue, the scene, the owner and the event's state are as they were.
  expect(await poll()).toEqual(before)
  expect(board.native.scene_read()).toEqual(scene)
  expect(registry.owner(session)).toBe('chat-owner')
  expect(registry.list().filter((row) => registry.owner(row.id) === 'visitor')).toEqual([])
  expect(board.events.latest()).toMatchObject({ id, state: 'queued' })
  registry.close()
})

test('an unlinked board has no chat: reads and sends are refused without mutation', async () => {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  const visit = (action: string, data?: object) =>
    whiteboard_route(
      request(`${action}?session=default`, null, data),
      registry,
      'default',
      key,
      false,
    )
  const words = { kind: 'sketch_notify', request_id: request_id(9), include_sketch: false }
  const sent = await visit('event/v2', { ...words, text: 'Anyone there?' })
  expect(sent.status).toBe(403)
  expect(await sent.json()).toMatchObject({ code: 'not_linked' })
  expect(await (await visit('chat')).json()).toMatchObject({ code: 'not_linked' })
  const lookup = registry.board('default')

  if (lookup.kind !== 'board') throw Error('the default board did not open')

  expect(lookup.board.events.latest()).toBeUndefined()
  registry.close()
})

test('a protocol 3 journal opens unchanged, and answers after it are counted from one', () => {
  const disk = new SimulatedDisk()
  const hash = 'f'.repeat(16)
  const old = (n: number, state: string, message?: string) => ({
    id: n.toString(16).padStart(36, '0'),
    kind: 'sketch_notify',
    sketch_hash: hash,
    created_at_ms: n,
    state,
    request_id: request_id(n),
    text: 'Keep the left column.',
    ...(message === undefined ? {} : { message }),
  })

  // An earlier board kept any short line, even one a new answer could not be.
  const saved = [
    old(1, 'updated', ''),
    old(2, 'failed', retired_message),
    old(3, 'working', 'On it'),
  ]
  const payload = new TextEncoder().encode(
    JSON.stringify({ events: saved, retired_through_ms: -1 }),
  )
  disk.write_atomic('events.state', envelope_encode({ kind: 'events', label: '-', payload }))
  const events = BoardEvents.open(disk)
  expect(events.chat()).toMatchObject({ answers_count: 0, changes_count: 0 })
  expect(events.chat().events).toEqual(saved as never)
  expect(events.ack(saved[2]!.id, 'updated', 'Done.', { revision: 2, now_ms: 9 })).toMatchObject({
    answer_seq: 1,
    revision_answered: 2,
    answered_at_ms: 9,
  })

  const reopened = BoardEvents.open(disk)
  expect(reopened.chat()).toMatchObject({ answers_count: 1, changes_count: 1 })
  expect(reopened.chat().events.slice(0, 2)).toEqual(saved.slice(0, 2) as never)
})

// A reader that has seen everything may ask to be held: it is answered the moment the chat
// changes, at once if it was behind, and let go without a trace when it stops waiting.
test('a held chat question is answered when the chat changes, and then forgotten', async () => {
  const { session, pad, registry } = await linked()
  const read = async (query: string) => (await (await pad(`chat?${query}`)).json()) as any
  const said = async (n: number, text: string) => {
    const words = { kind: 'sketch_notify', request_id: request_id(n), include_sketch: false, text }
    expect((await pad('event/v2', words)).status).toBe(200)
  }
  const first = await read('wait=1')
  expect(first.items).toEqual([])

  // Behind, or with a malformed mark: answered at once.
  await said(1, 'One')
  const behind = await read(`since=${first.changes_count}&wait=1`)
  expect(behind.items.map((item: { text: string }) => item.text)).toEqual(['One'])
  expect((await pad('chat?since=x&wait=1')).status).toBe(400)

  // Up to date: held until the next change, then given it.
  let settled = false
  const held = read(`since=${behind.changes_count}&wait=1`).then((chat) => {
    settled = true
    return chat
  })
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(settled).toBe(false)
  await said(2, 'Two')
  const news = await held
  expect(news.items.map((item: { text: string }) => item.text)).toEqual(['One', 'Two'])

  // Readers that go are forgotten: more of them than a board holds at once can come and go,
  // and the board still holds the next one.
  for (let reader = 0; reader < 40; reader++) {
    const gone = new AbortController()
    const address = `chat?since=${news.changes_count}&wait=1&session=${session}`
    const asked = new Request(`http://mac.local/api/whiteboard/${address}`, { signal: gone.signal })
    const reply = whiteboard_route(asked, registry, session, key, false)
    gone.abort()
    expect(((await (await reply).json()) as any).items).toBeNull()
  }

  settled = false
  const last = read(`since=${news.changes_count}&wait=1`).then(() => (settled = true))
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(settled).toBe(false)
  await said(3, 'Three')
  await last
  expect(settled).toBe(true)
})

// Who is connected is part of what a reader is shown, though the conversation has not changed:
// a held reader is let go the moment an agent comes, and again when it goes, however it goes.
test('a held reader is told by name when an agent connects and when it goes', async () => {
  const { session, pad, registry } = await linked()
  const read = async (query: string) => (await (await pad(`chat?${query}`)).json()) as any
  const first = await read('wait=1')
  expect(first.listening).toEqual([])

  // Held, and answered well before the wait runs out: only the coming or going let it go.
  const told = async (change: () => void) => {
    let settled = false
    const held = read(`since=${first.changes_count}&wait=1`).then((chat) => {
      settled = true
      return chat
    })
    await new Promise((resolve) => setTimeout(resolve, 30))
    expect(settled).toBe(false)
    const began_ms = performance.now()
    change()
    const chat = await held
    expect(performance.now() - began_ms).toBeLessThan(chat_wait_ms / 4)
    expect(chat).toMatchObject({ changes_count: first.changes_count, items: null })
    return chat
  }
  let leave = () => {}
  expect((await told(() => (leave = registry.subscribe(session, () => {})!))).listening).toEqual([
    'Agent',
  ])

  // A second agent is named too, and the first going leaves only the second.
  const joined = registry.change_members(key, session, 'Second')

  if (typeof joined === 'string' || !joined.member) throw Error('the second agent did not join')

  const second = joined.member.id
  await told(() => registry.subscribe(session, () => {}, second))
  expect((await read('wait=1')).listening).toEqual(['Agent', 'Second'])
  expect((await told(leave)).listening).toEqual(['Second'])

  // One whose place on the board is taken away is gone with it.
  const revision = registry.membership_revision(key, session)
  const revoke = () => void registry.change_members(key, session, null, second, revision)
  expect((await told(revoke)).listening).toEqual([])
  registry.close()
})

// An agent can come or go after a reader's answer and before its next question. A reader sends
// the key of whom it shows connected, and is answered at once when others are; when the same
// are, it is held as before. A malformed key is refused.
test('a held question from a reader behind on who is connected is answered at once', async () => {
  const { session, pad, registry } = await linked()
  const read = async (query: string) => (await (await pad(`chat?${query}`)).json()) as any
  const { changes_count } = await read('wait=1')
  const held = (names: string[]) => `since=${changes_count}&wait=1&here=${listening_key(names)}`
  const leave = registry.subscribe(session, () => {})!

  // Behind: shown nobody, while Agent listens.
  const began_ms = performance.now()
  expect((await read(held([]))).listening).toEqual(['Agent'])
  expect(performance.now() - began_ms).toBeLessThan(chat_wait_ms / 4)

  // Up to date: held until Agent goes.
  let settled = false
  const waiting = read(held(['Agent'])).then((chat) => {
    settled = true
    return chat
  })
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(settled).toBe(false)
  leave()
  expect((await waiting).listening).toEqual([])
  expect((await pad(`chat?since=${changes_count}&wait=1&here=zz`)).status).toBe(400)
  registry.close()
})

test('more readers than a board holds are answered at once, as a plain poll is', async () => {
  const { pad } = await linked()
  const read = async (query: string) => (await (await pad(`chat?${query}`)).json()) as any
  const said = async (n: number, text: string) => {
    const words = { kind: 'sketch_notify', request_id: request_id(n), include_sketch: false, text }
    expect((await pad('event/v2', words)).status).toBe(200)
  }
  const { changes_count } = await read('wait=1')
  const held = Array.from({ length: chat_waiters_max }, () => read(`since=${changes_count}&wait=1`))
  const extra = await read(`since=${changes_count}&wait=1`)
  expect(extra).toMatchObject({ changes_count, items: null })
  await said(1, 'One')
  const told = await Promise.all(held)
  expect(told.every((chat) => chat.items.length === 1)).toBe(true)
})

test('a stopped request ends at once with its steps, and its agent is told', async () => {
  const { env, pad, host, poll, board, registry, session } = await linked()
  const words = { kind: 'sketch_notify', request_id: request_id(7), include_sketch: false }
  const { id } = await (await pad('event/v2', { ...words, text: 'Run the tests' })).json()
  const ack = (state: string, message?: string) => host('ack', { event: id, state, message })
  const stop = (body: object) => pad('event/stop', body)
  expect((await poll()).events).toMatchObject([{ id }])
  expect((await ack('received')).status).toBe(200)
  expect((await ack('working', 'Running bun test')).status).toBe(200)
  const before = await (await pad('chat')).json()

  // Refused without change: no id, an id that is no id, more than an id, an unknown request.
  const journal = env.disk_board(session).read('events.state')

  for (const body of [{}, { id: 'x' }, { id, also: 1 }]) expect((await stop(body)).status).toBe(400)

  expect((await stop({ id: request_id(9).replace('7aaa', '0000') })).status).toBe(404)
  expect(env.disk_board(session).read('events.state')).toEqual(journal)

  // Stopped, it has ended with its step kept, and it is no answer: the count stays.
  expect(await (await stop({ id })).json()).toEqual({ status: 'success', code: 'stopped', id })
  const [item] = (await (await pad('chat')).json()).items
  expect(item).toMatchObject({ id, state: 'failed', stopped: true, reply: 'Stopped.' })
  expect(item.steps.map((step: { text: string }) => step.text)).toEqual(['Running bun test'])
  expect((await (await pad('chat')).json()).answers_count).toBe(before.answers_count)

  // The agent's next word about it is refused, so it knows; stopping again is refused too.
  expect((await ack('working', 'Still running')).status).toBe(409)
  expect((await ack('updated', 'All green')).status).toBe(409)
  expect((await stop({ id })).status).toBe(409)
  expect(board.events.latest()).toMatchObject({ state: 'failed', stopped: true })

  // It is kept as it is when the journal is read again.
  registry.close()
  const reopened = BoardEvents.open(env.disk_board(session))
  expect(reopened.latest()).toMatchObject({ id, stopped: true, message: 'Stopped.' })
})

test('a request not yet taken can be stopped, and an answered one cannot', async () => {
  const { pad, host, poll, registry } = await linked()
  const send = async (n: number) =>
    (
      await (
        await pad('event/v2', {
          kind: 'sketch_notify',
          request_id: request_id(n),
          include_sketch: false,
          text: `Request ${n}`,
        })
      ).json()
    ).id as string
  const waiting = await send(1)
  const answered = await send(2)
  await poll()

  for (const state of ['received', 'working']) await host('ack', { event: answered, state })

  await host('ack', { event: answered, state: 'updated', message: 'Done.' })
  expect((await pad('event/stop', { id: waiting })).status).toBe(200)
  expect((await pad('event/stop', { id: answered })).status).toBe(409)
  const items = (await (await pad('chat')).json()).items
  expect(items.find((item: { id: string }) => item.id === waiting)).not.toHaveProperty('steps')
  expect(items.find((item: { id: string }) => item.id === answered)).toMatchObject({
    state: 'updated',
    reply: 'Done.',
  })
  registry.close()
})

test('an agent asks before it acts; the choice is kept once, until the answer', async () => {
  const { pad, host, poll, registry, session } = await linked()
  const words = { kind: 'sketch_notify', request_id: request_id(8), include_sketch: false }
  const { id } = await (await pad('event/v2', { ...words, text: 'Clean the build' })).json()
  const question_key = '0190a0b0-0000-4000-8000-000000000001'
  const question = {
    key: question_key,
    text: 'wants to run',
    detail: 'rm -rf build',
    shell: true,
    folder: 'tldraw-sync',
    choices: ['Deny', 'Allow'],
  }
  const ask = (body: object) => host('question', { event: id, ...body })
  const address = `event/choose?session=${session}`
  const choose = (choice: number, asked = question_key, mac = true) =>
    whiteboard_route(
      request(address, null, { id, key: asked, choice }),
      registry,
      session,
      key,
      mac,
    )

  // Only on a request in hand, and only a question the page can show.
  expect((await ask(question)).status).toBe(404)
  await poll()
  await host('ack', { event: id, state: 'received' })
  expect((await ask({ ...question, choices: ['Allow'] })).status).toBe(400)
  expect((await ask({ ...question, chosen: 1 })).status).toBe(400)
  expect((await ask(question)).status).toBe(200)
  const [shown] = (await (await pad('chat')).json()).items
  expect(shown.question).toEqual(question)

  // Only the person's own devices allow it: a page elsewhere may not.
  const elsewhere = await choose(1, question_key, false)
  expect(elsewhere.status).toBe(403)
  expect((await elsewhere.json()).code).toBe('unpaired')

  // Chosen once: the same choice again is the same, another is refused, as is a wrong key.
  expect((await choose(1, '0190a0b0-0000-4000-8000-000000000009')).status).toBe(404)
  expect((await choose(2)).status).toBe(409)
  expect((await choose(1)).status).toBe(200)
  expect((await choose(1)).status).toBe(200)
  expect((await choose(0)).status).toBe(409)
  const [chosen] = (await (await pad('chat')).json()).items
  expect(chosen.question.chosen).toBe(1)

  // The answer ends the request, and its question goes with the work.
  await host('ack', { event: id, state: 'updated', message: 'Cleaned.' })
  const [answered] = (await (await pad('chat')).json()).items
  expect(answered).not.toHaveProperty('question')
  expect((await choose(1)).status).toBe(404)
  registry.close()
})

// An agent shut down leaves its answers to check: the Issues board's last answer stayed on Home's
// To check however often it was ticked, as every tick on a board with no agent was refused.
test('an answer is ticked after the board’s last agent has gone', async () => {
  const { pad, host, poll, board, registry, session, env } = await linked()
  const words = { kind: 'sketch_notify', request_id: request_id(4), include_sketch: false }
  const { id } = await (await pad('event/v2', { ...words, text: 'Shut it down' })).json()
  expect((await poll()).events).toMatchObject([{ id }])
  expect((await host('ack', { event: id, state: 'received' })).status).toBe(200)
  expect((await host('ack', { event: id, state: 'updated', message: 'Done.' })).status).toBe(200)

  const revision = registry.membership_revision(key, session)
  registry.change_members(key, session, null, 'initial', revision)
  expect(registry.members(session)).toEqual([])

  // Sending still needs an agent; ticking what was answered does not.
  expect((await pad('event/v2', { ...words, request_id: request_id(5), text: 'More' })).status)
    .toBe(403)
  expect((await pad('event/check', { id, checked: true })).status).toBe(200)
  expect(board.events.latest()).toMatchObject({ checked_at_ms: env.time.now_ms() })
  expect((await pad('event/check', { id, checked: false })).status).toBe(200)
  expect(board.events.latest()).not.toHaveProperty('checked_at_ms')
  registry.close()
})

test('an answer’s title is kept apart from its words; its tick is shared, undone', async () => {
  const { env, pad, host, poll, board, registry, session } = await linked()
  const words = { kind: 'sketch_notify', request_id: request_id(3), include_sketch: false }
  const { id } = await (await pad('event/v2', { ...words, text: 'Make the header green' })).json()
  const ack = (state: string, message?: string) => host('ack', { event: id, state, message })
  const check = (body: object) => pad('event/check', body)
  expect((await poll()).events).toMatchObject([{ id }])
  expect((await ack('received')).status).toBe(200)

  // Not yet answered, it cannot be ticked.
  expect((await check({ id, checked: true })).status).toBe(409)

  const answer = 'Title: Green header\n\nThe header is green now.'
  expect((await ack('updated', answer)).status).toBe(200)
  expect(board.events.latest()).toMatchObject({
    title: 'Green header',
    message: 'The header is green now.',
  })
  const [item] = (await (await pad('chat')).json()).items
  expect(item.reply).toBe('The header is green now.')

  // The host's retry of the same answer is the same answer.
  expect((await ack('updated', answer)).status).toBe(200)

  // Refused without change: no tick, a tick that is no tick, more fields, an unknown request.
  const journal = env.disk_board(session).read('events.state')

  for (const body of [{ id }, { id, checked: 'yes' }, { id, checked: true, also: 1 }]) {
    expect((await check(body)).status).toBe(400)
  }

  const unknown = request_id(9).replace('7aaa', '0000')
  expect((await check({ id: unknown, checked: true })).status).toBe(404)
  expect(env.disk_board(session).read('events.state')).toEqual(journal)

  expect(await (await check({ id, checked: true })).json()).toEqual({
    status: 'success',
    code: 'checked',
    id,
  })
  expect(board.events.latest()).toMatchObject({ checked_at_ms: env.time.now_ms() })
  expect((await check({ id, checked: true })).status).toBe(200)
  expect((await check({ id, checked: false })).status).toBe(200)
  expect(board.events.latest()).not.toHaveProperty('checked_at_ms')
  expect((await check({ id, checked: true })).status).toBe(200)

  // Kept as it is when the journal is read again.
  registry.close()
  const reopened = BoardEvents.open(env.disk_board(session))
  const kept = { id, title: 'Green header', checked_at_ms: env.time.now_ms() }
  expect(reopened.latest()).toMatchObject(kept)
})

// An agent that tells the person things while it works: each is kept with when, and an answer
// that repeats them, as a bridge that keeps all its agent wrote gives it, keeps only what is new.
test('what an agent says while it works is kept apart from its answer, with when', () => {
  const disk = new SimulatedDisk()
  const working = (n: number) => ({
    id: n.toString(16).padStart(36, '0'),
    kind: 'sketch_notify',
    sketch_hash: 'f'.repeat(16),
    created_at_ms: n,
    state: 'working',
    request_id: request_id(n),
    text: 'Fix the names.',
  })
  const saved = [working(1), working(2), working(3)]
  const payload = new TextEncoder().encode(
    JSON.stringify({ events: saved, retired_through_ms: -1 }),
  )
  disk.write_atomic('events.state', envelope_encode({ kind: 'events', label: '-', payload }))
  const events = BoardEvents.open(disk)
  const at = (now_ms: number) => ({ revision: 1, now_ms })
  const said = (id: string, words: string, now_ms: number) =>
    events.ack(id, 'working', undefined, at(now_ms), undefined, undefined, undefined, words)

  // Told with its title, as the first of an answer is: the title waits for the answer.
  said(saved[0]!.id, 'Title: Names fixed\n\nTests pass. Merging once green.', 10)
  said(saved[0]!.id, 'Merged.', 20)
  const joined = 'Title: Names fixed\n\nTests pass. Merging once green.\n\nMerged.\n\nGate passed.'
  expect(events.ack(saved[0]!.id, 'updated', joined, at(30))).toMatchObject({
    title: 'Names fixed',
    message: 'Gate passed.',
    said: [
      { at_ms: 10, text: 'Tests pass. Merging once green.' },
      { at_ms: 20, text: 'Merged.' },
    ],
  })

  // An answer that does not repeat what was said is the answer whole.
  said(saved[1]!.id, 'Looking.', 11)
  expect(events.ack(saved[1]!.id, 'updated', 'Found it.', at(31))).toMatchObject({
    message: 'Found it.',
    said: [{ at_ms: 11, text: 'Looking.' }],
  })

  // An answer that is only what was said: the last said is the answer.
  said(saved[2]!.id, 'Done.', 12)
  const only = events.ack(saved[2]!.id, 'updated', 'Done.', at(32))
  expect(only).toMatchObject({ message: 'Done.' })
  expect((only as { said?: unknown }).said).toBeUndefined()

  // Said with an answer, or before the request is at work, it is refused.
  expect(said(saved[0]!.id, 'Late.', 40)).toBe('transition')
  const reopened = BoardEvents.open(disk)
  expect(chat_item(reopened.chat().events[0]!).said).toHaveLength(2)
})
