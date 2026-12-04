import { expect, test } from 'bun:test'
import {
  alive_ms,
  reconnect_watch,
  stuck_first_ms,
  stuck_max_ms,
  unanswered_first_ms,
  unanswered_max_ms,
  type Watched,
} from './reconnect_watch'

type Status = Watched['connectionStatus']

// A connection whose attempts hang unless the test lets one through, on a clock the test turns.
function rig(status: Status = 'online') {
  const listeners = new Set<(event: { status: Status }) => void>()
  const timers: { at: number; run: () => void }[] = []
  const hearers = new Set<() => void>()
  const state = { status, restarts: 0, pings: 0, now: 0, seen: true }
  let returned = () => {}
  const socket: Watched = {
    get connectionStatus() {
      return state.status
    },
    onStatusChange(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    onReceiveMessage(listener) {
      hearers.add(listener)
      return () => void hearers.delete(listener)
    },
    sendMessage: () => void state.pings++,

    // Letting go of a connection that is online tells its listeners it is offline.
    restart() {
      state.restarts++

      if (state.status === 'online') set('offline')
    },
  }
  const set = (next: Status) => {
    state.status = next
    for (const listener of listeners) listener({ status: next })
  }
  const hear = () => hearers.forEach((listener) => listener())
  const pass = (ms: number) => {
    const end = state.now + ms

    for (let turn = 0; turn < 1000; turn++) {
      const due = timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0]

      if (!due) break

      timers.splice(timers.indexOf(due), 1)
      state.now = due.at
      due.run()
    }

    state.now = end
  }
  const stop = reconnect_watch(
    socket,
    () => state.seen,
    (run, ms) => {
      const timer = { at: state.now + ms, run }
      timers.push(timer)
      return () => void (timers.includes(timer) && timers.splice(timers.indexOf(timer), 1))
    },
    (run) => {
      returned = run
      return () => void (returned = () => {})
    },
  )
  const back = () => {
    state.seen = true
    returned()
  }
  return { state, set, hear, back, pass, stop, timers, listeners, hearers }
}

test('an attempt that hangs is made again, less often each time, until it is back', () => {
  const { state, set, hear, pass, timers } = rig()
  pass(60_000)
  expect(state.restarts).toBe(0)
  expect(timers).toHaveLength(0)

  // A drop that mends within the wait is the library's own to mend.
  set('offline')
  pass(stuck_first_ms - 1)
  set('online')
  hear()
  pass(60_000)
  expect(state.restarts).toBe(0)

  // One that does not is tried again at 4, 12 and 28 seconds, then every 16.
  set('offline')
  set('offline')
  pass(stuck_first_ms)
  expect(state.restarts).toBe(1)
  pass(8_000)
  expect(state.restarts).toBe(2)
  pass(16_000)
  expect(state.restarts).toBe(3)
  pass(stuck_max_ms * 3)
  expect(state.restarts).toBe(6)

  // Back, nothing more is tried, and the next loss is met as quickly as the first.
  set('online')
  hear()
  pass(120_000)
  expect(state.restarts).toBe(6)
  expect(timers).toHaveLength(0)
  set('offline')
  pass(stuck_first_ms)
  expect(state.restarts).toBe(7)
})

test('out of sight nothing is hurried, and a refusal for good is never asked again', () => {
  const { state, set, pass, stop, timers, listeners } = rig('offline')
  state.seen = false
  pass(60_000)
  expect(state.restarts).toBe(0)
  expect(timers).toHaveLength(1)

  // In sight again, the wait is the first one: nothing was tried while hidden.
  state.seen = true
  pass(stuck_first_ms)
  expect(state.restarts).toBe(1)

  set('error')
  pass(600_000)
  expect(state.restarts).toBe(1)
  expect(timers).toHaveLength(0)

  set('offline')
  stop()
  pass(600_000)
  expect(state.restarts).toBe(1)
  expect(timers).toHaveLength(0)
  expect(listeners.size).toBe(0)
})

test('a connection that opens and is never answered is let go and made again', () => {
  const { state, set, hear, pass, timers } = rig('offline')
  set('online')
  pass(unanswered_first_ms - 1)
  expect(state.restarts).toBe(0)
  pass(1)
  expect(state.restarts).toBe(1)
  expect(state.status).toBe('offline')

  // The next one is given longer, and dropping while it is waited for is met as any drop is.
  set('online')
  pass(unanswered_first_ms)
  expect(state.restarts).toBe(1)
  set('offline')
  pass(stuck_first_ms)
  expect(state.restarts).toBe(2)

  // Answered, the connection is left alone however quiet the board is.
  set('online')
  hear()
  pass(600_000)
  expect(state.restarts).toBe(2)
  expect(timers).toHaveLength(0)
})

test('after an unanswered connection is let go, an attempt that hangs is made again too', () => {
  const { state, set, pass } = rig('offline')
  set('online')
  pass(unanswered_first_ms)
  expect(state).toMatchObject({ restarts: 1, status: 'offline' })

  // Nothing opens now: the plain wait for a connection is already running.
  pass(stuck_first_ms - 1)
  expect(state.restarts).toBe(1)
  pass(1)
  expect(state.restarts).toBe(2)
  pass(2 * stuck_first_ms)
  expect(state.restarts).toBe(3)
})

test('an answer that is slow to come is never cut off for ever', () => {
  for (const answer_takes_ms of [9_000, 60_000, unanswered_max_ms - 1]) {
    const { state, set, hear, pass } = rig('offline')
    let tries = 0

    do {
      expect(++tries).toBeLessThanOrEqual(6)
      set('online')
      pass(answer_takes_ms)
    } while (state.status === 'offline')

    hear()
    const { restarts } = state
    pass(600_000)
    expect(state.status).toBe('online')
    expect(state.restarts).toBe(restarts)
  }
})

test('a page back in sight asks for a sign of life, and takes silence for an answer', () => {
  const { state, set, hear, back, pass, stop, hearers } = rig('offline')
  set('online')
  hear()
  state.seen = false
  pass(3_600_000)
  expect(state.pings).toBe(0)

  // Alive, the connection is kept.
  back()
  expect(state.pings).toBe(1)
  pass(alive_ms - 1)
  hear()
  pass(60_000)
  expect(state.restarts).toBe(0)

  // Dead, it is let go, and what follows is the plain wait for a connection.
  back()
  pass(alive_ms)
  expect(state.restarts).toBe(1)
  expect(state.status).toBe('offline')
  pass(stuck_first_ms)
  expect(state.restarts).toBe(2)

  // Back while offline, a long wait begins again from the first.
  pass(60_000)
  const { restarts } = state
  back()
  pass(stuck_first_ms)
  expect(state.restarts).toBe(restarts + 1)
  expect(state.pings).toBe(2)

  stop()
  back()
  pass(600_000)
  expect(state.restarts).toBe(restarts + 1)
  expect(hearers.size).toBe(0)
})

test('out of sight an unanswered connection is left until the page is back', () => {
  const { state, set, back, pass } = rig('offline')
  set('online')
  state.seen = false
  pass(600_000)
  expect(state.restarts).toBe(0)
  back()
  pass(alive_ms)
  expect(state.restarts).toBe(1)
})

test('a wait that has grown to minutes is not sat out by someone who is back', () => {
  const { state, set, back, pass } = rig('offline')

  for (let tries = 0; tries < 6; tries++) {
    set('online')
    pass(unanswered_max_ms)
  }

  expect(state.restarts).toBeGreaterThanOrEqual(6)
  set('online')
  pass(alive_ms)
  const { restarts } = state
  back()
  pass(alive_ms)
  expect(state.restarts).toBe(restarts + 1)

  // And the one after it is waited for no longer than the second try ever is.
  set('online')
  pass(2 * unanswered_first_ms)
  expect(state.restarts).toBe(restarts + 2)
})
