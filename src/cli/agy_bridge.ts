// Antigravity CLI (`agy`), on the person's own Google sign-in, spoken to as the host speaks to
// Claude Code. agy already prints and reads lines of JSON (--input-format and --output-format
// stream-json), so the bridge only renames: each line the host writes for Claude becomes agy's
// `user` event, and each event agy prints becomes the line Claude Code would have printed. It
// has no process of its own, so the same HostCore drives Claude, Codex or agy.
//
// agy's headless mode has no way to ask the person before acting (a control request makes it
// exit 2), so how it asks is decided when it starts: see agy_argv.

import { assert } from '../shared/assert'

type Message = Record<string, unknown>

export type Bridged = {
  // What the host reads, as Claude Code would have printed it.
  readonly host: Message[]

  // What goes to agy.
  readonly agy: string[]

  // Whether the turn in hand is to be stopped.
  readonly interrupt?: boolean
}

const queue_max = 64

type Queued = { readonly uuid: string; readonly text: string }

export class AgyBridge {
  // What agy is told of the board, said once before the first message: it has no flag for it.
  private instructions: string | null

  // The turn's answer so far, and how much of it was told the person before a step.
  private words = ''
  private told = 0
  private readonly begun = new Set<number>()
  private conversation_id: string | null = null

  // agy runs each user message as its own turn (no mid-turn steering). Hold messages that arrive
  // while a turn is active until that turn's result arrives, so HostCore pairs each answer with
  // the exact request that produced it.
  private busy = false
  private readonly queued: Queued[] = []

  constructor(instructions: string | null, conversation_id: string | null = null) {
    assert(instructions === null || instructions !== '', 'agy is told what the board is')
    assert(conversation_id === null || conversation_id !== '', 'a conversation is named')
    this.instructions = instructions
    this.conversation_id = conversation_id
  }

  // A line the host wrote for Claude, as agy takes it.
  host(line: string): Bridged {
    const message = JSON.parse(line) as Message

    if (message.type === 'control_request') return { host: [], agy: [], interrupt: true }

    if (message.type !== 'user') return { host: [], agy: [] }

    const item: Queued = { uuid: String(message.uuid), text: user_text(message) }

    if (this.busy) {
      if (this.queued.length < queue_max) this.queued.push(item)
      return { host: [], agy: [] }
    }

    return this.dispatch(item)
  }

  // Start the next queued turn once the current turn has ended and the child is ready.
  drain(): Bridged {
    if (this.busy || this.queued.length === 0) return { host: [], agy: [] }

    return this.dispatch(this.queued.shift()!)
  }

  // Clear in-flight turn state after agy is stopped and restarted in the same conversation.
  reset(): void {
    this.words = ''
    this.told = 0
    this.begun.clear()
    this.busy = false
  }

  private dispatch(item: Queued): Bridged {
    assert(!this.busy, 'only one agy turn runs at a time')
    this.busy = true
    const told = this.instructions === null ? item.text : `${this.instructions}\n\n${item.text}`
    this.instructions = null
    const sent = { event: 'user', message: { content: [{ type: 'text', text: told }] } }
    return { host: [replay(item.uuid)], agy: [JSON.stringify(sent)] }
  }

  // The conversation agy works in, to start it again in when it has been stopped.
  conversation(): string | null {
    assert(this.conversation_id === null || this.conversation_id !== '', 'a conversation is named')
    return this.conversation_id
  }

  // An event agy printed: what the host reads of it.
  agy(event: Message): Message[] {
    if (event.event === 'init' && typeof event.conversation_id === 'string') {
      this.conversation_id = event.conversation_id
    }

    if (event.event === 'step_update') return this.stepped((event.step_update ?? {}) as Message)

    if (event.event !== 'result') return []

    const done = (event.result ?? {}) as Message
    const status = String(done.status ?? 'SUCCESS')
    const error = (done.error as { message?: unknown } | string | undefined) ?? ''
    const why = typeof error === 'string' ? error : String(error.message ?? '')
    const response = typeof done.response === 'string' ? done.response : ''
    const words = response !== '' ? response : this.words !== '' ? this.words : why
    this.reset()
    const failed = status === 'ERROR' || status === 'INVALID'
    const subtype = status === 'SUCCESS' ? 'success' : status.toLowerCase()
    return [{ type: 'result', subtype, is_error: failed, result: words }]
  }

  // What agy wrote since the last step, told as a message of its own when a step follows it:
  // the answer at the end holds all it wrote, and the board keeps only what is new in it.
  private spoken(): Message[] {
    const text = this.words.slice(this.told).trim()
    this.told = this.words.length
    assert(this.told <= this.words.length, 'only what was written is told')
    return text === '' ? [] : [{ type: 'said', text }]
  }

  private stepped(step: Message): Message[] {
    if (step.step_type === 'agent_response' && typeof step.text_delta === 'string') {
      this.words += step.text_delta
      return []
    }

    if (step.step_type !== 'tool' || typeof step.tool_name !== 'string') return []

    const index = Number(step.step_index)

    if (this.begun.has(index)) return []

    this.begun.add(index)
    const spoken = this.spoken()
    const info = (step.tool_info ?? {}) as Message
    const given = info.parameters
    const input = typeof given === 'object' && given !== null ? given : {}
    const content = [{ type: 'tool_use', name: step.tool_name, input }]
    return [...spoken, { type: 'assistant', message: { content } }]
  }
}

const replay = (uuid: string): Message => ({ type: 'user', isReplay: true, uuid })

function user_text(message: Message): string {
  const content = (message.message as { content?: unknown } | undefined)?.content
  const blocks = Array.isArray(content) ? (content as Message[]) : []
  return blocks
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('\n\n')
}
