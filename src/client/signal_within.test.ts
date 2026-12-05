import { expect, test } from 'bun:test'
import { signal_within } from './signal_within'

test('a request ends when it is let go, or when its time is up, whichever is first', async () => {
  const gone = new AbortController()
  const left = signal_within(60_000, gone.signal)
  const timed = signal_within(5, gone.signal)
  expect([left.aborted, timed.aborted]).toEqual([false, false])

  await new Promise<void>((done) => timed.addEventListener('abort', () => done()))
  expect([left.aborted, gone.signal.aborted]).toEqual([false, false])

  gone.abort()
  expect(left.aborted).toBe(true)
  expect(signal_within(60_000, gone.signal).aborted).toBe(true)
  expect(() => signal_within(0, gone.signal)).toThrow()
})
