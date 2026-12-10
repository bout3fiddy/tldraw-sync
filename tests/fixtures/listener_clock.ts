// A broken CLI must not outlive its test, even when we deliberately kill its only parent.
// Install the guard on the real clock before advancing any application timers.
setTimeout(() => process.exit(124), 10_000).unref()

type Timer = { at_ms: number; every_ms: number | null; run: () => void }

// The listener's timers and its reading of the time, on a clock that moves only when told.
// The runtime's own false clock is not used: Bun 1.3.5's counts from nothing while the timers
// it keeps for itself count from when the machine started, so 31 minutes forward on a machine
// up for less (a hosted test runner) makes those due for good, and the process spins and
// hears nothing more.
function clock_virtual() {
  const timers = new Map<object, Timer>()
  const now_real = { date: Date.now.bind(Date), monotonic: performance.now.bind(performance) }
  let now_ms = 0
  const set = (repeats: boolean) =>
    ((run: (...args: unknown[]) => void, wait_ms = 0, ...args: unknown[]) => {
      const every_ms = Math.max(repeats ? 1 : 0, Number(wait_ms) || 0)
      const handle = { ref: () => handle, unref: () => handle, hasRef: () => false }
      const timer = { at_ms: now_ms + every_ms, every_ms: repeats ? every_ms : null }
      timers.set(handle, { ...timer, run: () => run(...args) })
      return handle
    }) as unknown
  const clear = ((handle: object) => void timers.delete(handle)) as unknown
  globalThis.setTimeout = set(false) as typeof setTimeout
  globalThis.setInterval = set(true) as typeof setInterval
  globalThis.clearTimeout = clear as typeof clearTimeout
  globalThis.clearInterval = clear as typeof clearInterval
  Date.now = () => now_real.date() + now_ms
  performance.now = () => now_real.monotonic() + now_ms

  // Each timer due by then runs at its own time, the earliest first, as many times as it is due.
  return (advance_ms: number) => {
    const until_ms = now_ms + advance_ms

    for (;;) {
      let next: [object, Timer] | null = null

      for (const entry of timers) {
        if (entry[1].at_ms <= until_ms && (next === null || entry[1].at_ms < next[1].at_ms)) {
          next = entry
        }
      }

      if (next === null) break

      const [handle, timer] = next
      now_ms = timer.at_ms

      if (timer.every_ms === null) timers.delete(handle)
      else timer.at_ms += timer.every_ms

      timer.run()
    }

    now_ms = until_ms
  }
}

if (process.env.TEST_LISTENER_CLOCK === 'virtual_clock') {
  const advance = clock_virtual()
  process.once('SIGUSR2', () => {
    advance(31 * 60 * 1000)
    process.stderr.write('clock advanced\n')
  })
}
