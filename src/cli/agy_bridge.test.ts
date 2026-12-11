// Antigravity's agy through the bridge: events as its docs print them (stream-json), read as the
// lines Claude Code prints, so the same HostCore drives it.

import { expect, test } from 'bun:test'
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
  expect(bridge.agy({ event: 'result', result: { status: 'SUCCESS', response: 'hi' } })).toEqual([
    { type: 'result', subtype: 'success', is_error: false, result: 'hi' },
  ])
  const second = JSON.parse(bridge.host(user('u2', 'again')).agy[0]!)
  expect(second.message.content[0].text).toBe('again')
})

test('stop is an interrupt, and agy answers a turn with a result', () => {
  const bridge = new AgyBridge('x')
  expect(bridge.host(JSON.stringify({ type: 'control_request', request_id: 'r' })).interrupt).toBe(
    true,
  )
  expect(bridge.agy({ event: 'init', conversation_id: 'c' })).toEqual([])
  const step = (step_update: object) => bridge.agy({ event: 'step_update', step_update })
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
  expect(bridge.agy({ event: 'result', result: { status: 'SUCCESS' } })).toEqual([
    { type: 'result', subtype: 'success', is_error: false, result: 'Done' },
  ])
  expect(
    bridge.agy({ event: 'result', result: { status: 'ERROR', error: { message: 'no login' } } }),
  ).toEqual([{ type: 'result', subtype: 'error', is_error: true, result: 'no login' }])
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

test('Stop ends agy, which is started again in its conversation; the agent stays', async () => {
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
      `process.stdin.on('data', () => ${result({ status: 'SUCCESS', response: 'hello' })})`,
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
  await waited(() => true)
  await new Promise((r) => setTimeout(r, 400))
  engine.write(JSON.stringify({ type: 'control_request', request_id: 'r' }))
  await waited(() => engine.process !== first && read.some((m) => m.subtype === 'error'))
  expect(engine.process).not.toBe(first)
  expect(gone).toEqual([])
  await new Promise((r) => setTimeout(r, 400))
  engine.write(user('u9', 'again'))
  await waited(() => read.some((m) => m.result === 'hello'))
  expect(read.some((m) => m.result === 'hello')).toBe(true)
  process.kill(-engine.process.pid!, 'SIGTERM')
  await waited(() => gone.length > 0)
  expect(gone.length).toBe(1)
})

test('what agy writes before a step is told as a message of its own; its answer keeps all', () => {
  const bridge = new AgyBridge('x')
  const step = (step_update: object) => bridge.agy({ event: 'step_update', step_update })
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
  expect(bridge.agy({ event: 'result', result: { status: 'SUCCESS' } })).toEqual([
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

test('a mid-turn message queues until turn 1 ends, so answers never shift', async () => {
  const { HostCore } = await import('./agent_host_core')
  let next_id = 1
  const core = new HostCore(() => `u${next_id++}`)
  const bridge = new AgyBridge('You are on a board.')
  const acks: Record<string, unknown>[] = []
  const to_agy: string[] = []
  const run = (actions: ReturnType<InstanceType<typeof HostCore>['request']>) => {
    for (const action of actions) {
      if (action.kind === 'ack') acks.push(action)
      if (action.kind === 'write') {
        const bridged = bridge.host(action.line)
        to_agy.push(...bridged.agy)
        for (const msg of bridged.host) run(core.claude(msg))
      }
    }
  }
  const finish = (response: string) => {
    for (const msg of bridge.agy({ event: 'result', result: { status: 'SUCCESS', response } })) {
      run(core.claude(msg))
    }
    const drained = bridge.drain()
    to_agy.push(...drained.agy)
    for (const msg of drained.host) run(core.claude(msg))
  }

  run(core.request({ id: 'req-1', state: 'queued', text: 'first ask' }))
  run(core.request({ id: 'req-2', state: 'queued', text: 'second ask' }))
  expect(to_agy).toHaveLength(1)

  finish('answer one')
  expect(to_agy).toHaveLength(2)
  expect(acks).toContainEqual({ kind: 'ack', id: 'req-1', state: 'updated', message: 'answer one' })
  expect(acks.some((a) => a.id === 'req-2' && a.state === 'updated')).toBe(false)

  finish('answer two')
  expect(acks).toContainEqual({ kind: 'ack', id: 'req-2', state: 'updated', message: 'answer two' })
})

test('a queued message runs cleanly after Stop restarts agy', async () => {
  const { spawn } = await import('node:child_process')
  const fs = await import('node:fs')
  const os = await import('node:os')
  const path = await import('node:path')
  const { agy_engine } = await import('./agent_host')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-agy-queue-'))
  const program = path.join(dir, 'fake_agy.ts')
  fs.writeFileSync(
    program,
    [
      `import { createInterface } from 'node:readline'`,
      `console.log(JSON.stringify({ event: 'init', conversation_id: 'conv-q' }))`,
      `process.on('SIGINT', () => {`,
      `  const stopped = { event: 'result', result: { status: 'ERROR', error: 'stop' } }`,
      `  console.log(JSON.stringify(stopped))`,
      `  process.exit(1)`,
      `})`,
      `for await (const line of createInterface({ input: process.stdin })) {`,
      `  const text = JSON.parse(line).message.content[0].text`,
      `  if (text.includes('slow')) continue`,
      `  const ok = { event: 'result', result: { status: 'SUCCESS', response: 'got:' + text } }`,
      `  console.log(JSON.stringify(ok))`,
      `}`,
    ].join('\n'),
  )
  const argv = ['bun', program]
  const read: Record<string, unknown>[] = []
  const first = spawn(argv[0]!, argv.slice(1), {
    cwd: dir,
    detached: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  const engine = agy_engine(first, new AgyBridge('sys'), {
    argv,
    cwd: dir,
    log_fd: 'ignore' as never,
    env: process.env,
    read: (m) => read.push(m),
    log: () => {},
  })
  const waited = async (until: () => boolean) => {
    for (let i = 0; i < 100 && !until(); i++) await new Promise((r) => setTimeout(r, 50))
  }

  try {
    await new Promise((r) => setTimeout(r, 300))
    engine.write(user('u1', 'slow first'))
    engine.write(user('u2', 'queued second'))
    expect(read.filter((m) => m.isReplay === true).map((m) => m.uuid)).toEqual(['u1'])
    engine.write(JSON.stringify({ type: 'control_request', request_id: 'r1' }))
    await waited(() => read.some((m) => m.result === 'got:queued second'))
    expect(read.filter((m) => m.isReplay === true).map((m) => m.uuid)).toEqual(['u1', 'u2'])
    expect(read.some((m) => m.result === 'got:queued second')).toBe(true)
  } finally {
    try {
      if (engine.process.pid !== undefined) process.kill(-engine.process.pid, 'SIGTERM')
    } catch {}
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
