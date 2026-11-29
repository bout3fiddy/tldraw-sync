import { createHash } from 'node:crypto'
import { assert, AssertionError } from '../shared/assert'
import type { Time, TimerHandle } from '../shared/time'
import { wake_thread_valid } from '../shared/wake'
import type { Board } from './board'
import type { BoardRegistry } from './board_registry'
import { CodexWakeTransport } from './codex_wake'
import type { Disk } from './storage'
import { tries_max, wake_read, wake_save, wake_slots, type WakeRecord } from './wake_store'

// No stream credit is retained: the terminal journal ACK advances the wake cursor.
const unseen = new Set<string>()

type Slot = {
  saved: WakeRecord
  transport: CodexWakeTransport
  cancel: AbortController
  timer: TimerHandle | null
  detach: () => void
  working: boolean
  fault: string | null
}

type Environment = {
  registry: BoardRegistry
  disk: Disk
  key: string
  time: Time
  on_fatal: (error: AssertionError) => void
}

// Production has no selector for a different executable. Only compiled test code overrides this
// factory. Never infer that an enabled registration means a live handoff is possible.
export class BoardWake {
  private readonly slots = new Map<string, Slot>()
  private readonly flights = new Map<Promise<void>, Slot>()
  private closed = false
  readonly receiver: string = 'live_isolation_unsupported'

  constructor(private readonly env: Environment) {}

  protected transport(thread: string) {
    return new CodexWakeTransport(thread)
  }

  recover() {
    assert(this.slots.size === 0 && !this.closed, 'restore before admitting external requests')

    const records = wake_read(this.env.disk)

    const current = records.filter((saved) => this.scope(saved.session) === saved.scope)

    // A crash after the ownership commit can precede removal of the now-inert registration.
    if (current.length < records.length) wake_save(this.env.disk, current)

    for (const saved of current) {
      const slot = this.reserve(saved)
      assert(slot !== null, 'startup has exclusive access to restored listener slots')
      this.schedule(slot)
    }
  }

  private scope(session: string) {
    const { registry, key } = this.env
    const owner = registry.owner(session)

    if (!owner) return null

    const term = registry.credential(key, session, owner)
    return createHash('sha256')
      .update(`wake:${registry.generation ?? '-'}:${term}`)
      .digest('hex')
  }

  owns(session: string) {
    return this.slots.has(session)
  }

  enable(board: Board, thread: string) {
    const session = board.session
    const prior = this.slots.get(session)

    if (prior) return prior.saved.thread === thread ? null : 'Disable the existing receiver first.'

    const retiring = [...this.flights.values()].filter((s) => s.cancel.signal.aborted).length

    if (this.closed || this.slots.size + retiring >= wake_slots) {
      return 'Wake capacity reached.'
    }

    const held = [...this.slots.values(), ...this.flights.values()]

    if (held.some((s) => s.saved.thread === thread)) return 'Thread already reserved.'

    if (board.events.outstanding().some((event) => !event.unpolled)) {
      return 'Resolve exposed requests with the current listener first.'
    }

    const scope = this.scope(session)
    assert(scope !== null, 'registration requires a live binding')
    assert(wake_thread_valid(thread), 'register only an exact thread UUID')
    const slot = this.reserve({
      session,
      scope,
      thread,
      attempt: null,
      tries: 0,
      last_success_ms: null,
      last_error: null,
    })

    if (!slot) return 'Close the current listener first.'

    try {
      this.save(slot, slot.saved)
    } catch (error) {
      this.release(slot)
      throw error
    }

    this.schedule(slot)
    return null
  }

  private reserve(saved: WakeRecord): Slot | null {
    assert(!this.closed && !this.owns(saved.session), 'never replace a live registration')
    assert(this.scope(saved.session) === saved.scope, 'subscribe only under the recorded term')
    const detach = this.env.registry.subscribe(saved.session, (revoked) => {
      if (!revoked) return this.schedule(slot)

      // The registry has already made this scope unreachable. A failed housekeeping write must
      // not interrupt its remaining handoff/deletion work. Startup also prunes obsolete terms.
      try {
        this.save(slot, null)
      } catch (error) {
        if (error instanceof AssertionError) throw error

        console.error('Wake registration revoked. Check storage; cleanup deferred.')
      } finally {
        this.release(slot)
      }
    })

    if (!detach) return null

    const slot: Slot = {
      saved,
      detach,
      transport: this.transport(saved.thread),
      cancel: new AbortController(),
      timer: null,
      working: false,
      fault: null,
    }
    this.slots.set(saved.session, slot)
    assert(this.slots.size <= wake_slots, 'each registration owns one bounded slot')
    return slot
  }

  status(board: Board) {
    const slot = this.slots.get(board.session)
    const pending = slot && board.events.outstanding()[0]
    assert(!slot || slot.saved.scope === this.scope(board.session), 'report only the current term')
    return {
      session: board.session,
      receiver: this.receiver,
      enabled: !!slot,
      thread: slot?.saved.thread ?? null,
      oldest_pending: pending ? { event: pending.id, created_at_ms: pending.created_at_ms } : null,
      last_success_ms: slot?.saved.last_success_ms ?? null,
      last_error: slot?.fault ?? slot?.saved.last_error ?? null,
    }
  }

  disable(board: Board) {
    const slot = this.slots.get(board.session)

    if (!slot) return

    // Before returning the listener slot, retire any possible dispatch via the normal journal.
    // A lost disable response is harmless: repeating it cannot create another terminal ACK.
    slot.cancel.abort()
    slot.fault = 'disable_incomplete'
    const id = slot.saved.attempt
    const event = id && board.events.outstanding().find((item) => item.id === id)

    if (event) {
      if (event.state === 'queued') {
        const ack = board.event_ack(event.id, 'received')
        assert(typeof ack !== 'string', 'the operator closes the same unresolved event')
      }

      const result = board.event_ack(event.id, 'failed', 'Wake stopped; delivery unconfirmed.')
      assert(typeof result !== 'string', 'an unresolved fenced event can be closed')
    }

    this.save(slot, null)
    this.release(slot)
  }

  private save(slot: Slot, next: WakeRecord | null) {
    assert(this.slots.get(slot.saved.session) === slot, 'no revoked writer can replace the file')
    const records = [...this.slots.values()].filter((other) => other !== slot).map((s) => s.saved)

    if (next) {
      assert(next.session === slot.saved.session, 'a commit never moves a registration')
      assert(next.scope === slot.saved.scope, 'a commit cannot renew authority')
      assert(next.thread === slot.saved.thread, 'a receiver is immutable until disable')
      records.push(next)
    }

    wake_save(this.env.disk, records)

    if (next) slot.saved = next
  }

  private release(slot: Slot) {
    assert(this.slots.get(slot.saved.session) === slot, 'release only the owned registration')
    this.slots.delete(slot.saved.session)
    slot.detach()

    if (slot.timer) this.env.time.timeout_clear(slot.timer)

    slot.cancel.abort()
    assert(!this.owns(slot.saved.session), 'late results no longer have a destination')
  }

  async close() {
    this.closed = true

    for (const slot of this.slots.values()) this.release(slot)

    assert(this.slots.size === 0, 'shutdown unsubscribes before waiting for children')
    await Promise.all(this.flights.keys())
    assert(this.flights.size === 0, 'all bounded child cleanup completed before shutdown')
  }

  private schedule(slot: Slot) {
    if (slot.working || slot.timer || slot.fault || slot.cancel.signal.aborted) return

    const { last_error, tries } = slot.saved
    assert(!this.closed, 'shutdown cannot schedule a new dispatch')
    const retry = last_error === 'not_started:spawn' && tries < tries_max

    if (last_error && !retry) return

    const delay_ms = retry ? 1000 * tries : 0
    slot.timer = this.env.time.timeout_set(() => {
      slot.timer = null

      if (slot.cancel.signal.aborted) return

      assert(!slot.working, 'a timer cannot overlap a dispatch for the same receiver')
      slot.working = true
      const flight = this.dispatch(slot)
        .catch((error) => {
          if (error instanceof AssertionError) this.env.on_fatal(error)
          else slot.fault = 'storage_or_transport_failure'
        })
        .finally(() => {
          this.flights.delete(flight)
          slot.working = false
        })
      this.flights.set(flight, slot)
      return flight
    }, delay_ms)
  }

  private room(slot: Slot) {
    const { session, scope } = slot.saved

    if (slot.cancel.signal.aborted) return null

    assert(this.slots.get(session) === slot, 'an active dispatch owns its exclusive subscription')
    assert(this.scope(session) === scope, 'registry changes revoke a dispatch synchronously')
    const lookup = this.env.registry.board(session)

    if (lookup.kind === 'board') return lookup.board

    slot.fault = `board_${lookup.kind}`
    return null
  }

  private async dispatch(slot: Slot) {
    assert(this.flights.size < wake_slots, 'cancelled children also consume a launch slot')
    const board = this.room(slot)

    if (!board) return

    // A crash between dispatch fence and result is not evidence that resume never started.
    // Reconcile a committed ACK; otherwise leave the event for an explicit operator decision.
    if (slot.saved.attempt) {
      const event = board.events.chat().events.find((item) => item.id === slot.saved.attempt)

      if (event?.state !== 'updated') {
        this.save(slot, { ...slot.saved, last_error: 'uncertain:restart' })
        return
      }

      assert(event.answered_at_ms !== undefined, 'a completed daemon ACK records its time')
      this.succeeded(slot, event.answered_at_ms!)
    }

    const event = board.events.stream_next(unseen)

    if (!event) return

    assert(event.kind === 'sketch_notify', 'retired requests cannot reach a receiver')
    assert(!event.unpolled, 'the journal fences takeover without claiming receipt')
    assert(event.state === 'queued', 'only an unacknowledged request can start a turn')
    assert(slot.saved.attempt === null, 'an uncertain resume is never repeated')
    this.save(slot, { ...slot.saved, attempt: event.id, last_error: null })
    const prompt = event.text?.trim() ? event.text : 'Sketch notification (no image attached).'
    const result = await slot.transport.send(prompt, slot.cancel.signal, 120_000)
    const current = this.room(slot)

    if (!current) return

    assert(slot.saved.attempt === event.id, 'one durable attempt per receiver')

    if (result.kind === 'completed') {
      const receipt = current.event_ack(event.id, 'received')
      assert(typeof receipt !== 'string', 'confirmed dispatch acknowledges its own request')
      const ack = current.event_ack(event.id, 'updated', result.reply)
      assert(typeof ack !== 'string' && ack.answered_at_ms !== undefined, 'durable reply ACK')
      this.succeeded(slot, ack.answered_at_ms!)
    } else {
      const attempt = result.kind === 'uncertain' ? event.id : null
      const tries = slot.saved.tries + 1
      const last_error = `${result.kind}:${result.reason}`
      this.save(slot, { ...slot.saved, attempt, tries, last_error })
    }

    // Yield between committed events. While send awaited, further Sends coalesced in the journal.
    slot.working = false
    this.schedule(slot)
  }

  private succeeded(slot: Slot, last_success_ms: number) {
    assert(slot.saved.attempt !== null, 'only a fenced dispatch can be confirmed')
    assert(Number.isSafeInteger(last_success_ms), 'success is dated by the terminal journal ACK')
    this.save(slot, { ...slot.saved, last_success_ms, attempt: null, tries: 0, last_error: null })
  }
}
