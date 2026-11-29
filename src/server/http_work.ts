import { assert } from '../shared/assert'

type Route = Response | Promise<Response> | undefined

// Bun can retain a transport reference after a revoked WebSocket's close callback. Drain the
// operations that can actually write to disk, not the lifetime of that transport reference.
const requests_max = 2048
export class HttpWork {
  private pending = 0
  private settle: (() => void) | null = null
  private stopping = false

  get closed() { return this.stopping }

  run(handle: () => Route): Route {
    if (this.closed || this.pending >= requests_max) return new Response(null, { status: 503 })

    const result = handle()

    if (!(result instanceof Promise)) return result

    this.pending++
    assert(this.pending <= requests_max, 'every asynchronous route has one slot')
    return result.finally(() => {
      assert(this.pending > 0, 'a completed operation held a slot')
      this.pending--

      if (this.pending === 0) this.settle?.()
    })
  }

  close() {
    assert(!this.closed, 'one shutdown owns the drain')
    this.stopping = true
    assert(this.settle === null, 'no other waiter')
    return this.pending === 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          this.settle = resolve
        })
  }
}
