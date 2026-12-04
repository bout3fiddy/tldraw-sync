// A page that has lost the board tries again by itself, and keeps trying. The sync library
// leaves three ways to be stuck, and a person gets out of each only by reloading:
//
// - An attempt that hangs. The library times one out only when the browser tells it the network
//   changed, and an iPad does not: an attempt begun as the Wi-Fi dozed can wait on the browser
//   for minutes while a reload would connect at once.
// - A connection that opens and is never answered. The library asks to join and waits without
//   end, and sends no pings until it has joined: the page says it is online, and is dead.
// - A connection that died while the page was out of sight. An iPad stops a page it does not
//   show, and drops its connections without telling it.
//
// So while the page is in sight, an attempt that stays offline and a connection that stays
// unanswered are let go and made again, a little less often each time, and a page that comes
// back into sight asks the board for a sign of life. Nothing drawn meanwhile is lost: the
// library keeps it and sends it once it has joined. A connection the board has refused for
// good is left alone: asking again changes nothing.

import { assert } from '../shared/assert'

type Status = 'online' | 'offline' | 'error'

export type Watched = {
  readonly connectionStatus: Status
  onStatusChange(listener: (event: { status: Status }) => void): () => void
  onReceiveMessage(listener: () => void): () => void
  sendMessage(message: { type: 'ping' }): void
  restart(): void
}

// Runs `run` once after `ms`, and returns how to call that off.
export type After = (run: () => void, ms: number) => () => void

// Longer than a healthy connection takes on a slow network, shorter than a person's patience.
export const stuck_first_ms = 4_000
export const stuck_max_ms = 16_000

// How long the answer to a join may take. A large drawing on weak Wi-Fi comes as one message,
// and no part of it is seen until all of it is here: the wait doubles until something comes, so
// an answer is cut off for ever only if it would take longer than the longest wait.
export const unanswered_first_ms = 8_000
export const unanswered_max_ms = 256_000

// How long a connection held since before the page was out of sight has to show it is alive.
export const alive_ms = 3_000

const after_timeout: After = (run, ms) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}

// Tells when the page is back: in sight again, shown from the browser's own memory, or on a
// network again. What it held open before may be dead without a word.
export function on_return(run: () => void): () => void {
  const seen = () => void (document.hidden || run())

  // A page being opened is shown too, and has nothing from before.
  const shown = (event: PageTransitionEvent) => void (event.persisted && seen())
  document.addEventListener('visibilitychange', seen)
  window.addEventListener('pageshow', shown)
  window.addEventListener('online', seen)
  return () => {
    document.removeEventListener('visibilitychange', seen)
    window.removeEventListener('pageshow', shown)
    window.removeEventListener('online', seen)
  }
}

export function reconnect_watch(
  socket: Watched,
  visible: () => boolean = () => !document.hidden,
  after: After = after_timeout,
  returns: (run: () => void) => () => void = on_return,
): () => void {
  assert(typeof socket.restart === 'function', 'a watched connection can be made again')
  const watch = new Watch(socket, visible, after)
  const ends = [
    socket.onStatusChange(({ status }) => watch.changed(status)),
    socket.onReceiveMessage(() => watch.heard()),
    returns(() => watch.returned()),
    () => watch.disarm(),
  ]
  return () => ends.forEach((end) => end())
}

class Watch {
  private wait_ms = stuck_first_ms
  private answer_ms = unanswered_first_ms

  // Whether the board has said anything on the connection in hand.
  private answered: boolean
  private lost: boolean

  // One wait at a time: for a connection, for its first answer, or for a sign of life.
  private call_off: (() => void) | null = null

  constructor(
    private readonly socket: Watched,
    private readonly visible: () => boolean,
    private readonly after: After,
  ) {
    this.answered = socket.connectionStatus === 'online'
    this.lost = socket.connectionStatus === 'offline'

    if (this.lost) this.arm(this.stuck, this.wait_ms)
  }

  changed(status: Status): void {
    if (status === 'offline') {
      if (!this.lost) this.arm(this.stuck, this.wait_ms)

      this.lost = true
      return
    }

    this.wait_ms = stuck_first_ms
    this.answered = false
    this.lost = false
    this.disarm()

    if (status === 'online') this.arm(this.unanswered, this.answer_ms)
  }

  heard(): void {
    if (this.socket.connectionStatus !== 'online') return

    this.answered = true
    this.answer_ms = unanswered_first_ms
    this.disarm()
  }

  // A wait that grew long while nobody could be answered is not sat out by someone who is back.
  returned(): void {
    const status = this.socket.connectionStatus
    this.wait_ms = stuck_first_ms
    this.answer_ms = unanswered_first_ms

    if (status === 'offline') return this.arm(this.stuck, this.wait_ms)

    if (status !== 'online') return

    if (!this.answered) return this.arm(this.unanswered, alive_ms)

    this.arm(this.silent, alive_ms)
    this.socket.sendMessage({ type: 'ping' })
  }

  disarm(): void {
    this.call_off?.()
    this.call_off = null
  }

  private arm(run: () => void, ms: number): void {
    assert(ms > 0, 'a wait takes time')
    this.disarm()
    this.call_off = this.after(() => {
      this.call_off = null
      run()
    }, ms)
  }

  private readonly stuck = (): void => {
    const { wait_ms } = this
    assert(wait_ms >= stuck_first_ms && wait_ms <= stuck_max_ms, 'the wait is bounded')

    if (this.socket.connectionStatus !== 'offline') return

    // Out of sight the library's own slow pace is right, and it tries at once on return.
    if (this.visible()) {
      this.socket.restart()
      this.wait_ms = Math.min(stuck_max_ms, wait_ms * 2)
    }

    this.arm(this.stuck, this.wait_ms)
  }

  // Letting go says the connection is offline before it returns: the wait for the next one is
  // armed by then.
  private readonly unanswered = (): void => {
    const { answer_ms } = this
    assert(answer_ms >= unanswered_first_ms && answer_ms <= unanswered_max_ms, 'a bounded wait')

    if (this.socket.connectionStatus !== 'online' || this.answered) return

    if (!this.visible()) return this.arm(this.unanswered, answer_ms)

    this.answer_ms = Math.min(unanswered_max_ms, answer_ms * 2)
    this.socket.restart()
  }

  private readonly silent = (): void => {
    if (this.socket.connectionStatus === 'online') this.socket.restart()
  }
}
