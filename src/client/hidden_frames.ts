// A browser runs no animation frames for a hidden page, and Chrome on a Mac counts a window as
// hidden when it is minimised or fully covered, say by a full-screen terminal, and a tab as
// hidden behind another. tldraw applies incoming strokes and notifies store listeners on
// animation frames, so a hidden stage would stop rendering the image that agents fetch. Nor
// can a hidden stage count on its own timers: Chrome holds a hidden page's, and wakes those
// of a page hidden for minutes only once a minute. And a canvas makes its PNG when the page
// is next idle, which a hidden page that has been redrawing is not: Chrome waits a second
// first. Measured in Chrome on the Mac, on a stage in a tab behind another:
//   - hidden for two minutes, a picture that takes 0.3 s shown took 1.4 s, the PNG's second in
//     it, and on a full board one to six, where the board waits five;
//   - hidden for longer, the stage lost its connection and made it again twice a minute (see
//     `timers_install`), and a picture asked for in between found no stage.
//
// So while the page is hidden, its frames, timeouts and intervals are timed by a worker, whose
// timers are not held with the page's and whose message to the page is not a timer, and its
// canvas makes a PNG at once (`canvas_blobs_install`). With these the same stage, hidden for
// nine minutes, kept one connection and took 0.3 s over each picture.
//
// Two details make that hold up:
//   - Only a hidden page's time is the worker's: a shown page keeps the browser's own frames
//     and timers, which tests and the browser's tools know how to hold.
//   - What is already waiting when the page hides is moved to the worker, and back when it
//     shows. tldraw waits on a pending frame before it asks for another, so one stranded frame
//     would stall it until the page is visible again, and a stranded interval is the sync
//     library's ping.

import { assert } from '../shared/assert'
import { hidden_frame_interval_ms, hidden_frames_count_max } from '../shared/constants'

type Frame = {
  callback: FrameRequestCallback
  real_id: number | null
  hidden_id: number | null
}

// Timers waiting at once. tldraw and the stage keep a handful.
const hidden_timeouts_count_max = 10_000

// The worker: told a name and a wait, it says the name back when the wait is over.
const clock_source = 'onmessage = (e) => setTimeout(() => postMessage(e.data[0]), e.data[1])'

type Clock = {
  timeout_set: (run: () => void, wait_ms: number) => number
  timeout_clear: (id: number) => boolean
}

// The ids of the page's timers start far above any the browser gives, which counts its own up
// from one, so neither is mistaken for the other.
const hidden_timeout_id_first = 2 ** 30

function clock_start(): Clock {
  const source = new Blob([clock_source], { type: 'text/javascript' })
  const worker = new Worker(URL.createObjectURL(source))
  const waiting = new Map<number, () => void>()
  let id_last = 0

  worker.onmessage = (event: MessageEvent<number>) => {
    const run = waiting.get(event.data)

    if (run === undefined) return

    waiting.delete(event.data)
    run()
  }

  return {
    timeout_set: (run, wait_ms) => {
      assert(waiting.size < hidden_timeouts_count_max, 'waiting timeouts are bounded')
      assert(wait_ms >= 0, 'a wait is never negative')
      id_last += 1
      waiting.set(id_last, run)
      worker.postMessage([id_last, wait_ms])
      return id_last
    },
    timeout_clear: (id) => waiting.delete(id),
  }
}

export function hidden_frames_install(): void {
  assert(typeof window.requestAnimationFrame === 'function', 'the page has animation frames')
  const frame_request_real = window.requestAnimationFrame.bind(window)
  const frame_cancel_real = window.cancelAnimationFrame.bind(window)
  const clock = clock_start()
  const frames = new Map<number, Frame>()
  let id_last = 0

  const frame_run = (id: number, time_ms: number): void => {
    const frame = frames.get(id)
    if (frame === undefined) return
    frames.delete(id)
    frame.callback(time_ms)
  }

  const frame_unschedule = (frame: Frame): void => {
    if (frame.real_id !== null) frame_cancel_real(frame.real_id)
    if (frame.hidden_id !== null) clock.timeout_clear(frame.hidden_id)
    frame.real_id = null
    frame.hidden_id = null
  }

  const frame_schedule = (id: number, frame: Frame): void => {
    frame_unschedule(frame)
    if (document.hidden) {
      const run = () => frame_run(id, performance.now())
      frame.hidden_id = clock.timeout_set(run, hidden_frame_interval_ms)
    } else {
      frame.real_id = frame_request_real((time_ms) => frame_run(id, time_ms))
    }
  }

  window.requestAnimationFrame = (callback) => {
    assert(frames.size < hidden_frames_count_max, 'pending frames are bounded')
    id_last += 1
    const frame: Frame = { callback, real_id: null, hidden_id: null }
    frames.set(id_last, frame)
    frame_schedule(id_last, frame)
    return id_last
  }

  window.cancelAnimationFrame = (id) => {
    const frame = frames.get(id)
    if (frame === undefined) return
    frames.delete(id)
    frame_unschedule(frame)
  }

  timers_install(clock)
  canvas_blobs_install()

  document.addEventListener('visibilitychange', () => {
    for (const [id, frame] of frames) frame_schedule(id, frame)
  })
}

type Timer = {
  readonly run: () => void

  // Null for a timeout, which runs once.
  readonly repeat_ms: number | null
  due_ms: number
  real_id: number | null
  hidden_id: number | null
}

// The page's timeouts and intervals, each waiting on the browser while the page is shown and
// on the worker while it is hidden, and moved across when the page hides or shows. One that
// stayed with the browser as the page hid would be held: the sync library's ping is an
// interval set as the page opens, Chrome wakes a long-hidden page's timers once a minute, and
// the board lets go of a connection that has not pinged for twenty seconds. A hidden stage
// lost its connection and made it again twice a minute, and a picture asked for in between
// found no stage.
function timers_install(clock: Clock): void {
  const timeout_set_real = window.setTimeout.bind(window)
  const timeout_clear_real = window.clearTimeout.bind(window)
  const interval_set_real = window.setInterval.bind(window)
  const interval_clear_real = window.clearInterval.bind(window)
  const timers = timers_start(clock, timeout_set_real, timeout_clear_real)

  // Code given as text is the browser's to run, and no code of ours or tldraw's is.
  const set = (repeats: boolean, handler: TimerHandler, wait?: number, args: unknown[] = []) => {
    if (typeof handler !== 'function') {
      return (repeats ? interval_set_real : timeout_set_real)(handler, wait, ...args)
    }

    return timers.set(repeats, () => handler(...args), Number(wait) > 0 ? Number(wait) : 0)
  }

  // A browser clears either kind with either call. An id that is not ours is the browser's.
  const clear = (id?: number): void => {
    if (typeof id === 'number' && timers.clear(id)) return

    timeout_clear_real(id)
    interval_clear_real(id)
  }

  const timeout_set = (handler: TimerHandler, wait?: number, ...args: unknown[]) =>
    set(false, handler, wait, args)
  const interval_set = (handler: TimerHandler, wait?: number, ...args: unknown[]) =>
    set(true, handler, wait, args)
  window.setTimeout = timeout_set as typeof window.setTimeout
  window.setInterval = interval_set as typeof window.setInterval
  window.clearTimeout = clear as typeof window.clearTimeout
  window.clearInterval = clear as typeof window.clearInterval
  document.addEventListener('visibilitychange', timers.moved)
}

// The timers themselves: each waits where the page's state says, and `moved` puts every one
// that is waiting where it now belongs.
function timers_start(
  clock: Clock,
  timeout_set_real: (run: () => void, wait_ms: number) => number,
  timeout_clear_real: (id: number) => void,
) {
  const timers = new Map<number, Timer>()
  let id_last = hidden_timeout_id_first

  const unschedule = (timer: Timer): void => {
    if (timer.real_id !== null) timeout_clear_real(timer.real_id)
    if (timer.hidden_id !== null) clock.timeout_clear(timer.hidden_id)
    timer.real_id = null
    timer.hidden_id = null
  }

  const schedule = (id: number, timer: Timer): void => {
    unschedule(timer)
    const wait_ms = Math.max(0, timer.due_ms - performance.now())
    const run = () => fire(id, timer)

    if (document.hidden) timer.hidden_id = clock.timeout_set(run, wait_ms)
    else timer.real_id = timeout_set_real(run, wait_ms)
  }

  const fire = (id: number, timer: Timer): void => {
    timer.real_id = null
    timer.hidden_id = null

    if (timer.repeat_ms === null) {
      timers.delete(id)
    } else {
      // From now, not from when it was due: an interval that fell behind does not run in a burst.
      timer.due_ms = performance.now() + timer.repeat_ms
      schedule(id, timer)
    }

    timer.run()
  }

  return {
    set: (repeats: boolean, run: () => void, wait_ms: number): number => {
      assert(timers.size < hidden_timeouts_count_max, 'waiting timers are bounded')
      assert(wait_ms >= 0, 'a wait is never negative')

      // As a browser does, an interval of no time at all still waits a little.
      const repeat_ms = repeats ? Math.max(wait_ms, 4) : null
      const due_ms = performance.now() + wait_ms
      const timer: Timer = { run, repeat_ms, due_ms, real_id: null, hidden_id: null }
      id_last += 1
      timers.set(id_last, timer)
      schedule(id_last, timer)
      return id_last
    },
    clear: (id: number): boolean => {
      const timer = timers.get(id)

      if (timer === undefined) return false

      timers.delete(id)
      unschedule(timer)
      return true
    },
    moved: (): void => {
      for (const [id, timer] of timers) schedule(id, timer)
    },
  }
}

// A canvas makes its picture file when the page is next idle, and a hidden page that has been
// redrawing is not given an idle moment: Chrome then waits a second before it makes the file
// anyway. While hidden, the file is made at once, where it is asked for.
function canvas_blobs_install(): void {
  const blob_real = HTMLCanvasElement.prototype.toBlob

  HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
    if (!document.hidden) return blob_real.call(this, callback, type, quality)

    // As the browser's own: a canvas that may not be read throws here, before any callback.
    const url = this.toDataURL(type, quality)
    const [head, body] = url.split(',')
    const mime = /^data:([^;,]+);base64$/.exec(head ?? '')?.[1]
    const text = mime === undefined || body === undefined ? null : atob(body)
    const bytes = text && Uint8Array.from(text, (character) => character.charCodeAt(0))
    assert(bytes === null || bytes.length === text!.length, 'each character is one byte')

    // A canvas with no room in it has no picture, and its address holds none.
    queueMicrotask(() => callback(bytes ? new Blob([bytes], { type: mime }) : null))
  }
}
