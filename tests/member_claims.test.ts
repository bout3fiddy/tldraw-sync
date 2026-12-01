import { expect, test } from 'bun:test'
import { BoardEvents } from '../src/server/board_events'
import { BoardRegistry } from '../src/server/board_registry'
import { envelope_decode, envelope_encode } from '../src/server/storage'
import { initial_member } from '../src/shared/board_member'
import { Prng } from '../src/simulation/prng'
import { SimulatedCrash, SimulatedDisk } from '../src/simulation/simulated_disk'
import { registry_environment_simulated } from '../src/simulation/simulated_registry'
import { VirtualTime } from '../src/simulation/virtual_time'

const second = { id: 'm-aaaaaaaaaaaaaaaa-1', label: 'Second' }
const members = [initial_member, second] as const
const seed_first = Number(process.env.CLAIM_SEED ?? 7)

for (let seed = seed_first; seed < seed_first + 8; seed++) {
  test(`claim and restart schedule ${seed}`, () => {
    const rng = new Prng(seed)
    const disk = new SimulatedDisk()
    let log = BoardEvents.open(disk)

    for (let n = 1; n <= 16; n++) {
      const id = n.toString(16).padStart(36, '0')
      const first = rng.below(2)
      const winner = members[first]!
      const loser = members[1 - first]!
      log.queue('sketch_notify', 'a'.repeat(16), n, id)
      expect(log.latest()?.claim).toBeUndefined()
      expect(log.ack(id, 'received', undefined, undefined, winner.id)).toBe('missing')
      const cut = rng.below(3)
      disk.write_fault_armed = cut === 1

      if (cut === 2)
        disk.on_write = () => {
          throw new SimulatedCrash()
        }

      const claim = () => log.stream_next(new Set(), winner)

      if (cut) expect(claim).toThrow()
      else expect(claim()?.id).toBe(id)

      disk.on_write = () => {}
      log = BoardEvents.open(disk)
      const live = cut === 1 ? loser : winner
      const idle = cut === 1 ? winner : loser

      if (cut !== 1) expect(log.poll(idle)).toEqual([])

      expect(log.poll(live).map((e) => e.id)).toEqual([id])
      expect(log.poll(idle)).toEqual([])
      expect(log.stream_next(new Set(), idle)).toBeNull()
      expect(log.ack(id, 'received', undefined, undefined, idle.id)).toBe('missing')
      expect(log.ack(id, 'received', undefined, undefined, live.id)).toMatchObject({ id })
      const answer = () => log.ack(id, 'updated', 'answer', undefined, live.id)
      expect(answer()).toMatchObject({ id, answer_seq: n, claim: live })
      log = BoardEvents.open(disk)
      expect(answer()).toMatchObject({ id, answer_seq: n })
      expect(log.chat().answers_count).toBe(n)
    }
  })
}

test('only a dropped first frame can return a claim to the queue', () => {
  const disk = new SimulatedDisk()
  const log = BoardEvents.open(disk)
  const id = 'a'.repeat(36)
  log.queue('sketch_notify', 'a'.repeat(16), 1, id)
  const deliver = (sent: number, rival = second) => (event: { id: string }) => {
    expect(event.id).toBe(id)
    expect(BoardEvents.open(disk).poll(rival)).toEqual([])
    return sent
  }
  expect(log.stream_send(new Set(), initial_member, deliver(0))).toBe(0)
  const recovered = BoardEvents.open(disk)
  expect(recovered.chat().events[0]?.unpolled).toBe(true)
  expect(recovered.stream_send(new Set(), second, deliver(-1, initial_member))).toBe(-1)
  expect(recovered.stream_send(new Set(), second, deliver(0, initial_member))).toBe(0)
  expect(BoardEvents.open(disk).poll(initial_member)).toEqual([])
  expect(recovered.poll(second).map((e) => e.id)).toEqual([id])
})

test('a busy member reconciles its own claim without consuming the next question', () => {
  const log = BoardEvents.open(new SimulatedDisk())
  const seen = new Set<string>()
  log.queue('sketch_notify', 'a'.repeat(16), 1, 'a'.repeat(36))
  log.queue('sketch_notify', 'a'.repeat(16), 1, 'b'.repeat(36))
  const first = log.stream_next(seen, initial_member)!
  seen.add(first.id)
  expect(log.poll(initial_member)).toEqual([first])

  // While another member listens with nothing in hand, the next question is that member's.
  log.staffed([initial_member, second], (id) => id === second.id)
  expect(log.stream_next(seen, initial_member)).toBeNull()
  expect(log.stream_next(new Set(), second)?.id).toBe('b'.repeat(36))

  // With nobody else free, a busy listener takes the next; a busy poll never does.
  log.queue('sketch_notify', 'a'.repeat(16), 1, 'c'.repeat(36))
  expect(log.poll(initial_member)).toEqual([first])
  expect(log.stream_next(seen, initial_member)?.id).toBe('c'.repeat(36))
  expect(log.chat().answers_count).toBe(0)
})

test('migration releases old unread destinations but fences possible single-agent exposure', () => {
  const disk = new SimulatedDisk()
  const log = BoardEvents.open(disk)
  const old = 'a'.repeat(36)
  const unread = 'b'.repeat(36)
  log.queue('sketch_notify', 'a'.repeat(16), 1, old)
  expect(log.stream_next(new Set())?.id).toBe(old)
  log.queue('sketch_notify', 'a'.repeat(16), 2, unread)
  const decoded = envelope_decode(disk.read('events.state')!, 'events')

  if (!decoded.ok) throw Error('fixture needs a readable journal')

  const saved = JSON.parse(Buffer.from(decoded.envelope.payload).toString())
  saved.events[1].claim = initial_member
  const payload = Buffer.from(JSON.stringify(saved))
  disk.write_atomic('events.state', envelope_encode({ ...decoded.envelope, payload }))
  const reopened = BoardEvents.open(disk)
  expect(reopened.latest()?.claim).toBeUndefined()
  expect(reopened.poll(second)).toMatchObject([{ id: unread, claim: second }])
  expect(reopened.poll(initial_member)).toMatchObject([{ id: old }])
  expect(reopened.ack(old, 'received', undefined, undefined, second.id)).toBe('missing')
})

test('replacement requires the current member list and never moves a different board', () => {
  const env = registry_environment_simulated(new VirtualTime())
  const registry = BoardRegistry.open(env)
  const key = 'a'.repeat(64)
  const board = registry.create(null)
  const other = registry.create(null)

  if (board.kind !== 'created' || other.kind !== 'created') throw Error('fixture full')

  const id = board.session.id
  const peer = other.session.id
  const join = (session: string, label: string) => {
    const result = registry.change_members(key, session, label)

    if (typeof result === 'string' || !result.member) throw Error('fixture join failed')

    return result.member.id
  }
  const first = join(id, 'Sam')
  const second = join(peer, 'Sam')
  const revision = registry.membership_revision(key, id)
  const token = registry.credential(key, peer, second)
  const also = join(id, 'Other')
  expect(registry.member_for_owner(peer, first)).toBeNull()
  expect(registry.change_members(key, id, 'Other')).toBe('invalid_label')
  expect(registry.change_members(key, id, 'Sam', first, revision)).toBe('membership_changed')
  const replace = registry.change_members(
    key,
    id,
    'Sam',
    first,
    registry.membership_revision(key, id),
  )

  if (typeof replace === 'string' || !replace.member) throw Error('replace failed')

  expect(registry.member_for_owner(id, first)).toBeNull()
  expect(registry.members(id).map((m) => m.id)).toEqual([also, replace.member.id])
  expect(registry.credential(key, peer, second) === token).toBe(true)
  expect(registry.remove(id)).toBe('removed')
  expect(registry.members(id)).toEqual([])
  expect(registry.members(peer)).toEqual([{ id: second, label: 'Sam' }])
  registry.close()
})

test('registry commit fences a member even if its interruption write fails', () => {
  const env = registry_environment_simulated(new VirtualTime())
  let registry = BoardRegistry.open(env)
  const key = 'a'.repeat(64)
  env.disk.write_atomic('whiteboard.key', Buffer.from(key))
  const link = registry.link('old-client')

  if (link.kind !== 'created') throw Error('link failed')

  const id = link.session.id
  const old = registry.credential(key, id, 'old-client')
  const add = () => registry.change_members(key, id, 'Second')
  const joined = add()

  if (typeof joined === 'string' || !joined.member) throw Error('join failed')

  const member = joined.member
  const token = registry.credential(key, id, member.id)
  const room = registry.board(id)

  if (room.kind !== 'board') throw Error('room failed')

  const log = room.board.events

  for (let n = 1; n < 4; n++) {
    log.queue('sketch_notify', 'a'.repeat(16), n, String(n).repeat(36))
  }

  expect(log.stream_next(new Set(), member)?.id).toBe('1'.repeat(36))
  expect(log.stream_next(new Set(), initial_member)?.id).toBe('2'.repeat(36))
  const revision = registry.membership_revision(key, id)
  const remove = () => registry.change_members(key, id, null, member.id, revision)
  env.disks.get(id)!.write_fault_armed = true
  expect(remove).toThrow()
  registry.destroy()
  registry = BoardRegistry.open(env)
  expect(registry.member_owner(id, member.id)).toBeNull()
  expect(remove()).toBe('membership_changed')
  expect(registry.credential(key, id, 'old-client') === old).toBe(true)
  const restored = registry.board(id)

  if (restored.kind !== 'board') throw Error('recovery failed')

  const events = restored.board.events
  expect(events.chat().events[0]).toMatchObject({
    state: 'failed',
    claim: member,
    interrupted: true,
  })
  expect(events.outstanding('initial').map((e) => e.id)).toEqual(['2'.repeat(36)])
  expect(events.chat().events[2]).toMatchObject({ unpolled: true })
  expect(events.chat().events[2]?.claim).toBeUndefined()
  const again = add()

  if (typeof again === 'string' || !again.member) throw Error('rejoin failed')

  expect(again.member.id === member.id).toBe(false)
  expect(registry.credential(key, id, again.member.id) === token).toBe(false)
  expect(events.stream_next(new Set(), again.member)?.id).toBe('3'.repeat(36))
  registry.close()
})
