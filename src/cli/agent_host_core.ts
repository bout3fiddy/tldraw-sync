// What the host does between a board and the Claude Code it runs, with no clock, process or
// network of its own: each thing that happens goes in, and what to do about it comes out. The
// person's requests are handed to Claude as they come, even mid-turn, so a second message
// steers the work in hand; one from someone else, such as another agent asking, waits for the
// turn to end and has a turn of its own. Claude's steps become the request's work line; its last
// words are the answer. A request the person stops ends the turn it is in.

import { assert } from '../shared/assert'
import { member_label_valid } from '../shared/board_member'
import { address_set, addressed_to } from '../shared/addressed'
import { lane_of, type Joined, type Who } from '../shared/board_news'
import {
  carried_message,
  message_length_max,
  reply_text_valid,
  text_code_points_max,
} from '../shared/whiteboard'

export type HostAction =
  | { kind: 'write'; line: string }
  | {
      kind: 'ack'
      id: string
      state: 'received' | 'working' | 'updated' | 'failed'
      message?: string
      said?: string
    }
  | { kind: 'named'; name: string }
  | { kind: 'ask'; key: string; tool: string; input: Record<string, unknown> }

// A request as the listener prints it: only what the host reads of it.
export type HostRequest = {
  id: string
  state: string
  text?: string
  transcript?: string

  // The page the person was on, named only on a board of several pages, and its name.
  page?: string
  page_name?: string
  include_sketch?: boolean
  crop?: unknown
  crops?: unknown
  pictures_count?: number
  voice?: unknown
  video?: unknown
  selection?: unknown
  asked_by?: string
  asked_from?: string
}

// Said under a request whose turn went on with the person's next message.
export { carried_message }

// Said of a request in a turn that the person stopped from a later one.
export const stopped_along_message = 'Stopped, with the message after it.'

// Why a listener stopped decides what comes after it. Ended on the board, the board it joined
// gone, or the boards' data deleted, the agent's work there is over. Anything else, such as a
// request its code could not read once the board was updated, or a signal from any process (a
// listener stopped so exits 0), and a fresh listener takes over, running the code as it is now:
// the agent stays. The host's own stop is no stop here: it is ending already. Listeners that
// keep stopping are started again less and less often.
export const relisten_ms_first = 1000
export const relisten_ms_max = 60_000
const listener_reasons_final = [
  'binding_rejected',
  'invalid_binding',
  'generation_changed',
  'board_gone',
  'daemon_gone',
]

export type ListenerGone = { code: number | null; reason: string; ran_ms: number }

export function relisten_after(gone: ListenerGone, waited_ms: number): number | null {
  assert(gone.ran_ms >= 0, 'a listener ran for a while')
  assert(waited_ms >= 0 && waited_ms <= relisten_ms_max, 'the last wait was within its bounds')

  if (listener_reasons_final.includes(gone.reason)) return null

  if (gone.ran_ms >= relisten_ms_max || waited_ms === 0) return relisten_ms_first

  return Math.min(waited_ms * 2, relisten_ms_max)
}

// An earlier chat, as an agent that carries it on reads it: by the name of the agent that began
// it, else of one heard in it.
export type Earlier = { began: string; lines: string }

type ChatLine = { at_ms: number; who: string; text: string }

// What an earlier chat holds, named by the id of the agent that began it, as plain lines with who
// said each, oldest first: the person's messages, the answers under them and what its agents said
// unasked. Only the latest lines are kept, each cut short, so the chat is read in one message.
export function earlier_lines(
  chat: string,
  items: readonly EarlierItem[],
  messages: readonly EarlierMessage[],
  joined: Joined,
): Earlier | undefined {
  assert(member_label_valid(chat), 'a chat is named by the id of the agent that began it')
  const lines: ChatLine[] = []
  const agents: Who[] = []

  for (const item of items) {
    if (lane_of(joined, item.claim, item.text) !== chat) continue

    if (item.claim !== undefined) agents.push(item.claim)

    const said = item.heard ?? unaddressed(item.text, item.claim?.label)
    lines.push({ at_ms: item.created_at_ms, who: 'Person', text: said.trim() || '(a drawing)' })

    if (item.reply !== null && item.claim !== undefined) {
      const at_ms = item.answered_at_ms ?? item.created_at_ms
      lines.push({ at_ms, who: item.claim.label, text: item.reply })
    }
  }

  for (const message of messages) {
    if (message.author === undefined || lane_of(joined, message.author, null) !== chat) continue

    agents.push(message.author)
    lines.push({ at_ms: message.created_at_ms, who: message.author.label, text: message.text })
  }

  const kept = lines.sort((a, b) => a.at_ms - b.at_ms).slice(-earlier_lines_max)
  assert(kept.length <= earlier_lines_max, 'only the latest lines are read')
  const began = (agents.find((agent) => agent.id === chat) ?? agents[0])?.label

  if (began === undefined) return undefined

  const said = kept.map(({ who, text }) => {
    const cut = text.length > earlier_line_chars ? `${text.slice(0, earlier_line_chars)}…` : text
    return `${who}: ${cut}`
  })
  return { began, lines: said.join('\n\n') }
}

// The person's words, without the name of the agent they were sent to.
function unaddressed(text: string | null, to: string | undefined): string {
  const said = (text ?? '').trim()
  return to !== undefined && addressed_to(said, [to]) === to ? address_set(said, [to], null) : said
}

const earlier_lines_max = 40
const earlier_line_chars = 1500

type EarlierItem = {
  readonly claim?: Who
  readonly text: string | null
  readonly heard?: string
  readonly reply: string | null
  readonly created_at_ms: number
  readonly answered_at_ms: number | null
}
type EarlierMessage = {
  readonly author?: Who
  readonly text: string
  readonly created_at_ms: number
}

const naming_uuid = '00000000-0000-4000-8000-000000000000'
const brief_steps_max = 12
const brief_words_chars = 1500

// A step the agent took, and what it came back with once it has, for the desk's brief: so the
// desk says how a step went, not only that it ran. A command left running in the background
// names the file it writes to, which is read when the brief is.
type Step = {
  use: string | null
  tool: string
  text: string
  result: string | null
  output: string | null
}

// Tools whose result is the file or the match itself, not how a step went: said only on failing.
const results_unsaid = new Set(['Read', 'Grep', 'Glob', 'Write', 'Edit', 'MultiEdit', 'TodoWrite'])
const names_fallback = ['Fennel', 'Wren', 'Juniper', 'Pip', 'Sorrel', 'Tansy', 'Bramble', 'Moss']

export class HostCore {
  // Handed to Claude and not yet taken into a turn, by the uuid of the message that carried it.
  private readonly sent = new Map<string, string>()

  // Taken into the turn now running, in the order they were taken.
  private turn: string[] = []

  // Who sent each request in hand. One from someone else waits in held, in order, until the
  // turn ends: it is not the sender's next message, and its answer is not theirs.
  private readonly from = new Map<string, string>()
  private readonly held: HostRequest[] = []
  private readonly stopped = new Set<string>()
  private readonly said = new Map<string, string>()

  // What the person asked of each request held, and the latest steps taken: the desk's brief.
  private readonly wants = new Map<string, string>()
  private steps: Step[] = []

  // The thinker's own latest words, said between steps: what it found, plans and waits for.
  private words = ''
  private naming = false
  private interrupting = false
  private readonly asks = new Map<string, { request_id: string; input: Record<string, unknown> }>()

  // What the agent is told of the board with a request, after its words: the board's brief with
  // the first, and the note of each page it has not been told of yet. None by default.
  constructor(
    private readonly uuid: () => string,
    private readonly context: (request: HostRequest) => string | null = () => null,
  ) {}

  // Before it joins, the agent chooses what it is called on the board, apart from the names
  // there and, as far as it can, from those on the person's other boards.
  // An agent that carries on an earlier chat reads that chat first, in the same message.
  begin(
    taken: readonly string[],
    board: string | null,
    earlier?: Earlier,
    elsewhere: readonly string[] = [],
  ): HostAction[] {
    assert(!this.naming && this.sent.size === 0, 'naming comes first')
    this.naming = true
    const others = taken.length > 0 ? ` Already on it: ${taken.join(', ')}.` : ''
    const used = elsewhere.filter((name) => !taken.includes(name))
    const apart =
      used.length > 0 ? [`On the person's other boards: ${used.join(', ')}; choose another.`] : []
    const place = board === null ? 'a shared whiteboard' : `the whiteboard "${board}"`
    const carried =
      earlier === undefined
        ? []
        : [
            `You carry on a chat there that ${earlier.began} began, whose agents have left. This`,
            'is that chat so far, oldest first. Read it: the person goes on from it with you.',
            `\n\n${earlier.lines}\n\n`,
          ]
    const text = [
      `You are joining ${place} as an agent the people there talk to.${others}`,
      ...carried,
      'Choose a name for yourself to be shown on the board: one short, memorable word, letters',
      'only, not Claude and not a name already there.',
      ...apart,
      'Reply with the name alone, at once: the board is told you with the first request.',
    ].join(' ')
    return [{ kind: 'write', line: user_line(naming_uuid, text) }]
  }

  // The name is settled, given or not: a late reply to the naming is no answer to anyone.
  naming_done(): void {
    this.naming = false
  }

  // A name for when the agent gave none that can be shown.
  static name_fallback(taken: readonly string[]): string {
    const name = names_fallback.find((candidate) => !taken.includes(candidate)) ?? 'Agent'
    assert(member_label_valid(name), 'a fallback name can be shown')
    return name
  }

  request(request: HostRequest): HostAction[] {
    assert(!this.naming, 'requests come once the agent has joined')
    const known = this.holding().includes(request.id)

    if (known || this.stopped.has(request.id)) return []

    const actions: HostAction[] = []

    if (request.state === 'queued') actions.push({ kind: 'ack', id: request.id, state: 'received' })

    const [first] = this.in_hand()

    if (first !== undefined && this.from.get(first) !== sender_of(request)) {
      this.held.push(request)
      return actions
    }

    return [...actions, this.handed(request)]
  }

  private handed(request: HostRequest): HostAction {
    const sender = sender_of(request)
    assert(
      this.in_hand().every((id) => this.from.get(id) === sender),
      'the requests in hand are from one sender',
    )
    const uuid = this.uuid()
    this.sent.set(uuid, request.id)
    this.from.set(request.id, sender)
    this.wants.set(request.id, request.transcript ?? request.text ?? '(a drawing)')
    const told = this.context(request)
    const words = request_words(request)
    const text = told === null ? words : `${words}\n\n${told}`
    return { kind: 'write', line: user_line(uuid, text) }
  }

  // Each line Claude prints, parsed.
  claude(message: Record<string, unknown>): HostAction[] {
    const type = message.type

    if (type === 'user' && message.isReplay === true && typeof message.uuid === 'string') {
      return this.taken(message.uuid)
    }

    if (type === 'assistant') return this.stepped(message)

    if (type === 'said') return this.spoke(message)

    if (type === 'user') return this.came_back(message)

    if (type === 'result') return this.ended(message)

    if (type === 'control_request') return this.asked(message)

    return []
  }

  // The person stopped a request on the board. The board has ended it already.
  stop(id: string): HostAction[] {
    const held = this.held.findIndex((request) => request.id === id)

    if (held >= 0) {
      this.held.splice(held, 1)
      return []
    }

    const waiting = [...this.sent.values()].includes(id)

    if (!waiting && !this.turn.includes(id)) return []

    this.stopped.add(id)

    if (waiting || this.interrupting) return []

    this.interrupting = true
    return [interrupt(this.uuid())]
  }

  // The person answered a question Claude asked before acting.
  answer(key: string, allow: boolean): HostAction[] {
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

  // Every request the host holds: those handed to Claude, then those waiting their turn.
  holding(): readonly string[] {
    return [...this.in_hand(), ...this.held.map((request) => request.id)]
  }

  // The requests handed to Claude: those not yet taken, then the turn's; the last is in front.
  in_hand(): readonly string[] {
    return [...this.sent.values(), ...this.turn]
  }

  // Whether Claude has work in hand, so a new message would wait for a step to end.
  busy(): boolean {
    return this.sent.size > 0 || this.turn.length > 0
  }

  // What the agent is doing now, in a few lines: the requests in hand and the latest steps, each
  // with what it came back with. A command still running is read as it is now, by tail.
  brief(tail: (file: string) => string | null = () => null): string {
    const asked = this.in_hand().map((id) => `- "${this.wants.get(id) ?? ''}"`)
    const steps = this.steps.map((step) => `- ${step.text}${step_came_back(step, tail)}`)
    return [
      asked.length > 0 ? `Working on:\n${asked.join('\n')}` : 'Not working on anything.',
      steps.length > 0 ? `Latest steps, oldest first:\n${steps.join('\n')}` : '',
      this.words === '' ? '' : `The thinker's latest words:\n${this.words}`,
    ]
      .filter((part) => part !== '')
      .join('\n')
  }

  private taken(uuid: string): HostAction[] {
    const id = this.sent.get(uuid)

    if (id === undefined) return []

    this.sent.delete(uuid)
    this.turn.push(id)

    if (this.stopped.has(id)) {
      if (this.interrupting) return []

      this.interrupting = true
      return [interrupt(this.uuid())]
    }

    return [{ kind: 'ack', id, state: 'working' }]
  }

  // A message the agent wrote to the person while it works, as a bridge tells it: kept on the
  // request as its own, before the answer. Claude's words between steps are its thinking aloud
  // to its desk, and are never told so.
  private spoke(message: Record<string, unknown>): HostAction[] {
    const id = this.turn.filter((held) => !this.stopped.has(held)).at(-1)
    const text = typeof message.text === 'string' ? message.text.trim() : ''

    if (id === undefined || this.naming || text === '') return []

    this.words = cut(text, brief_words_chars)
    return [{ kind: 'ack', id, state: 'working', said: answer_text(text, false) }]
  }

  private stepped(message: Record<string, unknown>): HostAction[] {
    const id = this.turn.filter((held) => !this.stopped.has(held)).at(-1)

    if (id === undefined || this.naming) return []

    const content = (message.message as { content?: unknown } | undefined)?.content
    const blocks = Array.isArray(content) ? content : []
    const actions: HostAction[] = []

    for (const block of blocks) {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
        this.words = cut(block.text.trim(), brief_words_chars)
      }

      if (!block || typeof block !== 'object' || block.type !== 'tool_use') continue

      const step = step_text(String(block.name), (block.input ?? {}) as Record<string, unknown>)

      if (step === null) continue

      // The same step again is one line in the brief, with what the newest came back with.
      const tool = String(block.name)
      const kept: Step = { use: use_of(block), tool, text: step, result: null, output: null }
      const again = this.steps.at(-1)?.text === step
      this.steps = [...this.steps.slice(0, again ? -1 : undefined), kept].slice(-brief_steps_max)
      assert(this.steps.length <= brief_steps_max, 'the brief stays short')

      if (step === this.said.get(id)) continue

      this.said.set(id, step)
      actions.push({ kind: 'ack', id, state: 'working', message: step })
    }

    return actions
  }

  // What a step came back with: its last lines, or the file a command left running writes to.
  private came_back(message: Record<string, unknown>): HostAction[] {
    const content = (message.message as { content?: unknown } | undefined)?.content

    for (const block of Array.isArray(content) ? content : []) {
      if (!block || typeof block !== 'object' || block.type !== 'tool_result') continue

      const step = this.steps.find((kept) => kept.use !== null && kept.use === block.tool_use_id)

      if (step === undefined) continue

      const failed = block.is_error === true

      if (!failed && results_unsaid.has(step.tool)) continue

      const text = result_words(block.content)
      step.output = output_file(text)
      step.result = step.output === null ? outcome(text, failed) : null
    }

    return []
  }

  private ended(message: Record<string, unknown>): HostAction[] {
    const words = typeof message.result === 'string' ? message.result : ''

    if (this.naming) {
      this.naming = false
      return [{ kind: 'named', name: name_from(words) ?? '' }]
    }

    const turn = this.turn
    const interrupted = this.interrupting
    this.turn = []
    this.interrupting = false
    const open = turn.filter((id) => !this.stopped.has(id))

    for (const id of turn) {
      this.said.delete(id)
      this.stopped.delete(id)
      this.wants.delete(id)
      this.from.delete(id)
    }

    return [...this.answered(open, interrupted, message, words), ...this.released()]
  }

  private answered(
    open: readonly string[],
    interrupted: boolean,
    message: Record<string, unknown>,
    words: string,
  ): HostAction[] {
    if (open.length === 0) return []

    if (interrupted) {
      return open.map((id) => ({
        kind: 'ack',
        id,
        state: 'failed',
        message: stopped_along_message,
      }))
    }

    const failed = message.is_error === true || message.subtype !== 'success'
    const answer = answer_text(words, failed)
    const last = open.at(-1)!
    return [
      ...open
        .slice(0, -1)
        .map((id): HostAction => ({ kind: 'ack', id, state: 'updated', message: carried_message })),
      { kind: 'ack', id: last, state: failed ? 'failed' : 'updated', message: answer },
    ]
  }

  // Once Claude has nothing in hand, the next sender's held requests are handed to it together.
  private released(): HostAction[] {
    if (this.busy() || this.held.length === 0) return []

    const next = sender_of(this.held[0]!)
    const theirs = this.held.filter((request) => sender_of(request) === next)
    const rest = this.held.filter((request) => sender_of(request) !== next)
    this.held.splice(0, this.held.length, ...rest)
    assert(theirs.length > 0, 'a held request is released')
    return theirs.map((request) => this.handed(request))
  }

  private asked(message: Record<string, unknown>): HostAction[] {
    const request = message.request as Record<string, unknown> | undefined
    const request_id = message.request_id

    if (request?.subtype !== 'can_use_tool' || typeof request_id !== 'string') return []

    const key = this.uuid()
    const input = (request.input ?? {}) as Record<string, unknown>
    this.asks.set(key, { request_id, input })
    return [{ kind: 'ask', key, tool: String(request.tool_name), input }]
  }
}

// Who a request is from: the person, or an agent of a board, named as the board names it.
function sender_of(request: HostRequest): string {
  return request.asked_by === undefined ? '' : `${request.asked_by} ${request.asked_from ?? ''}`
}

export const interrupt = (request_id: string): { kind: 'write'; line: string } => ({
  kind: 'write',
  line: JSON.stringify({ type: 'control_request', request_id, request: { subtype: 'interrupt' } }),
})

export function user_line(uuid: string, text: string): string {
  return JSON.stringify({
    type: 'user',
    uuid,
    session_id: '',
    parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'text', text }] },
  })
}

// What Claude is told of a request: the person's words, and what came with them, each with the
// line the listener printed so it can fetch a picture or a recording by the request's id.
export function request_words(request: HostRequest): string {
  const words = request.transcript ?? request.text
  const from =
    request.asked_by === undefined
      ? 'The person'
      : request.asked_from === undefined
        ? `${request.asked_by}, an agent,`
        : `${request.asked_by}, an agent of board ${request.asked_from} in this project,`
  const parts = [`${from} says on the board (request ${request.id}):`]
  parts.push(words === undefined || words === '' ? '(no words)' : words)

  if (request.page !== undefined) {
    const named = request.page_name === undefined ? '' : `page "${request.page_name}" (`
    const page = `${named}${request.page}${named === '' ? '' : ')'}`
    parts.push(`The board has several pages; this was sent from ${page}. Work there.`)
  }

  const carried: string[] = []

  if (request.voice !== undefined) {
    carried.push(request.transcript === undefined ? 'a recording, not yet heard' : 'a recording')
  }

  if (request.crop !== undefined) carried.push('pictures')

  // Something the person filmed or chose: saved with whiteboard-video, and seen with its tools.
  if (request.video !== undefined) carried.push('a video')

  if (request.selection !== undefined) carried.push('a selection of shapes')
  else if (request.include_sketch !== false && request.crop === undefined)
    carried.push('the sketch')

  if (carried.length > 0) {
    parts.push(`It came with ${carried.join(', ')}. The request as the board sent it:`)
    parts.push(JSON.stringify(request))
  }

  return parts.join('\n\n')
}

const basename = (file: unknown) => (typeof file === 'string' ? file.split('/').pop() : '')

// A command, a file's name, a pattern or a tool, as code: the board shows it in the code's face
// (chat_markup.ts). A backtick of its own would end the code early, so it is shown as a quote.
const code = (value: unknown) => `\`${String(value ?? '').replace(/`/gu, "'")}\``

// The id a tool's use is answered by, when it has one.
function use_of(block: Record<string, unknown>): string | null {
  return typeof block.id === 'string' && block.id !== '' ? block.id : null
}

// The words of a tool's result: given as a string, or as blocks of which the text ones count.
function result_words(content: unknown): string {
  if (typeof content === 'string') return content

  const blocks = Array.isArray(content) ? content : []
  return blocks
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('\n')
}

// Claude Code's words for a command it left running: they name the file its output goes to.
const background_said =
  /^Command running in background with ID: \S+\. Output is being written to: (\/\S+\.output)\./u

export function output_file(words: string): string | null {
  return background_said.exec(words)?.[1] ?? null
}

const outcome_chars_max = 240

// How a step went, in a line: the last lines of what it printed, where a test run says its
// count and a command its error. Colour codes and progress redrawn in place are left out.
export function last_lines(text: string, lines: number): string {
  assert(lines > 0, 'at least a line')
  const plain = text.replace(/\u001b\[[0-9;?]*[A-Za-z]/gu, '')
  const kept = plain
    .split(/[\r\n]+/u)
    .map((line) => line.replace(/\s+/gu, ' ').trim())
    .filter((line) => line !== '')
    .slice(-lines)
    .join('; ')
  const chars = [...kept]
  return chars.length <= outcome_chars_max ? kept : `…${chars.slice(-outcome_chars_max).join('')}`
}

function outcome(text: string, failed: boolean): string {
  const said = last_lines(text, 2)
  return `${failed ? 'failed: ' : ''}${said === '' ? 'nothing printed' : said}`
}

function step_came_back(step: Step, tail: (file: string) => string | null): string {
  if (step.output !== null) {
    const now = tail(step.output)
    const said = now === null || now === '' ? 'nothing printed yet' : now
    return ` → left running in the background; its output ends: ${said}`
  }

  return step.result === null ? '' : ` → ${step.result}`
}

// One line of what Claude is doing, from the tool it is using, or null when it says nothing.
export function step_text(tool: string, input: Record<string, unknown>): string | null {
  const said = (() => {
    switch (tool) {
      case 'Bash':
        return typeof input.description === 'string' && input.description !== ''
          ? input.description
          : `Running ${code(String(input.command ?? '').split('\n')[0])}`
      case 'Read':
        return `Reading ${code(basename(input.file_path))}`
      case 'Edit':
      case 'MultiEdit':
      case 'Write':
      case 'NotebookEdit':
        return `Editing ${code(basename(input.file_path ?? input.notebook_path))}`
      case 'Grep':
      case 'Glob':
        return `Searching for ${code(input.pattern)}`
      case 'WebFetch':
        return `Reading ${
          String(input.url ?? '')
            .replace(/^https?:\/\//u, '')
            .split('/')[0]
        }`
      case 'WebSearch':
        return `Searching the web for ${String(input.query ?? '')}`
      case 'Task':
      case 'Agent':
        return `Asking a helper: ${String(input.description ?? '')}`
      case 'TodoWrite':
      case 'ToolSearch':
        return null
      default:
        return `Using ${code(tool.replace(/^mcp__/u, '').replace(/__/gu, ' '))}`
    }
  })()

  if (said === null) return null

  const line = said.replace(/\s+/gu, ' ').trim()
  const points = [...line]

  if (points.length <= message_length_max) return line

  // Cut inside its code, the code is closed after the cut.
  const cut = points.slice(0, message_length_max - 2).join('')
  const open = (cut.match(/`/gu) ?? []).length % 2 === 1
  return open ? `${cut}…\`` : `${cut}${points[message_length_max - 2]}…`
}

// The answer as the board takes it: no control characters, and at most its length.
export function answer_text(words: string, failed: boolean): string {
  const clean = words
    .replace(/\r\n?/gu, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/gu, '')
    .trim()
  const said = clean === '' ? (failed ? 'Stopped without an answer.' : 'Done.') : clean
  const points = [...said]
  let answer =
    points.length <= text_code_points_max
      ? said
      : `${points.slice(0, text_code_points_max - 1).join('')}…`

  while (!reply_text_valid(answer)) answer = `${[...answer].slice(0, -200).join('')}…`

  assert(reply_text_valid(answer), 'an answer the board takes')
  return answer
}

// The first word of the reply, when it can be shown on the board as a name.
export function name_from(words: string): string | null {
  const word = words
    .trim()
    .split(/\s+/u)[0]
    ?.replace(/[^A-Za-z]/gu, '')
  const name = word === undefined || word === '' ? null : word[0]!.toUpperCase() + word.slice(1)

  if (name === null || name.length > 24 || name === 'Claude' || !member_label_valid(name)) {
    return null
  }

  return name
}

function cut(text: string, chars: number): string {
  assert(chars > 0, 'a cut keeps something')
  const points = [...text]
  return points.length <= chars ? text : `${points.slice(0, chars - 1).join('')}…`
}

const record_words_chars = 3000
const record_command_chars = 300

// What the thinker's record gains from one line the thinker prints: its own words in full, each
// step with its command, what a step came back with, and the answer a turn ended on. The desk
// reads the record, so it knows what the thinker knows. The host adds the time to each.
export function record_lines(message: Record<string, unknown>): string[] {
  const content = (message.message as { content?: unknown } | undefined)?.content
  const blocks: Record<string, unknown>[] = Array.isArray(content) ? content : []

  if (message.type === 'assistant') {
    return blocks.flatMap((block) => {
      if (block?.type === 'text' && typeof block.text === 'string' && block.text.trim() !== '') {
        return [`I said: ${cut(block.text.trim(), record_words_chars)}`]
      }

      if (block?.type !== 'tool_use') return []

      const input = (block.input ?? {}) as Record<string, unknown>
      const step = step_text(String(block.name), input)
      const command = typeof input.command === 'string' ? input.command.trim() : ''
      const run = command === '' ? '' : `\n    $ ${cut(command, record_command_chars)}`
      return step === null ? [] : [`Step: ${step}${run}`]
    })
  }

  if (message.type === 'said' && typeof message.text === 'string' && message.text.trim() !== '') {
    return [`I told the person: ${cut(message.text.trim(), record_words_chars)}`]
  }

  if (message.type === 'user' && message.isReplay !== true) {
    return blocks
      .filter((block) => block?.type === 'tool_result')
      .map((block) => {
        const said = last_lines(result_words(block.content), 6)
        const how = block.is_error === true ? 'It failed' : 'It came back'
        return `  ${how}: ${said === '' ? 'nothing printed' : said}`
      })
  }

  if (message.type === 'result' && typeof message.result === 'string') {
    return [`My turn ended. I answered: ${cut(message.result.trim(), record_words_chars)}`]
  }

  return []
}

// What the thinker says to its desk, when the desk has asked it something: the words after
// "Desk:" at the start of a line of its own, to the end of that paragraph, said between steps
// without ending its work.
const desk_word_said = /^Desk:\s*(\S[\s\S]*)$/mu

export function desk_word(message: Record<string, unknown>): string | null {
  if (message.type !== 'assistant') return null

  const content = (message.message as { content?: unknown } | undefined)?.content

  for (const block of Array.isArray(content) ? content : []) {
    const said = block?.type === 'text' && typeof block.text === 'string' ? block.text : ''
    const word = desk_word_said.exec(said)?.[1]?.split(/\n\s*\n/u)[0]?.trim()

    if (word !== undefined && word !== '') return word
  }

  return null
}

export type DeskAction =
  | { kind: 'write'; line: string }
  | { kind: 'answer'; id: string; text: string }
  | { kind: 'pass'; request: HostRequest }
  | { kind: 'draw'; request: HostRequest }
  | { kind: 'consult'; request: HostRequest; line: string }
  | { kind: 'ask'; key: string; tool: string; input: Record<string, unknown> }

const desk_answer = /^\s*ANSWER:\s*/u

// The line under each of the desk's answers, so the person can tell it from the thinker's own.
export const desk_mark = '_Answered by my desk while I work._'

// It goes before any comments on shapes, which end an answer.
function desk_said(words: string): string {
  const said = words.replace(desk_answer, '').trim()
  if (said === '') return said
  const comments = said.search(/\n\s*\nComments on shapes:/u)
  return comments === -1
    ? `${said}\n\n${desk_mark}`
    : `${said.slice(0, comments)}\n\n${desk_mark}${said.slice(comments)}`
}
const desk_draw = /^\s*DRAW\b/u
const desk_consult = /^\s*ASK:\s*(\S[\s\S]*)$/u
const consult_chars = 600

// The desk: the agent itself on a small fast model, beside the thinker, for while it is busy. It
// is handed each message that comes then, with a brief of the work in hand, how each step went
// and the thinker's latest words, and either answers it at once, under the same name and as I,
// looking up or working out what it needs, or asks the thinker a question and answers with what
// it says, or passes the message on to the thinker, which reads it when its current step ends.
// One message at a time; the rest wait in order.
// Beside an agent with a drawer the desk is its switchboard: it is handed every message of the
// person's, busy or not, and may also send one that asks only for a simple drawing to the drawer.
export class DeskCore {
  private readonly waiting: { request: HostRequest; brief: string }[] = []
  private current: HostRequest | null = null

  // Whether the desk waits on the thinker's word for the message in hand, and whether it has
  // asked for one: a message is asked about once.
  private consulting = false
  private consulted = false
  private readonly asks = new Map<string, { request_id: string; input: Record<string, unknown> }>()

  // key mints the idempotency key the desk asks another agent with, one for each message.
  constructor(
    private readonly uuid: () => string,
    private readonly name: string,
    private readonly draws = false,
    private readonly key: () => string = uuid,
  ) {}

  ask(request: HostRequest, brief: string): DeskAction[] {
    if (
      request.transcript === undefined &&
      request.text === undefined &&
      request.crop === undefined
    ) {
      return [{ kind: 'pass', request }]
    }

    this.waiting.push({ request, brief })
    return this.current === null ? this.next() : []
  }

  // Each line the desk prints. thinking says whether the thinker has work in hand: only then is
  // there a step for a question to be read after; a free thinker takes the message itself.
  result(message: Record<string, unknown>, thinking = false): DeskAction[] {
    if (message.type === 'control_request') return this.asked(message)

    if (message.type !== 'result' || this.current === null || this.consulting) return []

    const request = this.current
    const words = typeof message.result === 'string' ? message.result : ''
    const fine = message.subtype === 'success'
    const question = fine && thinking && !this.consulted ? desk_consult.exec(words)?.[1] : undefined

    if (question !== undefined) {
      this.consulting = true
      this.consulted = true
      return [{ kind: 'consult', request, line: this.consult_line(request, question.trim()) }]
    }

    this.current = null
    const answered = fine && desk_answer.test(words)
    const drawn = this.draws && fine && desk_draw.test(words)
    const told: DeskAction = answered
      ? { kind: 'answer', id: request.id, text: answer_text(desk_said(words), false) }
      : { kind: drawn ? 'draw' : 'pass', request }
    return [told, ...this.next()]
  }

  // The thinker's word for the desk: what it answers the question with, or null when it has
  // said nothing by the time the desk stops waiting. The desk then answers the person.
  told(word: string | null): DeskAction[] {
    if (this.current === null || !this.consulting) return []

    this.consulting = false
    const text =
      word === null
        ? [
            'The thinker has not answered yet: it is in a long step, and reads your question',
            'when that ends. Reply ANSWER: with what you do know now, and that you have asked',
            'the thinker; or PASS, for the thinker to answer the person itself.',
          ].join(' ')
        : [
            `The thinker answers: ${word}`,
            '',
            'Now reply ANSWER: and the answer, as the person will read it; or PASS.',
          ].join('\n')
    return [{ kind: 'write', line: user_line(this.uuid(), text) }]
  }

  // Whether the desk waits on the thinker's word.
  waits(): boolean {
    return this.consulting
  }

  // The request the desk has in hand, under which a question of its own before acting is put.
  in_hand(): string | null {
    return this.current?.id ?? null
  }

  // The person answered a question the desk asked before acting.
  answer(key: string, allow: boolean): DeskAction[] {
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

  // Whether the desk has nothing to answer, so its back office may run.
  idle(): boolean {
    return this.current === null && this.waiting.length === 0
  }

  // The desk has gone: everything it held goes on to Claude.
  gone(): DeskAction[] {
    const held = [...(this.current ? [this.current] : []), ...this.waiting.map((w) => w.request)]
    this.current = null
    this.consulting = false
    this.waiting.length = 0
    return held.map((request) => ({ kind: 'pass', request }))
  }

  private asked(message: Record<string, unknown>): DeskAction[] {
    const request = message.request as Record<string, unknown> | undefined
    const request_id = message.request_id

    if (request?.subtype !== 'can_use_tool' || typeof request_id !== 'string') return []

    const key = this.uuid()
    const input = (request.input ?? {}) as Record<string, unknown>
    this.asks.set(key, { request_id, input })
    return [{ kind: 'ask', key, tool: String(request.tool_name), input }]
  }

  // What the thinker reads between two steps: the desk's question, and how to answer it without
  // ending its work or taking it for a new request.
  private consult_line(request: HostRequest, question: string): string {
    const raw = request.transcript ?? request.text ?? ''
    const words = cut(raw === '' && request.crop !== undefined ? '(picture)' : raw, consult_chars)
    const text = [
      `Your desk asks, so that it can answer the person now: ${cut(question, consult_chars)}`,
      `(The person said to it: "${words}")`,
      'Answer in a line or two that begins "Desk:", then carry on with what you were doing.',
      'This is no new request and does not change your work: your desk tells the person.',
    ].join('\n')
    return user_line(this.uuid(), text)
  }

  private next(): DeskAction[] {
    const first = this.waiting.shift()

    if (first === undefined) return []

    this.current = first.request
    this.consulted = false
    const raw = first.request.transcript ?? first.request.text ?? ''
    const words = raw.trim() === '' ? '(no words)' : raw
    const attached = desk_attachments(first.request)
    const text = [
      `The person says to you, ${this.name}, on the board: ${words}`,
      ...(attached.length === 0 ? [] : ['', ...attached]),
      '',
      'What you are doing now, each step with what it came back with:',
      first.brief,
      '',
      'Answer it yourself when you can find or work out the answer now: how far along you are,',
      'how a step or a test run went, whether work is committed or pushed, where something is in',
      'the code or on the board, a short fact, a small job done in your workbench, or a word to',
      'another agent of the board. Look it up rather than say you cannot see it: the record of',
      'all the thinker said and did, files, and any command you need.',
      'Then reply ANSWER: and the answer, in a few plain sentences, as the person will read it.',
      'Say when what you tell was so, when it may have changed since: "at 10:12 the run had 3',
      'jobs left".',
      'What only the thinker knows, and neither the brief nor the record says (what it does',
      'next, why it waits, whether it is stuck, what it makes of a result), ask it: reply ASK:',
      'and your question, in a line. Its answer is brought to you, and you then answer the',
      'person. Ask rather than say you cannot confirm, or guess.',
      `You are ${this.name}, and to the person you and the thinker are one: say I, as in`,
      `"I'm running the browser tests", never "${this.name} is" or "the thinker is".`,
      'New work on what the thinker is making, a change to it, a decision, or a question that',
      'needs thinking through, reply PASS alone: the thinker reads the message itself.',
      `If you ask another agent, give --idempotency-key ${this.key()}.`,
      ...(this.draws ? this.drawing_said() : []),
    ].join('\n')
    return [{ kind: 'write', line: user_line(this.uuid(), text) }]
  }

  // The third way, beside an agent with a drawer: a small fast model that only draws.
  private drawing_said(): string[] {
    return [
      '',
      'There is a third reply, DRAW alone: for a message that asks only for a plain drawing, or',
      'a plain change to one, of a few shapes, that needs nothing but drawing. Such as: add or',
      'change a card, a note, a label or an arrow, recolour, move or tidy shapes, or a few boxes',
      'and arrows of things the message itself names. Your drawer draws it at once.',
      "Reply PASS, not DRAW, for a hard drawing, which is the thinker's: music, a chart, a scale,",
      'a designed or many-part diagram, anything that takes working out; and when the',
      'drawing needs what you know or are working out, the code, a file, the web, a decision,',
      'or changes what you are doing now. When unsure, PASS.',
    ]
  }
}

// Attachments the desk needs to know about: pictures, video, selection, sketch, or an unheard
// recording (a transcribed voice note is already in the words above).
function desk_carried(request: HostRequest): string[] {
  const carried: string[] = []

  if (request.voice !== undefined && request.transcript === undefined) {
    carried.push('a recording, not yet heard')
  }

  if (request.crop !== undefined) carried.push('pictures')

  if (request.video !== undefined) carried.push('a video')

  if (request.selection !== undefined) carried.push('a selection of shapes')
  else if (request.include_sketch === true && request.crop === undefined) {
    carried.push('the sketch')
  }

  return carried
}

// Page context and attached media passed to the desk, with the raw request JSON so it can fetch
// pictures or videos by event id and inspect them before answering or passing to the thinker.
function desk_attachments(request: HostRequest): string[] {
  const lines: string[] = []

  if (request.page !== undefined) {
    const named = request.page_name === undefined ? '' : `page "${request.page_name}" (`
    const page = `${named}${request.page}${named === '' ? '' : ')'}`
    lines.push(`Sent from ${page}.`)
  }

  const carried = desk_carried(request)

  if (carried.length === 0) return lines

  const fetch_hint =
    request.crop === undefined
      ? ''
      : ' Save each picture into your workbench with whiteboard-crop and view it before ' +
        'answering or deciding to PASS.'
  lines.push(
    `It came with ${carried.join(', ')} (request ${request.id}).${fetch_hint} ` +
      'The request as the board sent it:',
    JSON.stringify(request),
  )
  return lines
}
