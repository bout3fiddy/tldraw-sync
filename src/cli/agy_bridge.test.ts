// Antigravity's agy through the bridge: events as its docs print them (stream-json), read as the
// lines Claude Code prints, so the same HostCore drives it.

import { expect, test } from 'bun:test'
import { HostCore, type HostAction } from './agent_host_core'
import { AgyBridge } from './agy_bridge'
import { agent_speaks, agents_default, agents_parse, agy_argv } from '../server/agents_config'

const user = (uuid: string, text: string) =>
  JSON.stringify({ type: 'user', uuid, message: { content: [{ type: 'text', text }] } })

test('a message goes to agy told of the board once, and is replayed to the host', () => {
  const bridge = new AgyBridge('You are on a board.')
  const first = bridge.host(user('u1', 'hello'))
  expect(first.host).toEqual([{ type: 'user', isReplay: true, uuid: 'u1' }])
  const sent = JSON.parse(first.agy[0]!)
  expect(sent.event).toBe('user')
  expect(sent.message.content[0].text).toBe('You are on a board.\n\nhello')
  expect(bridge.agy({ event: 'result', result: { status: 'SUCCESS' } }).agy).toEqual([])
  const second = JSON.parse(bridge.host(user('u2', 'again')).agy[0]!)
  expect(second.message.content[0].text).toBe('again')
})

test('stop is an interrupt, and agy answers a turn with a result', () => {
  const bridge = new AgyBridge('x')
  expect(bridge.host(JSON.stringify({ type: 'control_request', request_id: 'r' })).interrupt).toBe(
    true,
  )
  expect(bridge.agy({ event: 'init', conversation_id: 'c' })).toEqual({ host: [], agy: [] })
  const step = (step_update: object) => bridge.agy({ event: 'step_update', step_update }).host
  expect(step({ step_index: 1, step_type: 'tool', state: 'ACTIVE', tool_name: 'run_command' }))
    .toEqual([
      {
        type: 'assistant',
        message: { content: [{ type: 'tool_use', name: 'run_command', input: {} }] },
      },
    ])
  const done = { step_index: 1, step_type: 'tool', state: 'DONE', tool_name: 'run_command' }
  expect(step(done)).toEqual([])
  step({ step_index: 2, step_type: 'agent_response', state: 'ACTIVE', text_delta: 'Do' })
  step({ step_index: 2, step_type: 'agent_response', state: 'DONE', text_delta: 'ne' })
  expect(bridge.agy({ event: 'result', result: { status: 'SUCCESS' } })).toEqual({
    host: [{ type: 'result', subtype: 'success', is_error: false, result: 'Done' }],
    agy: [],
  })
  expect(
    bridge.agy({ event: 'result', result: { status: 'ERROR', error: { message: 'no login' } } }),
  ).toEqual({
    host: [{ type: 'result', subtype: 'error', is_error: true, result: 'no login' }],
    agy: [],
  })
})

test('mid-turn messages wait for their own turn so attachments stay open and replies align', () => {
  let ids = 0
  const host = new HostCore(() => `u${++ids}`)
  const bridge = new AgyBridge('board')
  const acks: Extract<HostAction, { kind: 'ack' }>[] = []
  const to_agy: string[] = []

  const drive = (actions: HostAction[]) => {
    for (const action of actions) {
      if (action.kind === 'ack') acks.push(action)
      if (action.kind !== 'write') continue

      const bridged = bridge.host(action.line)
      to_agy.push(...bridged.agy)
      for (const message of bridged.host) drive(host.claude(message))
    }
  }
  const finish = (response: string) => {
    const bridged = bridge.agy({ event: 'result', result: { status: 'SUCCESS', response } })
    to_agy.push(...bridged.agy)
    for (const message of bridged.host) drive(host.claude(message))
  }

  // Request 1 starts immediately; requests 2 (with a crop) and 3 arrive mid-turn.
  drive(host.request({ id: 'req1', state: 'queued', text: 'first' }))
  drive(host.request({ id: 'req2', state: 'queued', text: 'second', crop: { bytes: 42 } }))
  drive(host.request({ id: 'req3', state: 'queued', text: 'third' }))

  expect(to_agy).toHaveLength(1)
  expect(acks).toEqual([
    { kind: 'ack', id: 'req1', state: 'received' },
    { kind: 'ack', id: 'req1', state: 'working' },
    { kind: 'ack', id: 'req2', state: 'received' },
    { kind: 'ack', id: 'req3', state: 'received' },
  ])

  // Ending turn 1 closes only req1 and starts req2 (keeping req2's crop open during turn 2).
  acks.length = 0
  finish('Answer 1')
  expect(to_agy).toHaveLength(2)
  expect(acks).toEqual([
    { kind: 'ack', id: 'req1', state: 'updated', message: 'Answer 1' },
    { kind: 'ack', id: 'req2', state: 'working' },
  ])

  acks.length = 0
  finish('Answer 2')
  expect(to_agy).toHaveLength(3)
  expect(acks).toEqual([
    { kind: 'ack', id: 'req2', state: 'updated', message: 'Answer 2' },
    { kind: 'ack', id: 'req3', state: 'working' },
  ])

  acks.length = 0
  finish('Answer 3')
  expect(acks).toEqual([{ kind: 'ack', id: 'req3', state: 'updated', message: 'Answer 3' }])
  expect(host.busy()).toBe(false)
})

test('queued messages wait across Stop until the restarted agy process resumes', () => {
  const bridge = new AgyBridge('x')
  expect(bridge.host(user('u1', 'first')).agy).toHaveLength(1)
  expect(bridge.host(user('u2', 'second'))).toEqual({ host: [], agy: [] })

  // Stop interrupts turn 1: its result does not hand u2 to the dying process.
  expect(bridge.host(JSON.stringify({ type: 'control_request', request_id: 'r' })).interrupt).toBe(
    true,
  )
  const ended = bridge.agy({ event: 'result', result: { status: 'ERROR', error: 'interrupted' } })
  expect(ended).toEqual({
    host: [{ type: 'result', subtype: 'error', is_error: true, result: 'interrupted' }],
    agy: [],
  })

  // A message arriving before the replacement process spawns is queued too.
  expect(bridge.host(user('u3', 'third'))).toEqual({ host: [], agy: [] })

  // Once restarted, resumed() delivers u2 without duplicating the interrupted result.
  const resumed = bridge.resumed()
  expect(resumed.host).toEqual([{ type: 'user', isReplay: true, uuid: 'u2' }])
  expect(JSON.parse(resumed.agy[0]!).message.content[0].text).toBe('second')

  // If a stopped process dies before emitting result, resumed() closes the interrupted turn first.
  expect(bridge.host(JSON.stringify({ type: 'control_request', request_id: 'r2' })).interrupt).toBe(
    true,
  )
  const fast_exit = bridge.resumed()
  expect(fast_exit.host).toEqual([
    { type: 'result', subtype: 'error', is_error: true, result: 'interrupted' },
    { type: 'user', isReplay: true, uuid: 'u3' },
  ])
  expect(JSON.parse(fast_exit.agy[0]!).message.content[0].text).toBe('third')
})

test('agy is chosen by its program and asks as set', () => {
  const agents = agents_parse(
    agents_default('auto', '~/w', { codex: false, agy: true, transcriber: null }),
  )
  expect(Array.isArray(agents)).toBe(true)
  const agy = (agents as { name: string }[]).find((a) => a.name === 'Antigravity') as never
  expect(agent_speaks(agy)).toBe('agy')
  expect(agy_argv(agy)).toEqual([
    'agy', '--input-format', 'stream-json', '--output-format', 'stream-json', '--mode', 'auto',
  ])
  expect(agy_argv({ ...(agy as object), permissions: 'never-ask', model: 'm' } as never)).toContain(
    '--dangerously-skip-permissions',
  )
})

test('the models agy lists are offered, the first as its own', async () => {
  const { agy_listed } = await import('../server/agent_models')
  const text = [
    'Fetching available models...',
    'gemini-4-neon-high\tGemini 4 Neon (High)',
    'claude-opus-5-5-low\tClaude Opus 5.5 (Low)',
  ].join('\n')
  const listed = agy_listed(text)
  expect(listed?.usual).toBe('gemini-4-neon-high')
  const names = listed?.models.map((m) => m.name)
  expect(names).toEqual(['Gemini 4 Neon (High)', 'Claude Opus 5.5 (Low)'])
  expect(agy_listed('Fetching available models...\n')).toBeNull()
})

test('Stop restarts agy in its conversation and runs queued work there', async () => {
  const { spawn } = await import('node:child_process')
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { agy_engine } = await import('./agent_host')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-agy-'))
  const program = path.join(dir, 'fake_agy.ts')
  const result = (extra: object) =>
    `console.log(JSON.stringify({ event: 'result', result: ${JSON.stringify(extra)} }))`
  fs.writeFileSync(
    program,
    [
      `const again = process.argv.includes('--conversation')`,
      `console.log(JSON.stringify({ event: 'init', conversation_id: 'conv-1' }))`,
      `process.on('SIGINT', () => {`,
      result({ status: 'ERROR', error: 'interrupted' }),
      `process.exit(1) })`,
      `process.stdin.on('data', (chunk) => {`,
      `  const text = JSON.parse(String(chunk).trim()).message.content[0].text`,
      `  if (!again) return`,
      `  const out = { status: 'SUCCESS', response: 'restarted:' + text }`,
      `  console.log(JSON.stringify({ event: 'result', result: out }))`,
      `})`,
      `setInterval(() => {}, 1000)`,
    ].join('\n'),
  )
  const argv = ['bun', program]
  const options = { cwd: dir, stdio: ['pipe', 'pipe', 'ignore'] as ['pipe', 'pipe', 'ignore'] }
  const read: Record<string, unknown>[] = []
  const gone: (number | null)[] = []
  const first = spawn(argv[0]!, argv.slice(1), { ...options, detached: true })
  const engine = agy_engine(first, new AgyBridge('x'), {
    argv,
    cwd: dir,
    log_fd: 'ignore' as never,
    env: process.env,
    read: (m) => read.push(m),
    log: () => {},
  })
  engine.exits((code) => gone.push(code))
  const waited = async (until: () => boolean) => {
    for (let i = 0; i < 100 && !until(); i++) await new Promise((r) => setTimeout(r, 50))
  }
  await new Promise((r) => setTimeout(r, 400))
  engine.write(user('u1', 'hang'))
  engine.write(user('u2', 'queued'))
  engine.write(JSON.stringify({ type: 'control_request', request_id: 'r' }))
  await waited(() => engine.process !== first && read.some((m) => m.result === 'restarted:queued'))
  expect(engine.process).not.toBe(first)
  expect(gone).toEqual([])
  expect(read.filter((m) => m.subtype === 'error')).toHaveLength(1)
  expect(read.some((m) => m.result === 'restarted:queued')).toBe(true)
  process.kill(-engine.process.pid!, 'SIGTERM')
  await waited(() => gone.length > 0)
  expect(gone.length).toBe(1)
})

test('what agy writes before a step is told as a message of its own; its answer keeps all', () => {
  const bridge = new AgyBridge('x')
  const step = (step_update: object) => bridge.agy({ event: 'step_update', step_update }).host
  const said = (index: number, text_delta: string) =>
    step({ step_index: index, step_type: 'agent_response', state: 'DONE', text_delta })
  const tool = (index: number) =>
    step({ step_index: index, step_type: 'tool', state: 'ACTIVE', tool_name: 'run_command' })

  // A step with nothing written before it tells nothing.
  expect(tool(1)).toHaveLength(1)
  said(2, 'Tests pass; merging once the gate is green.')
  const merged = tool(3)
  expect(merged[0]).toEqual({ type: 'said', text: 'Tests pass; merging once the gate is green.' })
  expect(merged[1]).toMatchObject({ type: 'assistant' })
  said(4, '\n\nMerged to main.')
  expect(bridge.agy({ event: 'result', result: { status: 'SUCCESS' } }).host).toEqual([
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'Tests pass; merging once the gate is green.\n\nMerged to main.',
    },
  ])

  // The next turn starts its count afresh.
  said(5, 'Next.')
  expect(tool(6)[0]).toEqual({ type: 'said', text: 'Next.' })
})

test('resuming a hibernated agy conversation omits instructions and keeps its id', () => {
  const bridge = new AgyBridge(null, 'conv-saved-1')
  expect(bridge.conversation()).toBe('conv-saved-1')
  const sent = bridge.host(user('u-wake', 'welcome back'))
  expect(JSON.parse(sent.agy[0]!)).toEqual({
    event: 'user',
    message: { content: [{ type: 'text', text: 'welcome back' }] },
  })
})
