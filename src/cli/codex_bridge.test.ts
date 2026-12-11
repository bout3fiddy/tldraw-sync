// The host driving Codex through the bridge, with Codex's lines as `codex app-server` printed
// them (0.167): the same HostCore that drives Claude Code, so a request is worked, steered,
// stopped and asked about the same way.

import { expect, test } from 'bun:test'
import { HostCore, stopped_along_message, type HostAction } from './agent_host_core'
import {
  age_ms,
  CodexBridge,
  commands_begun,
  shell_unwrapped,
  step_of,
  type CodexThread,
} from './codex_bridge'

const thread: CodexThread = {
  cwd: '/w',
  approval: 'never',
  sandbox: 'danger-full-access',
  instructions: 'You are on a board.',
}
const thread_id = '01a2550c-a9d3-7d33-957e-05af3ea84a7c'
const turn_id = '01a2550c-ace5-7fa1-b737-cca21d1d1397'

// HostCore, the bridge, and what went to Codex and came back to the board.
function hosted(settings: CodexThread = thread) {
  let count = 0
  const core = new HostCore(() => `00000000-0000-4000-8000-${String(++count).padStart(12, '0')}`)
  const bridge = new CodexBridge(settings)
  const sent: Record<string, unknown>[] = bridge.open().map((line) => JSON.parse(line))
  const actions: HostAction[] = []
  const act = (done: HostAction[]) => {
    for (const action of done) {
      if (action.kind !== 'write') actions.push(action)
      else sent.push(...bridge.host(action.line).map((line) => JSON.parse(line)))
    }
  }
  const codex = (message: Record<string, unknown>) => {
    const bridged = bridge.codex(message)
    sent.push(...bridged.codex.map((line) => JSON.parse(line)))
    for (const read of bridged.host) act(core.claude(read))
    return bridged
  }
  const acks = () => actions.splice(0).filter((action) => action.kind === 'ack')
  const calls = () => sent.splice(0)
  return { core, act, codex, acks, calls, actions }
}

const notice = (method: string, params: object) => ({
  method,
  params: { threadId: thread_id, ...params },
})
const started = (item: object) => notice('item/started', { turnId: turn_id, item })
const completed = (item: object) => notice('item/completed', { turnId: turn_id, item })
const turn_started = () => notice('turn/started', { turn: { id: turn_id, status: 'inProgress' } })
const turn_completed = (status: string, error: object | null = null) =>
  notice('turn/completed', { turn: { id: turn_id, items: [], status, error } })
const user_item = (client: string) => ({
  type: 'userMessage',
  id: 'u',
  clientId: client,
  content: [],
})
const answer = (text: string, phase = 'final_answer') => ({
  type: 'agentMessage',
  id: 'm',
  text,
  phase,
})
const request = (id: string, text: string) => ({
  id,
  state: 'received',
  text,
  include_sketch: false,
})

// The handshake, the name chosen and the thread ready: as the host is once it has joined.
function joined(settings?: CodexThread) {
  const host = hosted(settings)
  host.act(host.core.begin([], 'Mechanics'))
  host.codex({ id: 1, result: { userAgent: 'codex' } })
  host.codex({ id: 2, result: { thread: { id: thread_id } } })
  const naming = host.calls().at(-1)!
  host.codex(turn_started())
  host.codex(
    started(
      user_item(String((naming.params as { clientUserMessageId: string }).clientUserMessageId)),
    ),
  )
  host.codex(completed(answer('Codex')))
  host.codex(turn_completed('completed'))
  host.core.naming_done()
  return { host, named: host.actions.splice(0) }
}

test('Codex is started on a thread in its folder, and names itself from its first answer', () => {
  const host = hosted()
  const [initialize, initialized, start] = host.calls()
  expect(initialize).toMatchObject({ id: 1, method: 'initialize' })
  expect(initialized).toEqual({ method: 'initialized' })
  expect(start).toMatchObject({
    method: 'thread/start',
    params: {
      cwd: '/w',
      approvalPolicy: 'never',
      sandbox: 'danger-full-access',
      developerInstructions: 'You are on a board.',
    },
  })

  // What the host says before the thread is ready waits for it.
  host.act(host.core.begin([], 'Mechanics'))
  expect(host.calls()).toEqual([])
  host.codex({ id: 2, result: { thread: { id: thread_id } } })
  const [naming] = host.calls()
  expect(naming).toMatchObject({ method: 'turn/start', params: { threadId: thread_id } })
  const said = (naming!.params as { input: { text: string }[] }).input[0]!.text
  expect(said).toContain('Choose a name')

  expect(joined().named).toEqual([{ kind: 'named', name: 'Codex' }])
})

test('a request is worked: its steps are shown, and its final words are the answer', () => {
  const { host } = joined()
  host.act(host.core.request(request('e1', 'what is in the folder?')))
  const [turn] = host.calls()
  const client = (turn!.params as { clientUserMessageId: string }).clientUserMessageId
  expect(turn).toMatchObject({ method: 'turn/start', params: { input: [{ type: 'text' }] } })
  expect((turn!.params as { input: { text: string }[] }).input[0]!.text).toContain(
    'what is in the folder?',
  )

  host.codex(turn_started())
  host.codex(started(user_item(client)))
  expect(host.acks()).toEqual([{ kind: 'ack', id: 'e1', state: 'working' }])

  host.codex(completed(answer('I’ll look at the folder.', 'commentary')))
  host.codex(
    started({
      type: 'commandExecution',
      id: 'x',
      command: "/bin/zsh -lc 'ls -la; echo '\\''done'\\'''",
      commandActions: [{ type: 'unknown', command: 'ls -la' }],
      status: 'inProgress',
    }),
  )
  // A command done says what it printed, for the desk's brief, as Claude's tool result does.
  host.codex(
    completed({ type: 'commandExecution', id: 'x', aggregatedOutput: 'a.txt\nb.txt\ndone\n' }),
  )
  expect(host.core.brief()).toContain("- Running `ls -la; echo 'done'` → b.txt; done")
  host.codex(
    started({
      type: 'fileChange',
      id: 'f',
      changes: [{ path: '/w/a.txt', kind: { type: 'add' } }],
    }),
  )
  host.codex(completed(answer('Two files: a.txt and b.txt.')))
  host.codex(turn_completed('completed'))
  // Commentary on the way is told the person as a message of its own, before the answer.
  expect(host.acks()).toEqual([
    { kind: 'ack', id: 'e1', state: 'working', said: 'I’ll look at the folder.' },
    { kind: 'ack', id: 'e1', state: 'working', message: "Running `ls -la; echo 'done'`" },
    { kind: 'ack', id: 'e1', state: 'working', message: 'Editing `a.txt`' },
    { kind: 'ack', id: 'e1', state: 'updated', message: 'Two files: a.txt and b.txt.' },
  ])
})

test('a message sent while Codex works goes into its turn, and both are answered', () => {
  const { host } = joined()
  host.act(host.core.request(request('e1', 'run the tests')))
  const first = host.calls()[0]!.params as { clientUserMessageId: string }
  host.codex(turn_started())
  host.codex(started(user_item(first.clientUserMessageId)))

  // Steering is a turn/start too: Codex adds it to the turn in hand.
  host.act(host.core.request(request('e2', 'and the browser ones')))
  const [steer] = host.calls()
  expect(steer).toMatchObject({ method: 'turn/start' })
  host.codex(
    started(user_item((steer!.params as { clientUserMessageId: string }).clientUserMessageId)),
  )
  host.codex(completed(answer('All pass, browser ones too.')))
  host.codex(turn_completed('completed'))
  expect(host.acks().slice(-2)).toEqual([
    { kind: 'ack', id: 'e1', state: 'updated', message: expect.stringContaining('Carried on') },
    { kind: 'ack', id: 'e2', state: 'updated', message: 'All pass, browser ones too.' },
  ])
})

test('Stop on the board interrupts the turn in hand', () => {
  const { host } = joined()
  host.act(host.core.request(request('e1', 'slow: wait')))
  const client = (host.calls()[0]!.params as { clientUserMessageId: string }).clientUserMessageId
  host.codex(turn_started())
  host.codex(started(user_item(client)))
  host.acks()

  host.act(host.core.stop('e1'))
  expect(host.calls()).toMatchObject([
    { method: 'turn/interrupt', params: { threadId: thread_id, turnId: turn_id } },
  ])
  host.codex(turn_completed('interrupted'))
  expect(host.acks()).toEqual([])
  expect(host.core.busy()).toBe(false)

  // Stopped along with a later message, the earlier one says so.
  host.act(host.core.request(request('e2', 'slow: again')))
  host.act(host.core.request(request('e3', 'and this')))
  const [two, three] = host.calls().map((call) => call.params as { clientUserMessageId: string })
  host.codex(turn_started())
  host.codex(started(user_item(two!.clientUserMessageId)))
  host.codex(started(user_item(three!.clientUserMessageId)))
  host.act(host.core.stop('e3'))
  host.codex(turn_completed('interrupted'))
  expect(host.acks().at(-1)).toEqual({
    kind: 'ack',
    id: 'e2',
    state: 'failed',
    message: stopped_along_message,
  })
})

test('a turn that fails is answered with why', () => {
  const { host } = joined()
  host.act(host.core.request(request('e1', 'go')))
  const client = (host.calls()[0]!.params as { clientUserMessageId: string }).clientUserMessageId
  host.codex(turn_started())
  host.codex(started(user_item(client)))
  host.codex(turn_completed('failed', { message: 'You have hit your usage limit.' }))
  expect(host.acks().at(-1)).toEqual({
    kind: 'ack',
    id: 'e1',
    state: 'failed',
    message: 'You have hit your usage limit.',
  })

  // A message Codex refuses outright is answered the same way.
  host.act(host.core.request(request('e2', 'again')))
  const [refused] = host.calls()
  host.codex({ id: refused!.id, error: { code: -32600, message: 'Thread gone.' } })
  expect(host.acks().at(-1)).toEqual({
    kind: 'ack',
    id: 'e2',
    state: 'failed',
    message: 'Thread gone.',
  })
})

test('Codex asking before it acts is put to the person, and their answer goes back', () => {
  const asking = { ...thread, approval: 'untrusted' as const, sandbox: 'workspace-write' as const }
  const { host } = joined(asking)
  host.act(host.core.request(request('e1', 'make hello.txt and fetch a page')))
  const client = (host.calls()[0]!.params as { clientUserMessageId: string }).clientUserMessageId
  host.codex(turn_started())
  host.codex(started(user_item(client)))
  host.acks()

  host.codex({
    id: 0,
    method: 'item/commandExecution/requestApproval',
    params: {
      threadId: thread_id,
      itemId: 'x',
      command: "/bin/zsh -lc 'curl -sI https://example.com'",
      availableDecisions: ['accept', 'cancel'],
    },
  })
  const [ask] = host.actions.splice(0)
  expect(ask).toMatchObject({
    kind: 'ask',
    tool: 'Bash',
    input: { command: 'curl -sI https://example.com' },
  })
  host.act(host.core.answer((ask as { key: string }).key, false))
  expect(host.calls()).toEqual([{ id: 0, result: { decision: 'decline' } }])

  host.codex(started({ type: 'fileChange', id: 'f', changes: [{ path: '/w/hello.txt' }] }))
  host.codex({
    id: 1,
    method: 'item/fileChange/requestApproval',
    params: { threadId: thread_id, itemId: 'f', reason: null },
  })
  const [edit] = host.actions.splice(0).filter((action) => action.kind === 'ask')
  expect(edit).toMatchObject({ tool: 'Edit', input: { file_path: '/w/hello.txt' } })
  host.act(host.core.answer((edit as { key: string }).key, true))
  expect(host.calls()).toEqual([{ id: 1, result: { decision: 'accept' } }])

  // What the board cannot answer, Codex is told so, and carries on.
  host.codex({ id: 2, method: 'item/tool/requestUserInput', params: { threadId: thread_id } })
  expect(host.calls()).toMatchObject([{ id: 2, error: { code: -32601 } }])
})

test('a Codex that cannot start a thread says why; what another thread does is not ours', () => {
  const bridge = new CodexBridge(thread)
  bridge.open()
  expect(bridge.codex({ id: 2, error: { message: 'Not signed in.' } }).failed).toContain(
    'Not signed in.',
  )

  const { host } = joined()
  const other = { ...turn_completed('completed'), params: { threadId: 'helper', turn: {} } }
  expect(host.codex(other).host).toEqual([])
})

test('the board names what Codex does as it names what Claude does', () => {
  expect(shell_unwrapped("/bin/zsh -lc 'sleep 20; echo done'")).toBe('sleep 20; echo done')
  expect(shell_unwrapped("bash -lc 'echo it'\\''s'")).toBe("echo it's")
  expect(shell_unwrapped('ls')).toBe('ls')
  const read = { type: 'read', command: 'cat a.ts', name: 'a.ts', path: '/w/a.ts' }
  expect(
    step_of({ type: 'commandExecution', command: 'cat a.ts', commandActions: [read] }),
  ).toEqual({ name: 'Read', input: { file_path: '/w/a.ts' } })
  const search = { type: 'search', command: 'rg lane', query: 'lane', path: null }
  expect(step_of({ type: 'commandExecution', commandActions: [search] })).toEqual({
    name: 'Grep',
    input: { pattern: 'lane' },
  })
  expect(step_of({ type: 'webSearch', query: 'tldraw' })).toEqual({
    name: 'WebSearch',
    input: { query: 'tldraw' },
  })
  expect(step_of({ type: 'mcpToolCall', server: 'paper', tool: 'export' })?.name).toBe(
    'mcp__paper__export',
  )
  expect(step_of({ type: 'reasoning' })).toBeNull()
})

test('Stop ends the commands Codex began in the turn, and not its servers or anyone else', () => {
  expect(age_ms('00:05')).toBe(5000)
  expect(age_ms('01:02:03')).toBe(3_723_000)
  expect(age_ms('2-01:00:00')).toBe(176_400_000)
  const listed = [
    '  100     1   12:00', // Codex
    '  101   100   11:58', // its MCP server, begun with the thread
    '  102   100   00:20', // a command of this turn
    '  103   100   00:31', // a command of the turn before
    '  104    99   00:02', // another program's child
    '',
  ].join('\n')
  const now_ms = 1_000_000
  expect(commands_begun(listed, 100, now_ms - 30_000, now_ms)).toEqual([102])
})

test('resuming a hibernated Codex thread sends thread/resume and exposes thread id', () => {
  const bridge = new CodexBridge({ ...thread, resume: 'thread-prev-1' })
  expect(bridge.session_id()).toBeNull()
  const opened = bridge.open().map((line) => JSON.parse(line))
  expect(opened[2]).toMatchObject({
    method: 'thread/resume',
    params: { threadId: 'thread-prev-1', cwd: thread.cwd },
  })
  expect(opened[2].params).not.toHaveProperty('ephemeral')
  const wake = JSON.stringify({
    type: 'user',
    uuid: 'u-wake',
    message: { content: [{ type: 'text', text: 'pick up where we left off' }] },
  })
  const held = bridge.host(wake)
  expect(held).toEqual([])
  const ready = bridge.codex({ id: opened[2].id, result: { thread: { id: 'thread-prev-1' } } })
  expect(bridge.session_id()).toBe('thread-prev-1')
  expect(ready.codex).toHaveLength(1)
  expect(JSON.parse(ready.codex[0]!)).toMatchObject({
    method: 'turn/start',
    params: { threadId: 'thread-prev-1', clientUserMessageId: 'u-wake' },
  })
})
