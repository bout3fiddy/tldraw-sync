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
