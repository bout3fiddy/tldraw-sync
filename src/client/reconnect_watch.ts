// A page that has lost the board tries again by itself, and keeps trying. The sync library
// times out an attempt that hangs only when the browser tells it the network changed, and
// Safari on an iPad does not: an attempt begun as the Wi-Fi dozed can wait on the browser for
// minutes while a reload would connect at once. So while the page is in sight and has stayed
// offline, the attempt in hand is let go and a new one made, a little less often each time.
// A connection the board has refused for good is left alone: asking again changes nothing.

import { assert } from '../shared/assert'

type Status = 'online' | 'offline' | 'error'

export type Watched = {
  readonly connectionStatus: Status
  onStatusChange(listener: (event: { status: Status }) => void): () => void
  restart(): void
}

// Runs `run` once after `ms`, and returns how to call that off.
export type After = (run: () => void, ms: number) => () => void

// Longer than a healthy connection takes on a slow network, shorter than a person's patience.
export const stuck_first_ms = 4_000
export const stuck_max_ms = 16_000

const after_timeout: After = (run, ms) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}

export function reconnect_watch(
  socket: Watched,
  visible: () => boolean = () => !document.hidden,
  after: After = after_timeout,
): () => void {
  assert(typeof socket.restart === 'function', 'a watched connection can be made again')
  let wait_ms = stuck_first_ms
  let call_off: (() => void) | null = null
  const disarm = () => {
    call_off?.()
    call_off = null
  }
  const arm = () => {
    disarm()
    call_off = after(stuck, wait_ms)
  }
  const stuck = () => {
    call_off = null
    assert(wait_ms >= stuck_first_ms && wait_ms <= stuck_max_ms, 'the wait is bounded')

    if (socket.connectionStatus !== 'offline') return

    // Out of sight the library's own slow pace is right, and it tries at once on return.
    if (visible()) {
      socket.restart()
      wait_ms = Math.min(stuck_max_ms, wait_ms * 2)
    }

    arm()
  }
  const unwatch = socket.onStatusChange(({ status }) => {
    if (status === 'offline') return void (call_off ?? arm())

    wait_ms = stuck_first_ms
    disarm()
  })

  if (socket.connectionStatus === 'offline') arm()

  return () => {
    unwatch()
    disarm()
  }
}
