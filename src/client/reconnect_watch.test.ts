import { expect, test } from 'bun:test'
import { reconnect_watch, stuck_first_ms, stuck_max_ms, type Watched } from './reconnect_watch'

type Status = Watched['connectionStatus']

// A connection whose attempts hang unless the test lets one through, on a clock the test turns.
function rig(status: Status = 'online') {
  const listeners = new Set<(event: { status: Status }) => void>()
  const timers: { at: number; run: () => void }[] = []
  const state = { status, restarts: 0, now: 0, seen: true }
  const socket: Watched = {
    get connectionStatus() {
      return state.status
    },
    onStatusChange(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    restart: () => void state.restarts++,
  }
  const set = (next: Status) => {
    state.status = next
    for (const listener of listeners) listener({ status: next })
  }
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
  )
  return { state, set, pass, stop, timers, listeners }
}

test('an attempt that hangs is made again, less often each time, until it is back', () => {
  const { state, set, pass, timers } = rig()
  pass(60_000)
  expect(state.restarts).toBe(0)
  expect(timers).toHaveLength(0)

  // A drop that mends within the wait is the library's own to mend.
  set('offline')
  pass(stuck_first_ms - 1)
  set('online')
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
