import { setTimeout as delay } from 'node:timers/promises'
import { assert } from '../shared/assert'

export type StreamResult =
  | 'retry'
  | 'retry_after_healthy'
  | 'generation_changed'
  | 'upgrade_required'
  | 'binding_rejected'
  | 'listener_busy'
  | 'invalid_frame'
  | 'output_failed'
  | 'stopped'
  | 'one_event'

const once_attempts_max = 7
const backoff_ms_initial = 100
const backoff_ms_max = 2000

const sleep = (ms: number, signal: AbortSignal) => delay(ms, undefined, { signal })

export async function listen_retry(
  once: boolean,
  signal: AbortSignal,
  attempt: () => Promise<StreamResult>,
  wait = sleep,
  random = Math.random,
) {
  let attempts_left = once_attempts_max
  let backoff_ms = backoff_ms_initial

  // Continuous service loop: one attempt or one sleep in flight, no lifetime counter.
  while (!signal.aborted) {
    const result = await attempt()

    if (signal.aborted) break

    if (result !== 'retry' && result !== 'retry_after_healthy') return result

    if (once && --attempts_left === 0) return 'listener_unavailable'

    if (!once && result === 'retry_after_healthy') backoff_ms = backoff_ms_initial

    // Equal jitter keeps retries spread out even at the cap, with a positive minimum wait.
    const wait_ms = once ? backoff_ms : Math.floor((backoff_ms / 2) * (1 + random()))
    assert(wait_ms >= backoff_ms / 2 && wait_ms <= backoff_ms, 'retry wait is in its window')

    try {
      await wait(wait_ms, signal)
    } catch (error) {
      if (!signal.aborted || !(error instanceof Error) || error.name !== 'AbortError') throw error
    }

    backoff_ms = Math.min(backoff_ms * 2, backoff_ms_max)
  }

  return 'stopped'
}
