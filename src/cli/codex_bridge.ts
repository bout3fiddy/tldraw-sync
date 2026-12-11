// Codex, on the person's own ChatGPT plan through `codex app-server`, spoken to as the host
// speaks to Claude Code. The host writes Claude's stream-json lines and reads Claude's; the
// bridge turns each into Codex's JSON-RPC and back, with no process of its own, so the same
// HostCore and DeskCore drive either. A message sent while Codex works goes into the turn in
// hand as steering (turn/start does that by itself), Stop is turn/interrupt, and a question
// before acting is Codex's approval request, answered on the board.

import { assert } from '../shared/assert'

// How the thread works: where, whether it asks first, and what it is told of the board.
export type CodexThread = {
  readonly cwd: string
  readonly approval: 'never' | 'on-request' | 'untrusted'
  readonly sandbox: 'danger-full-access' | 'workspace-write' | 'read-only'
  // Who answers Codex's requests to act: the person on the board, or Codex's own reviewer, which
  // lets the safe ones through and asks the person only of the rest.
  readonly reviewer?: 'auto_review'
  readonly instructions: string
  readonly model?: string
  readonly effort?: string

  // Kept in no history, as the desk's is.
  readonly ephemeral?: boolean

  // Existing thread id to resume after hibernation instead of starting a new thread.
  readonly resume?: string
}

export type Bridged = {
  // What the host reads, as Claude Code would have printed it.
  readonly host: Record<string, unknown>[]

  // What goes back to Codex.
  readonly codex: string[]

  // Why Codex cannot work at all, when it cannot.
  readonly failed?: string
}

type Message = Record<string, unknown>
type Call = 'initialize' | 'thread' | 'interrupt' | { uuid: string }

const client = { name: 'tldraw-sync', title: 'tldraw-sync', version: '1' }
const unanswerable = { code: -32601, message: 'The board cannot answer this.' }

export class CodexBridge {
  private next_id = 1
  private readonly calls = new Map<number, Call>()
  private thread_id: string | null = null
  private turn_id: string | null = null

  // The person's messages written before the thread was ready, in order.
  private held: { uuid: string; text: string }[] = []

  // The turn's answer so far: its latest words that are not commentary on the way.
  private words = ''
  private readonly asks = new Map<string, number | string>()
  private readonly files = new Map<string, string>()

  constructor(private readonly thread: CodexThread) {}

  // The active Codex thread id once started or resumed, to save before hibernation.
  session_id(): string | null {
    assert(this.thread_id === null || this.thread_id !== '', 'a thread is named')
    return this.thread_id
  }

  // The handshake, written as soon as Codex starts.
  open(): string[] {
    assert(this.next_id === 1, 'the handshake comes first')
    const { cwd, approval, sandbox, reviewer, instructions, model, ephemeral, resume } = this.thread
    const base = {
      cwd,
      approvalPolicy: approval,
      ...(reviewer !== undefined && { approvalsReviewer: reviewer }),
      sandbox,
      developerInstructions: instructions,
      ...(model !== undefined && { model }),
    }
    const init = this.call('initialize', 'initialize', { clientInfo: client, capabilities: null })
    const start =
      resume !== undefined
        ? this.call('thread', 'thread/resume', { threadId: resume, ...base })
        : this.call('thread', 'thread/start', { ...base, ...(ephemeral === true && { ephemeral }) })
    return [init, JSON.stringify({ method: 'initialized' }), start]
  }

  // A line the host wrote for Claude, as Codex takes it.
  host(line: string): string[] {
    const message = JSON.parse(line) as Message

    if (message.type === 'user') return this.said(String(message.uuid), user_text(message))

    if (message.type === 'control_request') return this.interrupt()

    if (message.type === 'control_response') return this.allowed(message)

    return []
  }

  // A line Codex printed: what the host reads of it, and anything said back.
  codex(message: Message): Bridged {
    const { id, method } = message
    const params = (message.params ?? {}) as Message

    if (typeof method !== 'string') return this.returned(message)

    if (id !== undefined) return this.asked(id as number | string, method, params)

    const other = typeof params.threadId === 'string' && params.threadId !== this.thread_id
    return { host: other ? [] : this.noticed(method, params), codex: [] }
  }

  private call(call: Call, method: string, params: object): string {
    const id = this.next_id++
    this.calls.set(id, call)
    return JSON.stringify({ id, method, params })
  }

  // A message goes into the turn in hand when there is one, and starts a turn when there is not.
  private said(uuid: string, text: string): string[] {
    if (this.thread_id === null) {
      this.held.push({ uuid, text })
      return []
    }

    const { effort } = this.thread
    const turn = {
      threadId: this.thread_id,
      clientUserMessageId: uuid,
      input: [{ type: 'text', text, text_elements: [] }],
      ...(effort !== undefined && { effort }),
    }
    return [this.call({ uuid }, 'turn/start', turn)]
  }

  // Stop ends the turn in hand. With none, the turn has ended already and its end is on its way.
  private interrupt(): string[] {
    if (this.turn_id === null) return []

    assert(this.thread_id !== null, 'a turn is in a thread')
    const params = { threadId: this.thread_id, turnId: this.turn_id }
    return [this.call('interrupt', 'turn/interrupt', params)]
  }

  private allowed(message: Message): string[] {
    const response = (message.response ?? {}) as Message
    const id = this.asks.get(String(response.request_id))

    if (id === undefined) return []

    this.asks.delete(String(response.request_id))
    const behavior = (response.response as Message | undefined)?.behavior

    // Declined, Codex carries on and says what it could not do, as Claude does; offered or not.
    const decision = behavior === 'allow' ? 'accept' : 'decline'
    return [JSON.stringify({ id, result: { decision } })]
  }

  // Codex's answer to one of the bridge's own calls.
  private returned(message: Message): Bridged {
    const call = this.calls.get(Number(message.id))
    this.calls.delete(Number(message.id))
    const error = (message.error as { message?: unknown } | undefined)?.message
    const why = typeof error === 'string' ? error : 'Codex refused.'

    if (call === 'thread') {
      const thread = (message.result as { thread?: { id?: unknown } } | undefined)?.thread
      return typeof thread?.id === 'string'
        ? { host: [], codex: this.thread_ready(thread.id) }
        : { host: [], codex: [], failed: `Codex could not start: ${why}` }
    }

    // A message Codex would not take is answered with why, as a turn that failed.
    if (typeof call === 'object' && message.error !== undefined) {
      const ended = this.turn_id === null ? [result('error', why, true)] : []
      return { host: [replay(call.uuid), ...ended], codex: [] }
    }

    return { host: [], codex: [] }
  }

  private thread_ready(id: string): string[] {
    assert(this.thread_id === null, 'one thread for each Codex')
    this.thread_id = id
    const held = this.held
    this.held = []
    return held.flatMap(({ uuid, text }) => this.said(uuid, text))
  }

  private noticed(method: string, params: Message): Message[] {
    if (method === 'turn/started') {
      this.turn_id = String((params.turn as Message).id)
      this.words = ''
      return []
    }

    if (method === 'turn/completed') return [this.turn_ended(params.turn as Message)]

    const item = (params.item ?? {}) as Message

    if (
      method === 'item/completed' &&
      item.type === 'agentMessage' &&
      item.phase !== 'commentary'
    ) {
      this.words = typeof item.text === 'string' ? item.text : this.words
      return []
    }

    // Commentary on the way is Codex telling the person how it goes: a message of its own.
    if (method === 'item/completed' && item.type === 'agentMessage') {
      const text = typeof item.text === 'string' ? item.text.trim() : ''
      return text === '' ? [] : [{ type: 'said', text }]
    }

    // A command done says what it printed, as Claude's tool result does, for the desk's brief.
    if (method === 'item/completed' && item.type === 'commandExecution') {
      const output = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : ''
      const failed = typeof item.exitCode === 'number' && item.exitCode !== 0
      const came = { type: 'tool_result', tool_use_id: String(item.id), content: output }
      return [{ type: 'user', message: { content: [{ ...came, is_error: failed }] } }]
    }

    if (method !== 'item/started') return []

    if (item.type === 'userMessage') {
      return typeof item.clientId === 'string' ? [replay(item.clientId)] : []
    }

    const step = step_of(item)

    if (step === null) return []

    if (item.type === 'fileChange') this.files.set(String(item.id), String(step.input.file_path))

    const content = [{ type: 'tool_use', id: String(item.id), name: step.name, input: step.input }]
    return [{ type: 'assistant', message: { content } }]
  }

  private turn_ended(turn: Message): Message {
    const status = turn.status
    const error = (turn.error as { message?: unknown } | null)?.message
    const words = this.words !== '' ? this.words : typeof error === 'string' ? error : ''
    this.turn_id = null
    this.words = ''
    this.files.clear()
    return result(status === 'completed' ? 'success' : String(status), words, status === 'failed')
  }

  // Codex asks before it acts. What it asks is put to the person as Claude's question would be;
  // anything else the board cannot answer, so Codex carries on without.
  private asked(id: number | string, method: string, params: Message): Bridged {
    const key = `codex-${id}`
    const tool =
      method === 'item/commandExecution/requestApproval'
        ? { name: 'Bash', input: { command: shell_unwrapped(String(params.command ?? '')) } }
        : method === 'item/fileChange/requestApproval'
          ? { name: 'Edit', input: { file_path: this.files.get(String(params.itemId)) ?? '' } }
          : null

    if (tool === null) return { host: [], codex: [JSON.stringify({ id, error: unanswerable })] }

    this.asks.set(key, id)
    const request = { subtype: 'can_use_tool', tool_name: tool.name, input: tool.input }
    return { host: [{ type: 'control_request', request_id: key, request }], codex: [] }
  }
}

// Codex leaves the commands of a turn it stops running (0.167): each in a session of its own,
// a child of Codex. Of the processes ps lists (pid, ppid, etime), these are the children Codex
// began since the turn started; what it started before, such as its MCP servers, stays.
export function commands_begun(
  listed: string,
  codex: number,
  since_ms: number,
  now_ms: number,
): number[] {
  assert(since_ms <= now_ms, 'a turn started in the past')
  const begun: number[] = []

  for (const row of listed.split('\n')) {
    const [pid, ppid, etime] = row.trim().split(/\s+/u)

    if (Number(ppid) !== codex || etime === undefined) continue

    // ps says the age to the second, so this may take a child begun up to a second before.
    if (now_ms - age_ms(etime) >= since_ms) begun.push(Number(pid))
  }

  assert(!begun.includes(codex), 'Codex is not its own child')
  return begun
}

// How long a process has run, from ps's [[dd-]hh:]mm:ss.
export function age_ms(etime: string): number {
  const [days, clock] = etime.includes('-') ? etime.split('-') : ['0', etime]
  const [seconds = 0, minutes = 0, hours = 0] = clock!.split(':').map(Number).reverse()
  return (((Number(days) * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000
}

// Whether a line to Codex stops the turn in hand.
export function interrupting(line: string): boolean {
  return (JSON.parse(line) as Message).method === 'turn/interrupt'
}

const replay = (uuid: string): Message => ({ type: 'user', isReplay: true, uuid })

const result = (subtype: string, words: string, is_error: boolean): Message => ({
  type: 'result',
  subtype,
  is_error,
  result: words,
})

function user_text(message: Message): string {
  const content = (message.message as { content?: unknown } | undefined)?.content
  const blocks = Array.isArray(content) ? (content as Message[]) : []
  return blocks
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('\n\n')
}

// What Codex is doing, named as Claude's tools are, so the board says it the same way.
export function step_of(item: Message): { name: string; input: Message } | null {
  const text = (value: unknown) => (typeof value === 'string' ? value : '')

  switch (item.type) {
    case 'commandExecution': {
      const actions = Array.isArray(item.commandActions) ? (item.commandActions as Message[]) : []
      const only = actions.length === 1 ? actions[0]! : null

      if (only?.type === 'read') return { name: 'Read', input: { file_path: text(only.path) } }

      if (only?.type === 'search') {
        return { name: 'Grep', input: { pattern: text(only.query) || text(only.command) } }
      }

      return { name: 'Bash', input: { command: shell_unwrapped(text(item.command)) } }
    }
    case 'fileChange': {
      const changes = Array.isArray(item.changes) ? (item.changes as Message[]) : []
      return { name: 'Edit', input: { file_path: text(changes[0]?.path) } }
    }
    case 'webSearch':
      return { name: 'WebSearch', input: { query: text(item.query) } }
    case 'imageView':
      return { name: 'Read', input: { file_path: text(item.path) } }
    case 'mcpToolCall':
      return { name: `mcp__${text(item.server)}__${text(item.tool)}`, input: {} }
    case 'dynamicToolCall':
      return { name: text(item.tool) || 'a tool', input: {} }
    case 'collabAgentToolCall':
      return { name: 'Agent', input: { description: text(item.prompt) } }
    default:
      return null
  }
}

// Codex runs each command through the person's shell; the board shows the command itself.
export function shell_unwrapped(command: string): string {
  const wrapped = /^(?:\S*\/)?(?:ba|z)?sh -l?c '([\s\S]*)'$/u.exec(command)
  return wrapped === null ? command : wrapped[1]!.replaceAll(`'\\''`, `'`)
}
