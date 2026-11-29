import { jest } from 'bun:test'

// A broken CLI must not outlive its test, even when we deliberately kill its only parent.
// Install the guard on the real clock before advancing any application timers.
setTimeout(() => process.exit(124), 10_000).unref()

if (process.env.TEST_LISTENER_CLOCK === 'virtual_clock') {
  jest.useFakeTimers()
  process.once('SIGUSR2', () => {
    jest.advanceTimersByTime(31 * 60 * 1000)
    process.stderr.write('clock advanced\n')
  })
}
