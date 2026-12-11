import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { bindings_prune } from '../cli/whiteboard_file'
import { board_default_id } from '../shared/board_session'
import { board_sessions_count_max } from '../shared/constants'
import { Prng } from '../simulation/prng'
import { SimulatedCrash, SimulatedDisk } from '../simulation/simulated_disk'
import { registry_environment_simulated } from '../simulation/simulated_registry'
import { sketch_disk, sketch_square } from '../simulation/test_sketch'
import { VirtualTime } from '../simulation/virtual_time'
import { Board } from './board'
import { BoardEvents } from './board_events'
import { BoardRegistry, board_idle_close_ms } from './board_registry'
import { envelope_decode, envelope_encode, StorageError } from './storage'

function fixture() {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  env.disk.write_atomic('whiteboard.key', Buffer.from('a'.repeat(64)))
  return { env, registry }
}

function create(registry: BoardRegistry, name: string | null = null) {
  const result = registry.create(name)

  if (result.kind !== 'created') throw Error(result.kind)

  return result.session.id
}

function room(registry: BoardRegistry, id: string) {
  const result = registry.board(id)

  if (result.kind !== 'board') throw Error(result.kind)

  return result.board
}

const socket = { readyState: 1, send: () => {}, close: () => {} }

// The clock moves on by `ms`, and every timer due by then runs.
function later(time: VirtualTime, ms: number) {
  const until_ms = time.now_ms() + ms

  while (time.run_next(until_ms)) {}
}

// A request of the person's, queued on a board as the chat route queues it, under a request id
// that carries the time it was sent.
let requests_made = 0

function requested(registry: BoardRegistry, id: string, text: string) {
  const now_ms = registry.now_ms()
  const stamp = now_ms.toString(16).padStart(12, '0')
  requests_made += 1
  const count = requests_made.toString(16).padStart(12, '0')
  const request_id = `${stamp.slice(0, 8)}-${stamp.slice(8)}-7aaa-8000-${count}`
  const request = { request_id, text, include_sketch: false }
  const hash = '1'.repeat(16)
  const journal = room(registry, id).events
  const event = journal.queue('sketch_notify', hash, now_ms, crypto.randomUUID(), request)

  if (typeof event === 'string') throw Error(event)

  return event
}

// Home read every board, and each then stayed open until a restart, holding its room, chat and
// picture in memory. A board nobody uses now closes after ten minutes; one in use stays open.
test('a quiet board closes after ten minutes, one with a page or an agent listening not', () => {
  const { env, registry } = fixture()
  const time = env.time as VirtualTime
  const [quiet, paged] = [create(registry, 'Quiet'), create(registry, 'Paged')]
  const linked = registry.create('Listened', 'owner-listened')

  if (linked.kind !== 'created') throw Error(linked.kind)

  const listened = linked.session.id
  const asked = requested(registry, quiet, 'Draw a house')
  room(registry, paged).session_open('pen', 'draw', socket)
  room(registry, listened)
  const left = registry.subscribe(listened, () => {})
  const open = () => [quiet, paged, listened].map((id) => registry.board_open(id) !== null)

  later(time, board_idle_close_ms - 1)
  expect(registry.boards_close_idle()).toEqual([])
  expect(open()).toEqual([true, true, true])
  later(time, 1)
  expect(registry.boards_close_idle()).toEqual([])
  expect(open()).toEqual([false, true, true])
  expect(registry.board_open(board_default_id)).not.toBeNull()
  expect(registry.summary(quiet)?.asks.map((ask) => [ask.title, ask.state])).toEqual([
    ['Draw a house', 'working'],
  ])

  // The page goes and the agent stops listening: ten minutes on, both have closed too.
  registry.board_open(paged)!.session_close('pen', socket)
  left?.()
  later(time, board_idle_close_ms - 1)
  expect(registry.boards_close_idle()).toEqual([])
  expect(open()).toEqual([false, true, true])
  later(time, 1)
  expect(registry.boards_close_idle()).toEqual([])
  expect(open()).toEqual([false, false, false])
  expect(registry.open_count()).toBe(1)

  // A message for a closed board is not lost: its route opens the board and queues it there,
  // and the agent that comes to listen is told and finds it, beside what waited from before.
  const heard: boolean[] = []
  registry.subscribe(listened, (detached) => heard.push(detached))
  const sent = requested(registry, listened, 'Label the door')
  registry.requests_ready(listened)
  expect(heard).toEqual([false])
  expect(room(registry, listened).events.eligible('initial').map((e) => e.id)).toEqual([sent.id])
  expect(room(registry, quiet).events.outstanding().map((e) => e.id)).toEqual([asked.id])
  expect(registry.summary(quiet)?.asks).toHaveLength(1)
  registry.destroy()
})

// The bindings of attached hosts were kept for ever, and at 256 the next attach was refused.
test('a host that leaves its board, or is let go of it, leaves no binding behind', () => {
  const key = 'a'.repeat(64)
  const { registry } = fixture()
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bindings-prune-')))
  const linked = registry.link('first')

  if (linked.kind !== 'created') throw Error(linked.kind)

  const [next, last] = [create(registry, 'Next'), create(registry, 'Last')]
  const kept = (revision: string) => fs.writeFileSync(path.join(folder, `${revision}.json`), '{}')
  const attached = (target: string) => {
    const plan = registry.inspect_deliveries(key, target, 'first')!.public
    expect(registry.attach(key, target, 'first', { ...plan, interrupt: null }, kept)).toBe(
      'attached',
    )
    return `${plan.revision}.json`
  }
  const left = () => {
    bindings_prune(folder, registry.bindings_live())
    return fs.readdirSync(folder).sort()
  }

  try {
    fs.writeFileSync(path.join(folder, '.unfinished.partial'), '')
    const first = attached(next)
    expect(left()).toEqual(['.unfinished.partial', first])
    const second = attached(last)
    expect(left()).toEqual(['.unfinished.partial', second])

    // Let go of its board by the person: its binding goes with it.
    const proof = registry.membership_revision(key, last)
    expect(registry.change_members(key, last, null, 'initial', proof)).toEqual({ member: null })
    expect(registry.owner(last)).toBeNull()
    expect(left()).toEqual(['.unfinished.partial'])
  } finally {
    registry.destroy()
    fs.rmSync(folder, { recursive: true })
  }
})

test('pre-session ink cannot be initialized as an empty board', () => {
  const disk = sketch_disk([sketch_square('shape:before', 0)])
  const env = registry_environment_simulated(new VirtualTime(), disk)
  const before = disk.read('board.snapshot')
  expect(() => BoardRegistry.open(env)).toThrow(StorageError)
  expect(disk.read('board.snapshot')).toEqual(before)
  expect(disk.read('sessions.registry')).toBeNull()
  expect(disk.read('native.journal')).toBeNull()
})

// The person's Mac had tabs left open on nine boards, and at a limit of eight open boards the
// iPad waited seconds for any other board, an empty one too.
test('a Mac with a tab on each of nine boards leaves room to open another', () => {
  const { registry } = fixture()
  const watched = Array.from({ length: 9 }, () => create(registry))
  const fresh = create(registry)

  for (const id of watched) expect(room(registry, id).session_open(id, 'stage', socket)).toBe(true)

  expect(registry.board(fresh).kind).toBe('board')
  expect(room(registry, fresh).session_open(fresh, 'draw', socket)).toBe(true)

  for (const id of watched) expect(registry.board_open(id)?.idle()).toBe(false)
})

// Every listed board has a place: with a pen on each board of a full list, none is set aside
// and none is refused. A smaller limit on open boards once answered here with "busy".
test('a full list refuses another board, and opens every board it lists at once', () => {
  const { registry } = fixture()
  const ids = Array.from({ length: board_sessions_count_max - 1 }, () => create(registry))
  expect(registry.create(null)).toEqual({ kind: 'full' })
  expect(() => registry.create('two\nlines')).toThrow('clean name')

  for (const id of ids) {
    expect(room(registry, id).native.revision).toBe(0)
    expect(room(registry, id).session_open(id, 'draw', socket)).toBe(true)
  }

  expect(registry.open_count()).toBeGreaterThanOrEqual(ids.length)
  expect(registry.open_count()).toBeLessThanOrEqual(board_sessions_count_max)

  for (const id of ids) {
    expect(registry.board(id).kind).toBe('board')
    expect(registry.board_open(id)?.idle()).toBe(false)
  }

  registry.destroy()
})

test('deletion crash cuts preserve other rooms, close sockets and never reissue an id', () => {
  for (const cut of ['before', 'renamed', 'cleanup', 'completion'] as const) {
    const { env, registry } = fixture()
    env.id_create = () => '1234567890abcdef'
    const peer = create(registry, 'Peer')
    const square = sketch_disk([sketch_square('shape:peer', 0)]).read('board.snapshot')!
    env.disk_board(peer).write_atomic('board.snapshot', square)
    const link = registry.link('owner')

    if (link.kind !== 'created') throw Error(link.kind)

    const id = link.session.id
    let closed = false
    room(registry, id).session_open('pen', 'draw', {
      ...socket,
      close: () => {
        closed = true
      },
    })
    const remove = env.disk_remove
    env.disk_remove = (target) => {
      expect(target).toBe(id)

      if (cut === 'cleanup') throw new StorageError('interrupted cleanup')

      remove(target)

      if (cut === 'completion') env.disk.write_fault_armed = true
    }
    env.disk.write_fault_armed = cut === 'before'

    if (cut === 'renamed')
      env.disk.on_write = () => {
        throw new SimulatedCrash()
      }

    if (cut === 'renamed') {
      expect(() => registry.remove(id)).toThrow('failed registry commit left the old file intact')
    } else {
      expect(() => registry.remove(id)).toThrow()
      expect(closed).toBe(cut !== 'before')
    }

    registry.destroy()
    env.disk_remove = remove
    env.disk.on_write = () => {}
    const reopened = BoardRegistry.open(env)

    if (cut === 'before') {
      expect(reopened.owner(id)).toBe('owner')
      expect(reopened.remove(id)).toBe('removed')
    }

    expect(reopened.find(id)).toBeNull()
    expect(reopened.owner(id)).toBeNull()
    expect(env.disk_exists(id)).toBe(false)
    const shapes = room(reopened, peer).shapes()
    expect(shapes.map((shape) => shape.id)).toEqual(['shape:peer'])
    const next = reopened.link('owner')

    if (next.kind !== 'created') throw Error(next.kind)

    expect(next.session.id).not.toBe(id)
    expect(reopened.rename(id, 'Late')).toEqual({ kind: 'not_found' })
    expect(room(reopened, next.session.id).shapes()).toHaveLength(0)
    reopened.close()
  }
})

function exposed(registry: BoardRegistry, id: string, working: boolean) {
  const journal = room(registry, id).events
  const event = '1'.repeat(36)
  journal.queue('sketch_notify', 'a'.repeat(16), 0, event)
  expect(journal.stream_next(new Set())?.id).toBe(event)
  expect(journal.ack(event, 'received')).toMatchObject({ state: 'received' })

  if (working) expect(journal.ack(event, 'working')).toMatchObject({ state: 'working' })
}

const confirmed = (registry: BoardRegistry, key: string, target: string) => {
  const plan = registry.inspect_deliveries(key, target, 'first')!.public
  expect(plan.deliveries.map(({ received, working }) => [received, working])).toEqual([
    [0, 1],
    [1, 0],
  ])
  return { ...plan, interrupt: plan.recovery }
}

test('an attach crash commits both interruptions, assignments and the writer term or none', () => {
  const key = 'a'.repeat(64)

  for (const cut of ['before', 'renamed'] as const) {
    const { env, registry } = fixture()
    const first = registry.link('first')
    const second = registry.link('second')

    if (first.kind !== 'created' || second.kind !== 'created') throw Error('fixture full')

    const source = first.session.id
    const target = second.session.id
    exposed(registry, source, false)
    exposed(registry, target, true)
    const plan = confirmed(registry, key, target)
    const old = registry.credential(key, target, 'second')
    expect(plan).toMatchObject({ leave: source, displace: 'second' })
    env.disk.write_fault_armed = cut === 'before'

    if (cut === 'renamed')
      env.disk.on_write = () => {
        throw new SimulatedCrash()
      }

    expect(() => registry.attach(key, target, 'first', plan)).toThrow()
    env.disk.on_write = () => {}
    registry.destroy()
    const restored = BoardRegistry.open(env)
    expect(restored.list().map((s) => s.id)).toEqual(['default', source, target])

    if (cut === 'before') {
      expect(restored.owner(source)).toBe('first')
      expect(restored.owner(target)).toBe('second')
      expect(restored.credential(key, target, 'second') === old).toBe(true)
      expect(restored.attach(key, target, 'first', plan)).toBe('assignment_changed')
      const retry = confirmed(restored, key, target)
      expect(restored.attach(key, target, 'first', retry)).toBe('attached')
    }

    expect(restored.owner(source)).toBeNull()
    expect(restored.owner(target)).toBe('first')
    expect(restored.attach(key, target, 'first', plan)).toBe('assignment_changed')
    expect(restored.credential(key, target, 'first') === old).toBe(false)

    for (const id of [source, target]) {
      const events = room(restored, id).events
      expect(events.outstanding()).toEqual([])
      expect(events.chat().answers_count).toBe(0)
      expect(events.latest()).toMatchObject({ interrupted: true, state: 'failed' })
    }

    // Assignment metadata alone cannot reissue a binding after a lost response.
    const current = restored.inspect_deliveries(key, target, 'first')!.public
    const durable = env.disk.read('sessions.registry')
    expect(current).toMatchObject({ leave: null, displace: null })
    expect(restored.attach(key, target, 'first', { ...current, interrupt: null }))
      .toBe('already_bound')
    expect(env.disk.read('sessions.registry')).toEqual(durable)
    restored.close()
  }
})

test('a cut survives another handoff and either outcome of the next journal write', () => {
  const key = 'a'.repeat(64)

  for (const renamed of [false, true]) {
    const { env, registry } = fixture()
    const link = registry.link('old')

    if (link.kind !== 'created') throw Error(link.kind)

    const id = link.session.id
    exposed(registry, id, true)
    registry.close()
    const reopened = BoardRegistry.open(env)
    const plan = reopened.inspect_deliveries(key, id, 'next')!.public
    expect(reopened.board_open(id)).toBeNull()
    const interrupt = plan.recovery
    const other = reopened.inspect_deliveries(key, id, 'other')!.public
    expect(reopened.attach(key, id, 'other', { ...other, interrupt })).toBe('assignment_changed')
    expect(reopened.attach(key, id, 'next', { ...plan, interrupt })).toBe('attached')
    const move = reopened.inspect_deliveries(key, id, 'other')!.public
    expect(reopened.attach(key, id, 'other', { ...move, interrupt: null })).toBe('attached')
    const disk = env.disks.get(id)!
    disk.write_fault_armed = !renamed
    disk.on_write = () => {
      throw new SimulatedCrash()
    }
    const journal = room(reopened, id).events
    const fresh = '2'.repeat(36)
    const send = () => journal.queue('sketch_notify', 'a'.repeat(16), 1, fresh)
    expect(send).toThrow(renamed ? 'ambiguous event commit' : SimulatedCrash)
    disk.on_write = () => {}
    reopened.destroy()
    const restored = BoardRegistry.open(env)
    const events = room(restored, id).events
    expect(restored.owner(id)).toBe('other')
    expect(events.chat().events[0]).toMatchObject({ state: 'failed', interrupted: true })
    expect(events.poll().map((e) => e.id)).toEqual(renamed ? [fresh] : [])
    restored.close()
  }
})

test('equal counts and journal revisions do not authorize different events', () => {
  const { env, registry } = fixture()
  const key = 'a'.repeat(64)
  const link = registry.link('old')

  if (link.kind !== 'created') throw Error(link.kind)

  const id = link.session.id
  exposed(registry, id, true)
  registry.close()
  const reopened = BoardRegistry.open(env)
  const plan = reopened.inspect_deliveries(key, id, 'new')!.public
  const disk = env.disks.get(id)!
  const original = disk.read('events.state')!
  const other_disk = new SimulatedDisk()
  const other = BoardEvents.open(other_disk)
  const event = '2'.repeat(36)
  other.queue('sketch_notify', 'a'.repeat(16), 0, event)
  expect(other.stream_next(new Set())?.id).toBe(event)
  other.ack(event, 'received')
  other.ack(event, 'working')
  disk.write_atomic('events.state', other_disk.read('events.state')!)
  const fresh = reopened.inspect_deliveries(key, id, 'new')!.public
  expect(fresh.deliveries).toEqual(plan.deliveries)
  expect(fresh.revision).not.toBe(plan.revision)
  expect(reopened.attach(key, id, 'new', { ...plan, interrupt: plan.recovery })).toBe(
    'assignment_changed',
  )
  expect(reopened.attach(key, id, 'new', { ...fresh, interrupt: fresh.recovery })).toBe('attached')
  reopened.close()
  disk.write_atomic('events.state', original)
  const restored = BoardRegistry.open(env)
  expect(restored.board(id).kind).toBe('damaged')
  restored.close()
})

test('a v2 registry cannot authorize cleanup of the original board', () => {
  const { env, registry } = fixture()
  const sessions = registry.list()
  registry.close()
  const save = (list: typeof sessions, pending: string | null) => {
    const state = {
      format: 'tldraw-sync.sessions.v2',
      allocation: { serial: 0, legacy: [] },
      sessions: list,
      pending,
    }
    env.disk.write_atomic(
      'sessions.registry',
      envelope_encode({
        kind: 'registry',
        label: '-',
        payload: Buffer.from(JSON.stringify(state)),
      }),
    )
  }
  const before = env.disk.read('board.snapshot')
  save([], 'default')
  expect(() => BoardRegistry.open(env)).toThrow(StorageError)
  expect(env.disk.read('board.snapshot')).toEqual(before)
  save(sessions, null)
  const migrated = BoardRegistry.open(env)
  env.disk.write_fault_armed = true
  expect(() => migrated.remove('default')).toThrow(SimulatedCrash)
  migrated.destroy()
  const restored = BoardRegistry.open(env)
  expect(restored.find('default')).not.toBeNull()
  expect(restored.remove('default')).toBe('removed')
  restored.close()
  const empty = BoardRegistry.open(env)
  expect(empty.list()).toEqual([])
  empty.close()
})

test('old registry ids and orphan directories stay reserved after restart', () => {
  const { env, registry } = fixture()
  const id = 'abcdabcdab000001'
  Board.initialize_native(env.disk_board(id), id, id)
  const legacy = { id, name: 'Legacy', named_by: 'person', created_at_ms: 0 }
  const state = {
    format: 'tldraw-sync.sessions.v1',
    sessions: [...registry.list(), legacy],
    owners: { [id]: 'old-owner' },
  }
  registry.close()
  env.disk.write_atomic(
    'sessions.registry',
    envelope_encode({ kind: 'registry', label: '-', payload: Buffer.from(JSON.stringify(state)) }),
  )
  env.id_create = () => id
  const migrated = BoardRegistry.open(env)
  expect(migrated.owner(id)).toBe('old-owner')
  expect(migrated.remove(id)).toBe('removed')
  migrated.close()
  env.disk_board('abcdabcdab000002')
  const reopened = BoardRegistry.open(env)
  expect(reopened.link('old-owner')).toMatchObject({ session: { id: 'abcdabcdab000003' } })
  expect(reopened.board(id)).toEqual({ kind: 'not_found' })
  expect(env.disk_exists('abcdabcdab000002')).toBe(true)
  reopened.close()
})

test('damaged registry or missing listed directory is never reconstructed', () => {
  const { env, registry } = fixture()
  const id = create(registry)
  registry.close()
  const saved = env.disk.read('sessions.registry')!
  env.disks.delete(id)
  expect(() => BoardRegistry.open(env)).toThrow(StorageError)
  expect(env.disk_exists(id)).toBe(false)
  expect(env.disk.read('sessions.registry')).toEqual(saved)
  env.disk.write_atomic('sessions.registry', saved.subarray(0, saved.length - 1))
  expect(() => BoardRegistry.open(env)).toThrow(StorageError)
})

test('a registry whose bytes are not UTF-8 is damaged, not read with a changed name', () => {
  const { env, registry } = fixture()
  create(registry, 'Mine')
  registry.close()
  const decoded = envelope_decode(env.disk.read('sessions.registry')!, 'registry')

  if (!decoded.ok) throw Error(decoded.reason)

  const payload = Buffer.from(decoded.envelope.payload)
  const at = payload.indexOf('Mine')
  expect(at).toBeGreaterThan(0)
  payload[at] = 0xff
  env.disk.write_atomic('sessions.registry', envelope_encode({ ...decoded.envelope, payload }))
  expect(() => BoardRegistry.open(env)).toThrow(StorageError)
})

test('seeded: registry faults preserve names, board identities and isolated ink', () => {
  const first = Number(process.env.SEED ?? 0)

  for (let seed = first; seed < first + (process.env.SEED ? 1 : 24); seed++) {
    const rng = new Prng(seed)
    const fixture_state = fixture()
    const { env } = fixture_state
    let registry = fixture_state.registry
    const ids = Array.from({ length: 12 }, () => create(registry))
    const names = new Map<string, string>()

    for (const id of ids) {
      const ink = sketch_disk([sketch_square(`shape:${id}`, 0)]).read('board.snapshot')!
      env.disk_board(id).write_atomic('board.snapshot', ink)
    }

    for (let step = 0; step < 120; step++) {
      const id = ids[rng.between(0, ids.length - 1)]!
      const name = `Board ${step}`
      const crash = rng.chance(0.2)
      env.disk.write_fault_armed = crash

      if (crash) expect(() => registry.rename(id, name)).toThrow(SimulatedCrash)
      else {
        expect(registry.rename(id, name).kind).toBe('renamed')
        names.set(id, name)
      }

      if (crash || rng.chance(0.1)) {
        registry.destroy()
        registry = BoardRegistry.open(env)
      }

      const label = `seed ${seed}, step ${step}`
      expect(registry.find(id)?.name, label).toBe(names.get(id) ?? null)
      expect(
        room(registry, id)
          .shapes()
          .map((s) => s.id),
        label,
      ).toEqual([`shape:${id}`])
      expect(registry.open_count(), label).toBeLessThanOrEqual(board_sessions_count_max)
    }

    registry.close()
  }
})
