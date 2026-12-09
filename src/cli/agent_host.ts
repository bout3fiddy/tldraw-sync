// `tldraw-sync agent-host`: runs one agent for one board, from joining to leaving. It starts
// Claude Code, or Codex for ChatGPT, as the person set it up (agents.toml), lets it choose its
// name, joins the board under that name, and from then on passes the person's requests in and
// its work and answers out, through the same join, listen and ack as any agent that joins from a
// terminal. While the agent is busy, a desk (a small fast model) answers quick questions at once.
// Stop on the board interrupts the agent; End, which revokes the member, ends it and the host.

import { spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { assert } from '../shared/assert'
import { member_label_valid, member_valid, type BoardMember } from '../shared/board_member'
import type { ChatResponse } from '../shared/board_chat'
import { board_query } from '../shared/board_session'
import { generation_headers } from '../shared/generation'
import { type Binding, whiteboard_path, whiteboard_protocol } from '../shared/whiteboard'
import {
  agent_folder,
  agent_speaks,
  agents_config_path,
  agents_read,
  claude_argv,
  codex_argv,
  codex_desk_thread,
  codex_thread,
  desk_argv,
  type AgentConfig,
} from '../server/agents_config'
import { model_pattern } from '../shared/agent_models'
import { CodexBridge, commands_begun, interrupting, type CodexThread } from './codex_bridge'
import {
  DeskCore,
  HostCore,
  earlier_lines,
  type Earlier,
  type DeskAction,
  type HostAction,
  type HostRequest,
  type ListenerGone,
  relisten_after,
} from './agent_host_core'
import { api_request, board_find } from './board_client'
import { cli_entry, data_directory } from './board_process'
import type { Options } from './commands'
import { membership_command } from './whiteboard_members'
import { binding_read } from './whiteboard_file'
import { binding_headers, machine_headers } from './whiteboard_scope'
import { run_sync, sleep } from '../runtime/runtime'

const naming_wait_ms = 45_000
const said_tail_chars = 400
const ack_tries = 3
const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const

type Ack = Extract<HostAction, { kind: 'ack' }>
type Ask = Extract<HostAction, { kind: 'ask' }>

const host_system = (binding_file: string, folder: string) =>
  [
    'You are an agent on a tldraw-sync whiteboard, run by its host. People talk to you from the',
    'board, mostly from an iPad, by typing, speaking or drawing; each of their messages reaches',
    'you as a user message that names its request id.',
    'The host shows the board what you are doing from your tool calls, and posts your final',
    'reply of each turn as your answer under the request: so do not run whiteboard-ack, and end',
    'each turn with the answer itself, short and plain, as the person will read it on a screen.',
    'A message that arrives while you work is the person steering: take it into account.',
    `Your board binding is ${binding_file}. For words alone you need nothing more. When a`,
    'request needs the board itself (its sketch, pictures, a recording, or a change to the',
    'drawing), everything you need is in the command line: run `tldraw-sync',
    'whiteboard-directives --binding <file>` once, and `tldraw-sync <command> --help`.',
    `You work in ${folder}.`,
  ].join(' ')

const desk_system =
  'You are the front desk of an agent on a shared whiteboard: you answer quick questions at once ' +
  'while the agent works, and pass everything else on. You never do the work yourself.'

// The membership command's options, for the fields a join or a revoke reads.
const membership_options = (fields: Record<string, string>): Options => ({
  port: null,
  no_open: true,
  out: null,
  file: null,
  session: null,
  name: null,
  terminal: false,
  ...fields,
})

export async function agent_host_main(args: string[]): Promise<number> {
  let values: { session?: string; agent?: string; chat?: string; model?: string }

  try {
    const options = {
      session: { type: 'string' },
      agent: { type: 'string' },
      chat: { type: 'string' },
      model: { type: 'string' },
    } as const
    values = parseArgs({ args, options }).values
  } catch {
    values = {}
  }

  const { session } = values

  if (session === undefined || !/^[0-9a-f]{16}$/.test(session)) {
    const usage = '--session <board-id> [--agent <name>] [--chat <id>] [--model <name>]'
    return refused(`usage_error: use agent-host ${usage}`)
  }

  // A chat carried on is named by the id of the agent that began it.
  if (values.chat !== undefined && !member_label_valid(values.chat)) {
    return refused('usage_error: name the chat to carry on by the id of the agent that began it')
  }

  // A model chosen on a board, for this start; else the agent's own, or its program's.
  if (values.model !== undefined && !model_pattern.test(values.model)) {
    return refused('usage_error: name the model as its program does, such as fable')
  }

  const agents = agents_read()

  if (!Array.isArray(agents)) return refused(`agents_config: ${agents.error}`)

  const named = agents.find((a) => values.agent === undefined || a.name === values.agent)

  if (named === undefined) return refused(`no_agent: name one in ${agents_config_path()}`)

  const agent = values.model === undefined ? named : { ...named, model: values.model }

  const found = await board_find(data_directory())

  if (found.kind !== 'running') return refused('not_running: start the board first')

  const { port, generation, protocol } = found.status

  if (protocol !== whiteboard_protocol) return refused('daemon_upgrade: restart the board')

  const directory = path.join(data_directory(), 'agents')
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  const host = new AgentHost({ port, generation, session, agent, directory, chat: values.chat })
  return host.run()
}

function refused(line: string): number {
  process.stderr.write(`${line}\n`)
  return 1
}

type Place = {
  port: number
  generation: string | undefined
  session: string
  agent: AgentConfig
  directory: string

  // The earlier chat the agent carries on, by the id of the agent that began it; none for a new
  // chat.
  chat: string | undefined
}

class AgentHost {
  private readonly log_fd: number
  private readonly binding_file: string
  private readonly folder: string
  private readonly core = new HostCore(() => crypto.randomUUID())
  private readonly acks = new Map<string, Promise<void>>()
  private readonly questions = new Map<string, string>()
  private claude: Engine | null = null
  private desk: { engine: Engine; core: DeskCore } | null = null
  private listener: ChildProcess | null = null
  private relisten_waited_ms = 0
  private binding: Binding | null = null
  private named: (name: string) => void = () => {}
  private ending = false

  constructor(private readonly place: Place) {
    const { directory, session } = place
    this.log_fd = fs.openSync(path.join(directory, `${session}-${process.pid}.log`), 'a', 0o600)
    this.binding_file = path.join(directory, `${session}-${crypto.randomUUID()}.binding`)
    this.folder = agent_folder(place.agent)
  }

  private log(line: string) {
    fs.writeSync(this.log_fd, `${new Date().toISOString()} ${line}\n`)
  }

  async run(): Promise<number> {
    const roster = await members(this.place)
    const taken = roster?.members.map((member) => member.label) ?? []
    const title = await board_title(this.place.port, this.place.session)
    const earlier = await earlier_read(this.place, roster?.members ?? [])
    this.claude_start()

    for (const signal of signals) process.on(signal, () => void this.leave_and_end(0, signal))

    const name = await this.name_chosen(taken, title, earlier)
    const joined = await this.join(name, taken)

    if (joined === null) {
      this.end(1, 'could not join')
      return 1
    }

    this.log(`joined as ${joined}`)
    this.desk_start(joined)
    this.listen()
    void chat_watch(
      this.place,
      () => this.ending,
      (items) => this.chat_seen(items),
    )
    return new Promise<number>(() => {})
  }

  private claude_start() {
    const { agent, session } = this.place
    const system = host_system(this.binding_file, this.folder)
    const codex = agent_speaks(agent) === 'codex'
    this.log(`starting ${agent.name} in ${this.folder}`)
    const claude = engine_start({
      argv: codex ? codex_argv(agent) : claude_argv(agent, system),
      thread: codex ? codex_thread(agent, system) : null,
      cwd: this.folder,
      log: (line) => this.log(line),
      log_fd: this.log_fd,
      env: { ...process.env, TLDRAW_SYNC_BOARD: session },
      read: (message) => this.act(this.core.claude(message)),
    })
    this.claude = claude
    claude.process.on('exit', (code) => void this.claude_gone(code))
  }

  private async claude_gone(code: number | null) {
    if (this.ending) return

    this.log(`${this.place.agent.name} exited ${code}`)
    const message = `${this.place.agent.name} stopped working.`

    for (const id of this.core.holding())
      this.ack_queue({ kind: 'ack', id, state: 'failed', message })

    await Promise.all(this.acks.values())
    await this.leave_and_end(1, 'claude exited')
  }

  private async name_chosen(
    taken: readonly string[],
    title: string | null,
    earlier: Earlier | undefined,
  ): Promise<string> {
    const naming = new Promise<string>((resolve) => (this.named = resolve))
    this.act(this.core.begin(taken, title, earlier))
    const timer = setTimeout(() => this.named(''), naming_wait_ms)
    const chosen = await naming
    clearTimeout(timer)
    this.core.naming_done()
    const usable = chosen !== '' && !taken.includes(chosen)
    return usable ? chosen : HostCore.name_fallback(taken)
  }

  private async join(first: string, taken: readonly string[]): Promise<string | null> {
    const { session } = this.place
    let name = first

    for (let attempt = 0; attempt < 3; attempt++) {
      const fields: Record<string, string> = { session, label: name, out: this.binding_file }

      // A chat is carried on by another than the one that began it, so never by its own name.
      if (this.place.chat !== undefined && this.place.chat !== name) fields.chat = this.place.chat

      const joined = await membership_command('join', membership_options(fields))

      if (joined.kind === 'success') {
        this.binding = binding_read(this.binding_file)
        return name
      }

      this.log(`join refused ${joined.code}`)

      if (joined.code !== 'invalid_label') return null

      name = HostCore.name_fallback([...taken, name])
    }

    return null
  }

  private desk_start(name: string) {
    const { agent } = this.place

    if (agent.desk === undefined) return

    const codex = agent_speaks(agent) === 'codex'
    const core = new DeskCore(() => crypto.randomUUID(), name)
    const desk = engine_start({
      argv: codex ? codex_argv(agent) : desk_argv(agent, desk_system),
      thread: codex ? codex_desk_thread(agent, desk_system) : null,
      cwd: this.folder,
      log: (line) => this.log(`desk: ${line}`),
      log_fd: this.log_fd,
      env: process.env,
      read: (message) => this.desk_act(core.result(message)),
    })
    this.desk = { engine: desk, core }
    desk.process.on('exit', (code) => {
      this.log(`desk exited ${code}`)
      this.desk = null
      this.desk_act(core.gone())
    })
  }

  private listen() {
    const transcriber = this.place.agent.transcriber
    const hearing =
      transcriber === undefined ? [] : ['--transcriber', transcriber, '--transcriber-stays']
    const argv = [cli_entry, 'whiteboard-listen', '--binding', this.binding_file, '--jsonl']
    const listener = spawn(process.execPath, [...argv, ...hearing], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const born_ms = Date.now()
    let said = ''
    this.listener = listener
    lines(listener.stdout!, (line) => this.request(line as HostRequest))
    // What it says goes in the log, and the last of it is why it stopped.
    listener.stderr!.on('data', (chunk: Buffer) => {
      fs.writeSync(this.log_fd, chunk)
      said = (said + chunk.toString('utf8')).slice(-said_tail_chars)
    })
    listener.on('close', (code) => {
      const reason = said.trim().split('\n').pop() ?? ''
      this.listener_gone({ code, reason, ran_ms: Date.now() - born_ms })
    })
  }

  private listener_gone(gone: ListenerGone) {
    if (this.ending) return

    const after_ms = relisten_after(gone, this.relisten_waited_ms)
    const why = `listener exited ${gone.code} ${gone.reason}`.trim()

    if (after_ms === null) return this.end(0, `${why}: ended on the board`)

    this.log(`${why}: listening again in ${after_ms} ms`)
    this.listener = null
    this.relisten_waited_ms = after_ms
    setTimeout(() => {
      if (!this.ending) this.listen()
    }, after_ms)
  }

  // A request goes straight to Claude when it is free, and by the desk when it is busy.
  private request(request: HostRequest) {
    if (!this.core.busy() || this.desk === null || this.core.holding().includes(request.id)) {
      return this.act(this.core.request(request))
    }

    if (request.state === 'queued')
      this.ack_queue({ kind: 'ack', id: request.id, state: 'received' })

    this.desk_act(this.desk.core.ask({ ...request, state: 'received' }, this.core.brief()))
  }

  private desk_act(actions: DeskAction[]) {
    for (const action of actions) {
      if (action.kind === 'write') this.desk?.engine.write(action.line)
      else if (action.kind === 'pass') this.act(this.core.request(action.request))
      else this.ack_queue({ kind: 'ack', id: action.id, state: 'updated', message: action.text })
    }
  }

  private act(actions: HostAction[]) {
    for (const action of actions) {
      if (action.kind === 'write') this.write(action.line)
      else if (action.kind === 'named') this.named(action.name)
      else if (action.kind === 'ack') this.ack_queue(action)
      else void this.question_ask(action)
    }
  }

  private write(line: string) {
    this.claude?.write(line)
  }

  // Each request's acknowledgements go in order, one at a time. A refused one is let be: the
  // person stopped the request, or it ended otherwise.
  private ack_queue(action: Ack) {
    const prior = this.acks.get(action.id) ?? Promise.resolve()
    this.acks.set(
      action.id,
      prior.then(() => this.ack_send(action)),
    )
  }

  private async ack_send(action: Ack) {
    const body = { event: action.id, state: action.state, message: action.message }

    for (let attempt = 0; attempt < ack_tries; attempt++) {
      const answer = await this.host_post('ack', body)

      if (answer !== null) {
        if (answer !== 200) this.log(`ack ${action.id} ${action.state} refused ${answer}`)

        return
      }

      await sleep(500 * (attempt + 1))
    }

    this.log(`ack ${action.id} ${action.state} unreachable`)
  }

  // A question before acting is put on the request in hand, for the person to answer there.
  private async question_ask(action: Ask) {
    const event = this.core.in_hand().at(-1)

    if (event === undefined) return this.act(this.core.answer(action.key, false))

    this.questions.set(action.key, event)
    const status = await this.host_post('question', { event, ...question_of(action, this.folder) })

    if (status !== 200) {
      this.log(`question refused ${status}`)
      this.questions.delete(action.key)
      this.act(this.core.answer(action.key, false))
    }
  }

  // The status of one of the host's own requests to the board, or null when it is unreachable.
  private async host_post(action: string, body: object): Promise<number | null> {
    const binding = this.binding

    if (binding === null) return null

    const query = `?protocol=${whiteboard_protocol}&${board_query(this.place.session)}`
    const route = `${whiteboard_path}${action}${query}`
    const answer = await api_request(
      this.place.port,
      route,
      JSON.stringify(body),
      binding_headers(binding),
    )
    return answer.kind === 'answer' ? answer.status : null
  }

  // The board's chat says when the person stops a request or answers a question.
  private chat_seen(items: readonly ChatSeen[]) {
    for (const item of items) {
      if (item.stopped === true && this.core.holding().includes(item.id)) {
        this.act(this.core.stop(item.id))
      }

      const question = item.question

      if (question?.chosen === undefined || this.questions.get(question.key) !== item.id) continue

      this.questions.delete(question.key)
      this.act(this.core.answer(question.key, question.choices[question.chosen] === 'Allow'))
    }
  }

  private async leave_and_end(code: number, why: string) {
    await leave(this.place, this.binding)
    this.end(code, why)
  }

  private end(code: number, why: string) {
    if (this.ending) return

    this.ending = true
    this.log(`ending: ${why}`)
    this.listener?.kill('SIGTERM')

    for (const child of [this.claude?.process, this.desk?.engine.process]) {
      try {
        if (child?.pid !== undefined) process.kill(-child.pid, 'SIGTERM')
      } catch {
        // Gone already.
      }
    }

    fs.rmSync(this.binding_file, { force: true })
    setTimeout(() => process.exit(code), 300).unref()
  }
}

type ChatSeen = {
  id: string
  stopped?: true
  question?: { key: string; choices: string[]; chosen?: number }
}

async function chat_watch(
  place: Place,
  ended: () => boolean,
  seen: (items: readonly ChatSeen[]) => void,
) {
  let since: number | null = null

  while (!ended()) {
    const after = since === null ? '' : `&since=${since}&wait=1`
    const url = `http://127.0.0.1:${place.port}${whiteboard_path}chat?${board_query(place.session)}`

    try {
      const response = await fetch(url + after, { signal: AbortSignal.timeout(60_000) })
      const body = (await response.json()) as { changes_count?: number; items?: ChatSeen[] | null }

      if (typeof body.changes_count === 'number') since = body.changes_count

      if (Array.isArray(body.items)) seen(body.items)
    } catch {
      await sleep(1000)
    }
  }
}

async function members(place: Place) {
  const answer = await api_request(
    place.port,
    `${whiteboard_path}members?session=${place.session}`,
    JSON.stringify({ action: 'list' }),
    { ...machine_headers(), ...generation_headers(place.generation) },
  )

  if (answer.kind !== 'answer' || answer.status !== 200) return null

  const { members, revision } = answer.body

  if (!Array.isArray(members) || !members.every(member_valid) || typeof revision !== 'string') {
    return null
  }

  return { members: members as BoardMember[], revision }
}

// The earlier chat the agent carries on, as it reads it before it names itself. A chat that
// cannot be read is carried on unread.
async function earlier_read(
  place: Place,
  joined: readonly BoardMember[],
): Promise<Earlier | undefined> {
  const chat = place.chat

  if (chat === undefined) return undefined

  const url = `http://127.0.0.1:${place.port}${whiteboard_path}chat?${board_query(place.session)}`

  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) })
    const body = (await response.json()) as Partial<ChatResponse>
    const items = Array.isArray(body.items) ? body.items : []
    const messages = Array.isArray(body.messages) ? body.messages : []
    return earlier_lines(chat, items, messages, joined)
  } catch {
    return undefined
  }
}

// The host leaves the board when it ends on its own, so no chip is left for an agent gone.
async function leave(place: Place, binding: Binding | null) {
  if (binding === null) return

  const roster = await members(place)

  if (roster === null || !roster.members.some((member) => member.id === binding.owner)) return

  const fields = { session: place.session, member: binding.owner, revision: roster.revision }
  await membership_command('revoke', membership_options(fields))
}

async function board_title(port: number, session: string): Promise<string | null> {
  const answer = await api_request(port, '/api/sessions', null)

  if (answer.kind !== 'answer' || !Array.isArray(answer.body.sessions)) return null

  const found = answer.body.sessions.find((item: { id?: unknown }) => item.id === session)
  return typeof found?.name === 'string' ? found.name : null
}

// What the person is asked before the agent acts: what it wants to do, in its own terms.
export function question_of(action: Ask, folder: string) {
  const { tool, input } = action
  const command = typeof input.command === 'string' ? input.command : null
  const file = typeof input.file_path === 'string' ? input.file_path : null
  const text =
    command !== null ? 'wants to run' : file !== null ? 'wants to change' : `wants to use ${tool}`
  const detail = command ?? file ?? JSON.stringify(input).slice(0, 400)
  return {
    key: action.key,
    text,
    detail: detail.slice(0, 2000),
    ...(command !== null && { shell: true }),
    folder: path.basename(folder),
    choices: ['Deny', 'Allow'],
  }
}

// An agent's program, talked to in Claude Code's lines of JSON each way: Claude Code as it is, or
// Codex through its bridge. A Codex that cannot start a thread is ended, as a Claude that exits.
type Engine = { process: ChildProcess; write: (line: string) => void }

type EngineStart = {
  argv: string[]
  thread: CodexThread | null
  cwd: string
  log: (line: string) => void
  log_fd: number
  env: NodeJS.ProcessEnv
  read: (message: Record<string, unknown>) => void
}

function engine_start({ argv, thread, cwd, log, log_fd, env, read }: EngineStart): Engine {
  const child = spawn(argv[0]!, argv.slice(1), {
    cwd,
    detached: true,
    stdio: ['pipe', 'pipe', log_fd],
    env,
  })
  const send = (line: string) => {
    assert(!line.includes('\n'), 'one message is one line')
    child.stdin?.write(`${line}\n`)
  }

  if (thread === null) {
    lines(child.stdout!, read)
    return { process: child, write: send }
  }

  const bridge = new CodexBridge(thread)
  let turn_born_ms = Date.now()
  bridge.open().forEach(send)
  lines(child.stdout!, (message) => {
    if (message.method === 'turn/started') turn_born_ms = Date.now()

    const bridged = bridge.codex(message)
    bridged.codex.forEach(send)
    bridged.host.forEach(read)

    if (bridged.failed !== undefined) {
      log(bridged.failed)
      child.kill('SIGTERM')
    }
  })
  const write = (line: string) => {
    const lines = bridge.host(line)
    lines.forEach(send)

    if (lines.some(interrupting)) commands_end(child.pid!, turn_born_ms, log)
  }
  return { process: child, write }
}

// Codex leaves the commands of a turn it stops running: Stop ends them, with their own.
function commands_end(codex: number, since_ms: number, log: (line: string) => void) {
  assert(Number.isInteger(codex) && codex > 0, 'Codex is a running process')
  const listed = run_sync(['ps', '-A', '-o', 'pid=,ppid=,etime=']).stdout

  for (const pid of commands_begun(listed, codex, since_ms, Date.now())) {
    log(`stopping Codex's command ${pid}`)

    for (const target of [-pid, pid]) {
      try {
        process.kill(target, 'SIGTERM')
        break
      } catch {
        // Not a group of its own, or gone already.
      }
    }
  }
}

// Each JSON line a child prints, parsed; a line that is not JSON is skipped.
function lines(stream: NodeJS.ReadableStream, each: (message: Record<string, unknown>) => void) {
  let buffered = ''
  stream.setEncoding('utf8')
  stream.on('data', (chunk: string) => {
    buffered += chunk

    for (let end = buffered.indexOf('\n'); end >= 0; end = buffered.indexOf('\n')) {
      const line = buffered.slice(0, end).trim()
      buffered = buffered.slice(end + 1)

      try {
        if (line !== '') each(JSON.parse(line))
      } catch {
        // Not a message.
      }
    }
  })
}
