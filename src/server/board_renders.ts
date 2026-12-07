// The pictures a board's hosts are waiting for (`shared/board_render.ts`). A request goes to
// every open stage, and the first answer settles it; a later one finds nothing waiting. A
// request no stage answers in time is settled as slow, so a host never waits without bound.

import { assert } from '../shared/assert'
import {
  render_id_pattern,
  render_requests_count_max,
  render_wait_ms_max,
  type RenderAnswer,
  type RenderRequest,
} from '../shared/board_render'
import type { Time, TimerHandle } from '../shared/time'

export type RenderResult =
  | { readonly kind: 'answer'; readonly answer: RenderAnswer }
  | { readonly kind: 'stage_absent' | 'stage_slow' | 'busy' }

type Waiting = { readonly resolve: (result: RenderResult) => void; readonly timer: TimerHandle }

export class BoardRenders {
  private readonly waiting = new Map<string, Waiting>()

  constructor(private readonly time: Time) {}

  // Sends the request to the stages `send` reaches, and resolves with the first answer.
  // `send` returns how many stages it reached.
  ask(request: RenderRequest, send: (request: RenderRequest) => number): Promise<RenderResult> {
    assert(render_id_pattern.test(request.id), 'a request is named')
    assert(!this.waiting.has(request.id), 'a request is asked once')

    if (this.waiting.size === render_requests_count_max) return settled('busy')

    if (send(request) === 0) return settled('stage_absent')

    return new Promise((resolve) => {
      const timer = this.time.timeout_set(() => {
        assert(this.waiting.has(request.id), 'a request that times out is still waiting')
        this.waiting.delete(request.id)
        resolve({ kind: 'stage_slow' })
      }, render_wait_ms_max)
      this.waiting.set(request.id, { resolve, timer })
      assert(this.waiting.size <= render_requests_count_max, 'waiting requests are bounded')
    })
  }

  // Whether a request was waiting for this answer. Only the first answer to one is taken.
  answer(id: string, answer: RenderAnswer): boolean {
    assert(typeof id === 'string', 'an answer names its request')
    const waiting = this.waiting.get(id)

    if (waiting === undefined) return false

    this.waiting.delete(id)
    this.time.timeout_clear(waiting.timer)
    waiting.resolve({ kind: 'answer', answer })
    assert(!this.waiting.has(id), 'an answered request waits no more')
    return true
  }

  idle(): boolean {
    assert(this.waiting.size <= render_requests_count_max, 'waiting requests are bounded')
    assert(this.waiting.size >= 0, 'a count is never negative')
    return this.waiting.size === 0
  }

  // The board is closing: nothing it was asked will be answered.
  close(): void {
    for (const [id, waiting] of this.waiting) {
      this.time.timeout_clear(waiting.timer)
      waiting.resolve({ kind: 'busy' })
      assert(render_id_pattern.test(id), 'only named requests wait')
    }

    this.waiting.clear()
    assert(this.waiting.size === 0, 'no request is left waiting')
  }
}

function settled(kind: 'busy' | 'stage_absent'): Promise<RenderResult> {
  assert(kind === 'busy' || kind === 'stage_absent', 'a request is settled at once two ways')
  const result: RenderResult = { kind }
  assert(result.kind === kind, 'the result says why')
  return Promise.resolve(result)
}
