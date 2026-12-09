// The drawer: a small fast model beside an agent that only draws. It is handed drawings one at
// a time, from the desk, which sends it a message of the person's that asks only for a simple
// drawing, or from the agent itself, which hands it what to draw and goes on thinking. Its steps
// show under the person's request, and its last words are the answer; a job that needs more
// than drawing it hands up, and the agent takes it. Like the host's core it has no clock,
// process or network of its own: what happens goes in, and what to do about it comes out.

import { assert } from '../shared/assert'
import { answer_text, interrupt, step_text, user_line } from './agent_host_core'

// A drawing to do: for the person, by the id of their request, or for the agent, by an id of
// the host's own.
export type DrawerJob = { id: string; from: 'person' | 'agent'; text: string }

export type DrawerAction =
  | { kind: 'write'; line: string }
  | { kind: 'step'; id: string; text: string }
  | { kind: 'done'; id: string; text: string; failed: boolean }
  | { kind: 'handed_up'; id: string; why: string }
  | { kind: 'ask'; key: string; tool: string; input: Record<string, unknown> }

// More drawings than these waiting are handed up at once, not queued without end.
export const drawer_jobs_max = 8
export const drawer_full = 'The drawer has too many drawings waiting.'
export const drawer_gone = 'The drawer stopped.'

const hand_up = /^\s*HANDUP:?\s*/u

export class DrawerCore {
  private readonly waiting: DrawerJob[] = []
  private current: DrawerJob | null = null
  private stopped = false
  private interrupting = false
  private said: string | null = null
  private readonly asks = new Map<string, { request_id: string; input: Record<string, unknown> }>()

  constructor(private readonly uuid: () => string) {}

  draw(job: DrawerJob): DrawerAction[] {
    assert(job.id !== '' && job.text !== '', 'a drawing has an id and words')

    if (this.holding().includes(job.id)) return []

    if (this.waiting.length >= drawer_jobs_max) {
      return [{ kind: 'handed_up', id: job.id, why: drawer_full }]
    }

    this.waiting.push(job)
    return this.current === null ? this.next() : []
  }

  // Each line the drawer's program prints, parsed.
  claude(message: Record<string, unknown>): DrawerAction[] {
    if (message.type === 'assistant') return this.stepped(message)

    if (message.type === 'result') return this.ended(message)

    if (message.type === 'control_request') return this.asked(message)

    return []
  }

  // The person stopped a request the drawer holds. The board has ended it already.
  stop(id: string): DrawerAction[] {
    const at = this.waiting.findIndex((job) => job.id === id)

    if (at >= 0) {
      this.waiting.splice(at, 1)
      return []
    }

    if (this.current?.id !== id || this.interrupting) return []

    this.stopped = true
    this.interrupting = true
    return [interrupt(this.uuid())]
  }

  // The person answered a question the drawer asked before acting.
  answer(key: string, allow: boolean): DrawerAction[] {
    const ask = this.asks.get(key)

    if (ask === undefined) return []

    this.asks.delete(key)
    const response = allow
      ? { behavior: 'allow', updatedInput: ask.input }
      : { behavior: 'deny', message: 'The person said no on the board.' }
    const line = JSON.stringify({
      type: 'control_response',
      response: { subtype: 'success', request_id: ask.request_id, response },
    })
    return [{ kind: 'write', line }]
  }

  // The drawer has gone: everything it held is handed up.
  gone(): DrawerAction[] {
    const held = [...(this.current === null ? [] : [this.current]), ...this.waiting]
    this.current = null
    this.waiting.length = 0
    this.asks.clear()
    return held.map((job) => ({ kind: 'handed_up', id: job.id, why: drawer_gone }))
  }

  // The drawing in hand, when there is one: a question before acting is put under it.
  in_hand(): DrawerJob | null {
    return this.current
  }

  holding(): readonly string[] {
    const first = this.current === null ? [] : [this.current.id]
    return [...first, ...this.waiting.map((job) => job.id)]
  }

  idle(): boolean {
    return this.current === null && this.waiting.length === 0
  }

  private next(): DrawerAction[] {
    assert(this.current === null, 'one drawing at a time')
    const job = this.waiting.shift()

    if (job === undefined) return []

    this.current = job
    this.stopped = false
    this.interrupting = false
    this.said = null
    return [{ kind: 'write', line: user_line(this.uuid(), job.text) }]
  }

  private stepped(message: Record<string, unknown>): DrawerAction[] {
    const job = this.current

    if (job === null || this.stopped) return []

    const content = (message.message as { content?: unknown } | undefined)?.content
    const blocks = Array.isArray(content) ? content : []
    const actions: DrawerAction[] = []

    for (const block of blocks) {
      if (!block || typeof block !== 'object' || block.type !== 'tool_use') continue

      const step = step_text(String(block.name), (block.input ?? {}) as Record<string, unknown>)

      if (step === null || step === this.said) continue

      this.said = step
      actions.push({ kind: 'step', id: job.id, text: step })
    }

    return actions
  }

  private ended(message: Record<string, unknown>): DrawerAction[] {
    const job = this.current

    if (job === null) return []

    this.current = null
    this.asks.clear()
    const words = typeof message.result === 'string' ? message.result : ''
    const failed = message.is_error === true || message.subtype !== 'success'

    // A stopped request was ended by the board: nothing more is said under it.
    if (this.stopped) return this.next()

    const told: DrawerAction =
      !failed && hand_up.test(words)
        ? { kind: 'handed_up', id: job.id, why: words.replace(hand_up, '').trim() }
        : { kind: 'done', id: job.id, text: answer_text(words, failed), failed }
    return [told, ...this.next()]
  }

  private asked(message: Record<string, unknown>): DrawerAction[] {
    const request = message.request as Record<string, unknown> | undefined
    const request_id = message.request_id

    if (request?.subtype !== 'can_use_tool' || typeof request_id !== 'string') return []

    const key = this.uuid()
    const input = (request.input ?? {}) as Record<string, unknown>
    this.asks.set(key, { request_id, input })
    return [{ kind: 'ask', key, tool: String(request.tool_name), input }]
  }
}

// At most this many spare drawers run at once beside the kept one.
export const spares_max = 2

// Which drawer takes a drawing of the person's: the kept one when it is free; a spare of its
// own, started for it and ended with it, while the kept one is busy and there is room; else
// the kept one's queue. With no kept drawer there is none to take it.
export function lane_pick(kept_idle: boolean | null, spares_count: number): 'kept' | 'spare' {
  assert(Number.isInteger(spares_count) && spares_count >= 0, 'spares are counted')
  assert(spares_count <= spares_max, 'spares are bounded')

  if (kept_idle === null || kept_idle) return 'kept'

  return spares_count < spares_max ? 'spare' : 'kept'
}
