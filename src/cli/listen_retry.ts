import { setTimeout as delay } from 'node:timers/promises'
import { daemon_gone_ms_default } from '../shared/agent_idle'
import { assert } from '../shared/assert'

export type StreamResult =
  | 'retry'
  | 'retry_after_healthy'
  // The daemon is not running now; if it stays gone past the grace window, give up.
  | 'daemon_absent'
  | 'daemon_gone'
  | 'generation_changed'
  // The boards' data directory is deleted: no board it could join will answer again.
  | 'board_gone'
  | 'upgrade_required'
  | 'binding_rejected'
  | 'listener_busy'
  | 'invalid_frame'
  | 'output_failed'
  | 'stopped'

const backoff_ms_initial = 100
const backoff_ms_max = 2000

const sleep = (ms: number, signal: AbortSignal) => delay(ms, undefined, { signal })

export async function listen_retry(
  signal: AbortSignal,
  attempt: () => Promise<StreamResult>,
  wait = sleep,
  random = Math.random,
  daemon_gone_ms = daemon_gone_ms_default,
  now_ms = Date.now,
) {
  assert(daemon_gone_ms > 0, 'daemon grace window is positive')
  let backoff_ms = backoff_ms_initial
  let absent_since_ms: number | null = null

  // Continuous service loop: one attempt or one sleep in flight, no lifetime counter.
  while (!signal.aborted) {
    const result = await attempt()

    if (signal.aborted) break

    if (result === 'daemon_absent') {
      const now = now_ms()
      if (absent_since_ms === null) absent_since_ms = now
      else if (now - absent_since_ms >= daemon_gone_ms) return 'daemon_gone'
    } else if (result !== 'retry' && result !== 'retry_after_healthy') {
      return result
    } else {
      absent_since_ms = null
    }

    if (result === 'retry_after_healthy') backoff_ms = backoff_ms_initial

    // Equal jitter keeps retries spread out even at the cap, with a positive minimum wait.
    const wait_ms = Math.floor((backoff_ms / 2) * (1 + random()))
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
