// The host between a board and Claude Code, driven with Claude's own lines as it prints them
// over stream-json with --replay-user-messages: a message is echoed when a turn takes it in.

import { expect, test } from 'bun:test'
import type { Who } from '../shared/board_news'
import {
  answer_text,
  carried_message,
  HostCore,
  earlier_lines,
  last_lines,
  output_file,
  record_lines,
  name_from,
  relisten_after,
  relisten_ms_first,
  relisten_ms_max,
  step_text,
  stopped_along_message,
  type HostAction,
} from './agent_host_core'

const id = (n: number) => `0000000${n}-0000-4000-8000-000000000000`

function host() {
  let count = 0
  const core = new HostCore(() => `00000000-0000-4000-8000-${String(++count).padStart(12, '0')}`)
  const written = (actions: HostAction[]) =>
    actions.flatMap((action) => (action.kind === 'write' ? [JSON.parse(action.line)] : []))
  const acks = (actions: HostAction[]) => actions.filter((action) => action.kind === 'ack')
  core.claude({ type: 'result', subtype: 'success', result: 'Wren' })
  return { core, written, acks }
}

test('an agent carrying on an earlier chat reads it, oldest first, before naming itself', () => {
  const fern = { id: 'm-000000000000000f-1', label: 'Fern' }
  const ash = { id: 'm-000000000000000a-2', label: 'Ash', chat: fern.id }
  const moss = { id: 'm-000000000000000d-3', label: 'Moss' }
  const asked = (n: number, text: string, claim: Who, reply: string | null) => ({
    text,
    claim,
    reply,
    created_at_ms: n * 10,
    answered_at_ms: reply === null ? null : n * 10 + 5,
  })
  const items = [
    asked(1, '@Fern put Fit on the canvas', fern, 'Fit is at the foot.'),
    asked(2, 'make it round', moss, 'Round now.'),
    { ...asked(3, '', ash, 'Ash here.'), heard: 'and the eraser?' },
  ]
  const messages = [{ author: fern, text: 'Done for today.', created_at_ms: 15 }]
  const earlier = earlier_lines(fern.id, items, messages, [moss])
  expect(earlier?.began).toBe('Fern')
  expect(earlier?.lines).toBe(
    [
      'Person: put Fit on the canvas',
      'Fern: Fit is at the foot.',
      'Fern: Done for today.',
      'Person: and the eraser?',
      'Ash: Ash here.',
    ].join('\n\n'),
  )

  const core = new HostCore(() => id(1))
  const [write] = core.begin(['Moss'], 'Board UX', earlier)
  const said = JSON.parse((write as { line: string }).line).message.content[0].text
  expect(said).toContain('You carry on a chat there that Fern began')
  expect(said).toContain('Person: put Fit on the canvas')
  expect(said.indexOf('Fit is at the foot.')).toBeLessThan(said.indexOf('Choose a name'))
})

const replay = (uuid: string) => ({ type: 'user', isReplay: true, uuid })
const tool = (name: string, input: object) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', name, input }] },
})
const result = (words: string, subtype = 'success') => ({ type: 'result', subtype, result: words })

test('the agent names itself before it joins, and a name that cannot be shown is none', () => {
  const core = new HostCore(() => id(1))
  const [write] = core.begin(['Pip', 'Moss'], 'Mechanics')
  expect(write!.kind).toBe('write')
  const said = JSON.parse((write as { line: string }).line).message.content[0].text
  expect(said).toContain('"Mechanics"')
  expect(said).toContain('Already on it: Pip, Moss.')
  expect(core.claude(result('**Fennel**'))).toEqual([{ kind: 'named', name: 'Fennel' }])
  expect(name_from('wren.')).toBe('Wren')
  expect(name_from('Claude')).toBeNull()
  expect(name_from('')).toBeNull()
  expect(HostCore.name_fallback(['Fennel'])).toBe('Wren')
})

test('a request is taken, worked in steps and answered, each by its own id', () => {
  const { core, written, acks } = host()
  const sent = core.request({ id: id(1), state: 'queued', text: 'Run the tests' })
  expect(acks(sent)).toEqual([{ kind: 'ack', id: id(1), state: 'received' }])
  const [message] = written(sent)
  expect(message.message.content[0].text).toContain('Run the tests')
  expect(core.request({ id: id(1), state: 'received', text: 'Run the tests' })).toEqual([])

  expect(core.claude(replay(message.uuid))).toEqual([{ kind: 'ack', id: id(1), state: 'working' }])
  const step = tool('Bash', { command: 'bun test', description: 'Run the unit tests' })
  expect(core.claude(step)).toEqual([
    { kind: 'ack', id: id(1), state: 'working', message: 'Run the unit tests' },
  ])
  expect(core.claude(step)).toEqual([])
  expect(core.claude(result('All 12 pass.'))).toEqual([
    { kind: 'ack', id: id(1), state: 'updated', message: 'All 12 pass.' },
  ])
  expect(core.holding()).toEqual([])
})

// A bridge tells what its agent wrote to the person mid-turn; Claude's own words between steps
// are its thinking aloud to its desk, and stay off the board.
test('what an agent tells the person mid-turn goes to its request as said, apart', () => {
  const { core, written } = host()
  const [message] = written(core.request({ id: id(1), state: 'queued', text: 'Fix it' }))
  core.claude(replay(message.uuid))
  expect(core.claude({ type: 'said', text: '  Tests pass; merging.  ' })).toEqual([
    { kind: 'ack', id: id(1), state: 'working', said: 'Tests pass; merging.' },
  ])
  expect(core.claude({ type: 'said', text: '   ' })).toEqual([])
  const thinking = { type: 'assistant', message: { content: [{ type: 'text', text: 'Hm.' }] } }
  expect(core.claude(thinking)).toEqual([])
  expect(record_lines({ type: 'said', text: 'Merged.' })).toEqual(['I told the person: Merged.'])
})

test("the desk's brief says how each step went, and reads a command left running as it is", () => {
  const { core, written } = host()
  const [first] = written(core.request({ id: id(1), state: 'queued', text: 'Ship the lanes' }))
  core.claude(replay(first.uuid))
  const used = (use: string, name: string, input: object) => ({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id: use, name, input }] },
  })
  const came = (use: string, content: unknown, is_error = false) => ({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: use, content, is_error }] },
  })
  const output = '/private/tmp/claude-501/-w/0a/tasks/b8qh1ytwt.output'
  const running = [
    'Command running in background with ID: b8qh1ytwt. Output is being written to: ',
    `${output}. You will be notified when it completes.`,
  ].join('')

  core.claude(used('t1', 'Read', { file_path: '/w/lanes.ts' }))
  core.claude(came('t1', 'export const lanes = 4\n'))
  core.claude(used('t2', 'Bash', { command: 'bun test' }))
  core.claude(came('t2', [{ type: 'text', text: '\u001b[32m 233 pass\u001b[0m\n 0 fail\n' }]))
  core.claude(used('t3', 'Edit', { file_path: '/w/lanes.ts' }))
  core.claude(came('t3', 'String to replace not found in file.', true))
  core.claude(used('t4', 'Bash', { command: 'bun run test:browser' }))
  core.claude(came('t4', running))

  const tails: string[] = []
  const brief = core.brief((file) => (tails.push(file), '[180/233] lanes.e2e.ts'))
  expect(tails).toEqual([output])
  expect(brief.split('\n')).toEqual([
    'Working on:',
    '- "Ship the lanes"',
    'Latest steps, oldest first:',
    '- Reading `lanes.ts`',
    '- Running `bun test` → 233 pass; 0 fail',
    '- Editing `lanes.ts` → failed: String to replace not found in file.',
    '- Running `bun run test:browser` → left running in the background; its output ends: ' +
      '[180/233] lanes.e2e.ts',
  ])
  expect(core.brief()).toContain('its output ends: nothing printed yet')

  // The same step again is one line, with what the newest came back with.
  core.claude(used('t5', 'Bash', { command: 'bun run test:browser' }))
  core.claude(came('t5', 'x\n'.repeat(500) + ' 233 passed (4.1m)'))
  expect(core.brief().split('\n').slice(-1)).toEqual([
    '- Running `bun run test:browser` → x; 233 passed (4.1m)',
  ])
})

test('a step said in its last lines is cut from its start, to a line the brief can carry', () => {
  expect(last_lines('a\r\n\r\n  b   c \rd\n', 2)).toBe('b c; d')
  expect(last_lines('', 3)).toBe('')
  const long = last_lines('y'.repeat(1000), 1)
  expect(long.startsWith('…')).toBe(true)
  expect([...long].length).toBe(241)
  const said = 'Command running in background with ID: a1. Output is being written to: /t/a.output.'
  expect(output_file(`${said} You will be notified.`)).toBe('/t/a.output')
  expect(output_file('Output is being written to: /etc/passwd.')).toBeNull()
})

test('a message mid-turn steers it: the turn answers the newest, and the first says so', () => {
  const { core, written } = host()
  const [first] = written(core.request({ id: id(1), state: 'queued', text: 'Fix the lanes' }))
  core.claude(replay(first.uuid))
  const [second] = written(core.request({ id: id(2), state: 'queued', text: 'Only on the iPad' }))
  expect(core.claude(replay(second.uuid))).toEqual([{ kind: 'ack', id: id(2), state: 'working' }])
  expect(core.claude(tool('Read', { file_path: '/a/b/lanes.ts' }))).toEqual([
    { kind: 'ack', id: id(2), state: 'working', message: 'Reading `lanes.ts`' },
  ])
  expect(core.claude(result('Fixed, iPad only.'))).toEqual([
    { kind: 'ack', id: id(1), state: 'updated', message: carried_message },
    { kind: 'ack', id: id(2), state: 'updated', message: 'Fixed, iPad only.' },
  ])
})

test('another agent asking mid-turn waits for its own turn; the person keeps theirs', () => {
  const { core, written } = host()
  const [first] = written(core.request({ id: id(1), state: 'queued', text: 'Any attack vector?' }))
  core.claude(replay(first.uuid))
  const thistle = { asked_by: 'Thistle', asked_from: 'f53bef65e9000013' }
  const asked = core.request({ id: id(2), state: 'queued', text: 'Split the work?', ...thistle })
  expect(asked).toEqual([{ kind: 'ack', id: id(2), state: 'received' }])
  const [steer] = written(core.request({ id: id(3), state: 'queued', text: 'Only the cert' }))
  core.claude(replay(steer.uuid))
  expect(core.in_hand()).toEqual([id(1), id(3)])
  expect(core.holding()).toEqual([id(1), id(3), id(2)])
  expect(core.brief()).not.toContain('Split the work?')

  const ended = core.claude(result('No: the cert only signs.'))
  expect(ended.filter((action) => action.kind === 'ack')).toEqual([
    { kind: 'ack', id: id(1), state: 'updated', message: carried_message },
    { kind: 'ack', id: id(3), state: 'updated', message: 'No: the cert only signs.' },
  ])
  const [handed] = written(ended)
  expect(handed.message.content[0].text).toContain('Thistle, an agent of board f53bef65e9000013')
  expect(core.claude(replay(handed.uuid))).toEqual([{ kind: 'ack', id: id(2), state: 'working' }])
  expect(core.claude(result('Yes, split it.'))).toEqual([
    { kind: 'ack', id: id(2), state: 'updated', message: 'Yes, split it.' },
  ])
  expect(core.holding()).toEqual([])

  // A held request the person stops is never handed over.
  const [again] = written(core.request({ id: id(4), state: 'queued', text: 'A' }))
  core.claude(replay(again.uuid))
  core.request({ id: id(5), state: 'queued', text: 'B', ...thistle })
  expect(core.stop(id(5))).toEqual([])
  expect(written(core.claude(result('Done A.')))).toEqual([])
  expect(core.busy()).toBe(false)
})

test('Stop interrupts the turn once; the stopped request is not answered, the rest say why', () => {
  const { core, written } = host()
  const [first] = written(core.request({ id: id(1), state: 'queued', text: 'A' }))
  const [second] = written(core.request({ id: id(2), state: 'queued', text: 'B' }))
  core.claude(replay(first.uuid))
  core.claude(replay(second.uuid))
  const [interrupt] = written(core.stop(id(2)))
  expect(interrupt).toMatchObject({ type: 'control_request', request: { subtype: 'interrupt' } })
  expect(core.stop(id(1))).toEqual([])
  core.stop(id(1))
  expect(core.claude(result('', 'error_during_execution'))).toEqual([])

  const [third] = written(core.request({ id: id(3), state: 'queued', text: 'C' }))
  core.claude(replay(third.uuid))
  const [fourth] = written(core.request({ id: id(4), state: 'queued', text: 'D' }))
  core.claude(replay(fourth.uuid))
  expect(written(core.stop(id(4)))).toHaveLength(1)
  expect(core.claude(result('', 'error_during_execution'))).toEqual([
    { kind: 'ack', id: id(3), state: 'failed', message: stopped_along_message },
  ])
})

test('a request stopped before Claude took it is interrupted as soon as it is taken', () => {
  const { core, written } = host()
  const [first] = written(core.request({ id: id(1), state: 'queued', text: 'A' }))
  expect(core.stop(id(1))).toEqual([])
  expect(written(core.claude(replay(first.uuid)))[0].request.subtype).toBe('interrupt')
  expect(core.claude(result('', 'error_during_execution'))).toEqual([])
  expect(core.stop(id(9))).toEqual([])
})

test('a question before acting is the person’s to answer, and the answer goes back once', () => {
  const { core, written } = host()
  const input = { command: 'rm -rf build', description: 'Remove the build' }
  const asked = core.claude({
    type: 'control_request',
    request_id: 'r1',
    request: { subtype: 'can_use_tool', tool_name: 'Bash', input },
  })
  expect(asked).toEqual([{ kind: 'ask', key: expect.any(String), tool: 'Bash', input }])
  const key = (asked[0] as { key: string }).key
  const [deny] = written(core.answer(key, false))
  expect(deny.response).toMatchObject({ request_id: 'r1', response: { behavior: 'deny' } })
  expect(core.answer(key, true)).toEqual([])

  const again = core.claude({
    type: 'control_request',
    request_id: 'r2',
    request: { subtype: 'can_use_tool', tool_name: 'Bash', input },
  })
  const [allow] = written(core.answer((again[0] as { key: string }).key, true))
  expect(allow.response.response).toEqual({ behavior: 'allow', updatedInput: input })
})

test('steps and answers fit what the board takes', () => {
  expect(step_text('Bash', { command: 'bun test\nmore' })).toBe('Running `bun test`')
  expect(step_text('Bash', { command: 'echo `date`' })).toBe("Running `echo 'date'`")
  expect(step_text('Read', { file_path: '/a/b/foot.png' })).toBe('Reading `foot.png`')
  expect(step_text('TodoWrite', {})).toBeNull()
  expect(step_text('mcp__paper__get_screenshot', {})).toBe('Using `paper get_screenshot`')
  const long = step_text('Grep', { pattern: 'x'.repeat(500) })!
  expect([...long]).toHaveLength(280)
  expect(long.endsWith('…`')).toBe(true)
  expect([...step_text('Bash', { command: 'go', description: 'y'.repeat(500) })!]).toHaveLength(280)
  expect(answer_text('', false)).toBe('Done.')
  expect(answer_text('a\x00b\r\nc', false)).toBe('ab\nc')
  expect([...answer_text('🌱'.repeat(5000), false)]).toHaveLength(4000)
})

test('a listener that stops is started again unless the agent was ended on the board', () => {
  const gone = (code: number | null, reason: string, ran_ms = 5 * 3600_000) => ({
    code,
    reason,
    ran_ms,
  })
  // Ended on the board, its board gone, or the boards' data deleted: the agent's work is over.
  expect(relisten_after(gone(1, 'binding_rejected'), 0)).toBeNull()
  expect(relisten_after(gone(1, 'invalid_binding'), 0)).toBeNull()
  expect(relisten_after(gone(1, 'generation_changed'), 0)).toBeNull()
  expect(relisten_after(gone(1, 'board_gone'), 0)).toBeNull()
  expect(relisten_after(gone(1, 'daemon_gone'), 0)).toBeNull()

  // A frame its code could not read, a board upgraded under it, a crash: listen again. So for
  // a listener stopped by a signal, which exits 0: all eleven agents on this Mac were ended when
  // their listeners were sent SIGTERM while clearing a cache under their transcribers.
  expect(relisten_after(gone(1, 'invalid_frame'), 0)).toBe(relisten_ms_first)
  expect(relisten_after(gone(1, 'upgrade_required'), 0)).toBe(relisten_ms_first)
  expect(relisten_after(gone(null, ''), 0)).toBe(relisten_ms_first)
  expect(relisten_after(gone(0, ''), 0)).toBe(relisten_ms_first)

  // One that keeps stopping is started less and less often, and never less than once a minute;
  // one that ran a good while starts the count again.
  let waited = 0

  for (let stops = 0; stops < 12; stops++) waited = relisten_after(gone(1, 'retry', 10), waited)!

  expect(waited).toBe(relisten_ms_max)
  expect(relisten_after(gone(1, 'invalid_frame', relisten_ms_max), waited)).toBe(relisten_ms_first)
})

test('a request from a board of several pages says which page, and one page says none', () => {
  const { core, written } = host()
  const paged = core.request({ id: id(1), state: 'queued', text: 'Draw a box', page: 'page:b' })
  expect(written(paged)[0].message.content[0].text).toContain('sent from page:b. Work there.')
  const named = core.request({
    id: id(3), state: 'queued', text: 'Draw a box', page: 'page:c', page_name: 'Login flow',
  })
  const named_text = written(named)[0].message.content[0].text
  expect(named_text).toContain('sent from page "Login flow" (page:c). Work there.')
  const { core: plain, written: plain_written } = host()
  const one = plain.request({ id: id(2), state: 'queued', text: 'Draw a box' })
  expect(plain_written(one)[0].message.content[0].text).not.toContain('page')
})

test("the board is told after a request's words, and names on other boards before naming", () => {
  const told: string[] = []
  const core = new HostCore(
    () => id(9),
    (request) => (request.id === id(1) ? 'The board now: two pages.' : null),
  )
  const [naming] = core.begin(['Pip'], 'Mechanics', undefined, ['Pip', 'Fern', 'Moss'])
  const asked = JSON.parse((naming as { line: string }).line).message.content[0].text
  expect(asked).toContain("On the person's other boards: Fern, Moss; choose another.")
  core.claude(result('Wren'))
  core.naming_done()

  for (const n of [1, 2]) {
    const [write] = core.request({ id: id(n), state: 'received', text: `words ${n}` })
    told.push(JSON.parse((write as { line: string }).line).message.content[0].text)
  }

  // The words stay the second paragraph, as a program reading the request expects them.
  expect(told[0]!.split('\n\n')[1]).toBe('words 1')
  expect(told[0]!.endsWith('\n\nThe board now: two pages.')).toBe(true)
  expect(told[1]).not.toContain('The board now')
})
