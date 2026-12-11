// Antigravity CLI (`agy`), on the person's own Google sign-in, spoken to as the host speaks to
// Claude Code. agy already prints and reads lines of JSON (--input-format and --output-format
// stream-json), so the bridge only renames: each line the host writes for Claude becomes agy's
// `user` event, and each event agy prints becomes the line Claude Code would have printed. It
// has no process of its own, so the same HostCore drives Claude, Codex or agy.
//
// Unlike Claude Code and Codex, agy runs one turn per user event rather than folding a mid-turn
// message into the turn in hand. The bridge therefore holds any message that arrives mid-turn (or
// during a Stop restart) and hands it to agy — and replays it to HostCore — only when its own
// turn starts, so an earlier turn's result never closes a later request early.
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

export class AgyBridge {
  // What agy is told of the board, said once before the first message: it has no flag for it.
  private instructions: string | null

  // The turn's answer so far, and how much of it was told the person before a step.
  private words = ''
  private told = 0
  private readonly begun = new Set<number>()
  private conversation_id: string | null = null

  // One turn runs in agy at a time; later messages wait here until that turn (or Stop) ends.
  private busy = false
  private interrupting = false
  private interrupted_result = false
  private readonly queued: { uuid: string; line: string }[] = []

  constructor(instructions: string | null, conversation_id: string | null = null) {
    assert(instructions === null || instructions !== '', 'agy is told what the board is')
    assert(conversation_id === null || conversation_id !== '', 'a conversation is named')
    this.instructions = instructions
    this.conversation_id = conversation_id
  }

  // A line the host wrote for Claude, as agy takes it.
  host(line: string): Bridged {
    const message = JSON.parse(line) as Message

    if (message.type === 'control_request') {
      if (!this.interrupting) {
        this.interrupting = true
        this.interrupted_result = false
      }
      return { host: [], agy: [], interrupt: true }
    }

    if (message.type !== 'user') return { host: [], agy: [] }

    const uuid = String(message.uuid ?? '')
    assert(uuid !== '', 'a user message carries a uuid')
    const text = user_text(message)
    const told = this.instructions === null ? text : `${this.instructions}\n\n${text}`
    this.instructions = null
    const sent = JSON.stringify({
      event: 'user',
      message: { content: [{ type: 'text', text: told }] },
    })

    if (this.busy || this.interrupting) {
      this.queued.push({ uuid, line: sent })
      return { host: [], agy: [] }
    }

    this.busy = true
    return { host: [replay(uuid)], agy: [sent] }
  }

  // The conversation agy works in, to start it again in when it has been stopped.
  conversation(): string | null {
    assert(this.conversation_id === null || this.conversation_id !== '', 'a conversation is named')
    return this.conversation_id
  }

  // An event agy printed: what the host reads of it, and the next queued message when a turn ends.
  agy(event: Message): Bridged {
    if (event.event === 'init' && typeof event.conversation_id === 'string') {
      this.conversation_id = event.conversation_id
    }

    if (event.event === 'step_update') {
      return { host: this.stepped((event.step_update ?? {}) as Message), agy: [] }
    }

    if (event.event !== 'result') return { host: [], agy: [] }

    const ended = this.ended((event.result ?? {}) as Message)
    if (this.interrupting) {
      this.interrupted_result = true
      return { host: [ended], agy: [] }
    }

    const next = this.next()
    return { host: [ended, ...next.host], agy: next.agy }
  }

  // Called once agy has been restarted after Stop: closes any turn that died before printing a
  // result, then starts the next queued message on the fresh process.
  resumed(): Bridged {
    assert(this.interrupting, 'resumed follows a stop')
    const host: Message[] = []
    if (!this.interrupted_result) {
      host.push({ type: 'result', subtype: 'error', is_error: true, result: 'interrupted' })
    }
    this.reset_turn()
    this.interrupting = false
    this.interrupted_result = false
    const next = this.next()
    return { host: [...host, ...next.host], agy: next.agy }
  }

  private reset_turn(): void {
    this.words = ''
    this.told = 0
    this.begun.clear()
    this.busy = false
  }

  private ended(done: Message): Message {
    const status = String(done.status ?? 'SUCCESS')
    const error = (done.error as { message?: unknown } | string | undefined) ?? ''
    const why = typeof error === 'string' ? error : String(error.message ?? '')
    const response = typeof done.response === 'string' ? done.response : ''
    const words = response !== '' ? response : this.words !== '' ? this.words : why
    this.reset_turn()
    const failed = status === 'ERROR' || status === 'INVALID'
    const subtype = status === 'SUCCESS' ? 'success' : status.toLowerCase()
    return { type: 'result', subtype, is_error: failed, result: words }
  }

  private next(): Bridged {
    assert(!this.busy && !this.interrupting, 'the next turn starts only when idle')
    const waiting = this.queued.shift()
    if (waiting === undefined) return { host: [], agy: [] }

    this.busy = true
    return { host: [replay(waiting.uuid)], agy: [waiting.line] }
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
