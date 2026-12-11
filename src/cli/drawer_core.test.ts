// The drawer between a host and the small model that draws, driven with the lines Claude Code
// prints over stream-json, and the desk as the switchboard that sends it work.

import { expect, test } from 'bun:test'
import {
  DeskCore,
  HostCore,
  desk_mark,
  desk_word,
  record_lines,
  type DeskAction,
  type HostRequest,
} from './agent_host_core'
import {
  DrawerCore,
  drawer_full,
  drawer_gone,
  drawer_jobs_max,
  lane_pick,
  spares_max,
  type DrawerAction,
} from './drawer_core'

function drawer() {
  let count = 0
  const core = new DrawerCore(() => `uuid-${++count}`)
  const written = (actions: DrawerAction[]) =>
    actions.flatMap((action) => (action.kind === 'write' ? [JSON.parse(action.line)] : []))
  return { core, written }
}

const job = (id: string, from: 'person' | 'agent' = 'person') => ({ id, from, text: `draw ${id}` })
const result = (words: string, subtype = 'success') => ({ type: 'result', subtype, result: words })
const step = (description: string) => ({
  type: 'assistant',
  message: { content: [{ type: 'tool_use', name: 'Bash', input: { description } }] },
})

test('the drawer draws one at a time, shows its steps and answers with its last words', () => {
  const { core, written } = drawer()
  const first = written(core.draw(job('a')))
  expect(first).toHaveLength(1)
  expect(first[0].message.content[0].text).toBe('draw a')
  expect(core.draw(job('b'))).toEqual([])
  expect(core.draw(job('a'))).toEqual([])
  expect(core.holding()).toEqual(['a', 'b'])
  expect(core.claude(step('Apply one edit'))).toEqual([
    { kind: 'step', id: 'a', text: 'Apply one edit' },
  ])
  expect(core.claude(step('Apply one edit'))).toEqual([])
  const ended = core.claude(result('A blue card, under the title.'))
  expect(ended[0]).toEqual({
    kind: 'done',
    id: 'a',
    text: 'A blue card, under the title.',
    failed: false,
  })
  expect(written(ended)[0].message.content[0].text).toBe('draw b')
  expect(core.in_hand()?.id).toBe('b')
  expect(core.claude(result('', 'error_during_execution'))[0]).toMatchObject({
    kind: 'done',
    id: 'b',
    failed: true,
  })
  expect(core.idle()).toBe(true)
})

test('a job that is more than drawing is handed up with why, and nothing is answered', () => {
  const { core } = drawer()
  core.draw(job('a'))
  expect(core.claude(result('HANDUP: it needs the test results.'))).toEqual([
    { kind: 'handed_up', id: 'a', why: 'it needs the test results.' },
  ])
  expect(core.idle()).toBe(true)
})

test('a stopped drawing is interrupted once and says nothing; one waiting is dropped', () => {
  const { core, written } = drawer()
  core.draw(job('a'))
  core.draw(job('b'))
  core.draw(job('c'))
  expect(core.stop('b')).toEqual([])
  expect(core.holding()).toEqual(['a', 'c'])
  const stopped = written(core.stop('a'))
  expect(stopped[0].request.subtype).toBe('interrupt')
  expect(core.stop('a')).toEqual([])
  expect(core.claude(step('Apply one edit'))).toEqual([])
  const ended = core.claude(result('', 'error_during_execution'))
  expect(ended.filter((action) => action.kind !== 'write')).toEqual([])
  expect(written(ended)[0].message.content[0].text).toBe('draw c')
})

test('the drawer holds a bounded queue and hands the overflow up', () => {
  const { core } = drawer()
  core.draw(job('first'))

  for (let n = 0; n < drawer_jobs_max; n++) expect(core.draw(job(`j${n}`))).toEqual([])

  expect(core.draw(job('over'))).toEqual([{ kind: 'handed_up', id: 'over', why: drawer_full }])
  expect(core.holding()).toHaveLength(drawer_jobs_max + 1)
})

test('a drawer that goes hands up everything it held', () => {
  const { core } = drawer()
  core.draw(job('a'))
  core.draw(job('b', 'agent'))
  expect(core.gone()).toEqual([
    { kind: 'handed_up', id: 'a', why: drawer_gone },
    { kind: 'handed_up', id: 'b', why: drawer_gone },
  ])
  expect(core.idle()).toBe(true)
})

test('a question before acting is asked, and answered to the drawer alone', () => {
  const { core, written } = drawer()
  core.draw(job('a'))
  const request = { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } }
  const asked = core.claude({ type: 'control_request', request_id: 'r1', request })
  expect(asked).toEqual([{ kind: 'ask', key: 'uuid-2', tool: 'Bash', input: { command: 'ls' } }])
  expect(core.answer('other', true)).toEqual([])
  const allowed = written(core.answer('uuid-2', true))
  expect(allowed[0].response).toMatchObject({ request_id: 'r1', response: { behavior: 'allow' } })
  expect(core.answer('uuid-2', true)).toEqual([])
})

function desk(draws: boolean) {
  const core = new DeskCore(() => 'uuid', 'Sprocket', draws, () => 'key-1')
  const request: HostRequest = { id: 'r1', state: 'received', text: 'add a card saying hello' }
  const asked = core.ask(request, 'Not working on anything.')
  const line = asked[0] as Extract<DeskAction, { kind: 'write' }>
  const words: string = JSON.parse(line.line).message.content[0].text
  return { core, request, words }
}

test('a desk beside a drawer may send a simple drawing to it; one without never does', () => {
  const routed = desk(true)
  expect(routed.words).toContain('DRAW alone')
  expect(routed.core.result({ type: 'result', subtype: 'success', result: 'DRAW' })).toEqual([
    { kind: 'draw', request: routed.request },
  ])
  const again = desk(true)
  expect(again.core.result({ type: 'result', subtype: 'success', result: 'PASS' })).toEqual([
    { kind: 'pass', request: again.request },
  ])
  const failed = desk(true)
  expect(failed.core.result({ type: 'result', subtype: 'error', result: 'DRAW' })).toEqual([
    { kind: 'pass', request: failed.request },
  ])
  const plain = desk(false)
  expect(plain.words).not.toContain('DRAW')
  expect(plain.core.result({ type: 'result', subtype: 'success', result: 'DRAW' })).toEqual([
    { kind: 'pass', request: plain.request },
  ])
})

test('the desk speaks as its agent, looks things up, and has a key to ask another agent', () => {
  const { words } = desk(false)
  const plain = words.replace(/\s+/gu, ' ')
  expect(words).toContain('The person says to you, Sprocket, on the board: add a card')
  expect(words).toContain('What you are doing now, each step with what it came back with:')
  expect(words).toContain('You are Sprocket, and to the person you and the thinker are one')
  expect(words).toContain('never "Sprocket is" or "the thinker is"')
  expect(plain).toContain('Look it up rather than say you cannot see it')
  expect(words).toContain('--idempotency-key key-1')
  expect(words).not.toMatch(/What Sprocket is doing|Sprocket's drawer/u)
  // What only the thinker knows it asks the thinker, and never says it cannot confirm.
  expect(plain).toContain('reply ASK: and your question')
  expect(plain).toContain('Ask rather than say you cannot confirm')
  expect(plain).not.toMatch(/refused|approval|only read/u)
})

const said = (result: string) => ({ type: 'result', subtype: 'success', result })
const written = (action: DeskAction | undefined): string =>
  JSON.parse((action as Extract<DeskAction, { kind: 'write' }>).line).message.content[0].text

test('the desk asks its thinker at work, and answers the person with its word', () => {
  const { core, request } = desk(false)
  const [consult, ...rest] = core.result(said('ASK: is the gate still running?'), true)
  expect(rest).toEqual([])
  expect(consult).toMatchObject({ kind: 'consult', request })
  const asked = written(consult)
  expect(asked).toContain('Your desk asks, so that it can answer the person now: is the gate')
  expect(asked).toContain('(The person said to it: "add a card saying hello")')
  expect(asked).toContain('begins "Desk:"')
  expect(core.waits()).toBe(true)
  // Nothing the desk prints while it waits ends the message; the next waits behind it.
  expect(core.result(said('ANSWER: early'), true)).toEqual([])
  expect(core.ask({ id: 'r2', state: 'received', text: 'and then?' }, 'brief')).toEqual([])
  const [told] = core.told('Yes, 3 of 15 jobs left.')
  expect(written(told)).toContain('The thinker answers: Yes, 3 of 15 jobs left.')
  expect(core.waits()).toBe(false)
  // A message is asked about once: a second ASK is passed on.
  const again = desk(false)
  again.core.result(said('ASK: one'), true)
  again.core.told('this')
  expect(again.core.result(said('ASK: two'), true)[0]).toEqual({ kind: 'pass', request })
  const [answer, next] = core.result(said('ANSWER: 3 of 15 jobs are left.'), true)
  const text = `3 of 15 jobs are left.\n\n${desk_mark}`
  expect(answer).toEqual({ kind: 'answer', id: 'r1', text })
  expect(written(next)).toContain('on the board: and then?')
})

test('a thinker that is free, or too long in a step, is not waited on', () => {
  // With no work in hand there is no step to read a question after: the thinker takes it.
  const free = desk(false)
  expect(free.core.result(said('ASK: how far?'), false)).toEqual([
    { kind: 'pass', request: free.request },
  ])
  const late = desk(false)
  late.core.result(said('ASK: how far?'), true)
  expect(written(late.core.told(null)[0])).toContain('The thinker has not answered yet')
  expect(late.core.told('too late')).toEqual([])
  // A desk that has gone leaves what it held, asked about or not, to the thinker.
  const gone = desk(false)
  gone.core.result(said('ASK: how far?'), true)
  expect(gone.core.gone()).toEqual([{ kind: 'pass', request: gone.request }])
  expect(gone.core.waits()).toBe(false)
})

test('a desk that asks before acting is answered as its agent is', () => {
  const { core } = desk(false)
  const request = { subtype: 'can_use_tool', tool_name: 'Bash', input: { command: 'ls' } }
  const asked = core.result({ type: 'control_request', request_id: 'q1', request })
  expect(asked).toEqual([{ kind: 'ask', key: 'uuid', tool: 'Bash', input: { command: 'ls' } }])
  expect(core.in_hand()).toBe('r1')
  expect(core.answer('other', true)).toEqual([])
  const allowed = JSON.parse((core.answer('uuid', true)[0] as { line: string }).line)
  expect(allowed.response).toMatchObject({ request_id: 'q1', response: { behavior: 'allow' } })
})

test("the record holds the thinker's words, steps and results; its desk word is read", () => {
  const text = { type: 'text', text: 'The gate is running. Next I merge.' }
  const input = { command: 'bun run gate', description: 'Run the gate' }
  const use = { type: 'tool_use', id: 't1', name: 'Bash', input }
  const spoke = { type: 'assistant', message: { content: [text, use] } }
  expect(record_lines(spoke)).toEqual([
    'I said: The gate is running. Next I merge.',
    'Step: Run the gate\n    $ bun run gate',
  ])
  const back = { type: 'tool_result', tool_use_id: 't1', content: 'a\n15 passed', is_error: true }
  expect(record_lines({ type: 'user', message: { content: [back] } })).toEqual([
    '  It failed: a; 15 passed',
  ])
  expect(record_lines({ type: 'user', isReplay: true, message: { content: [text] } })).toEqual([])
  expect(record_lines({ type: 'result', result: 'On main.' })).toEqual([
    'My turn ended. I answered: On main.',
  ])
  const word = { type: 'text', text: 'Noted.\nDesk: 3 jobs left,\nthen I merge.\n\nNow the build.' }
  expect(desk_word({ type: 'assistant', message: { content: [word] } })).toBe(
    '3 jobs left,\nthen I merge.',
  )
  expect(desk_word(spoke)).toBeNull()
  expect(desk_word({ type: 'result', result: 'Desk: no' })).toBeNull()
})

test("the desk's brief carries the thinker's latest words", () => {
  const core = new HostCore(() => 'u1')
  const [handed] = core.request({ id: 'r1', state: 'received', text: 'ship it' })
  expect(handed).toMatchObject({ kind: 'write' })
  core.claude({ type: 'user', isReplay: true, uuid: 'u1' })
  const text = { type: 'text', text: 'Waiting on the gate, then I merge.' }
  core.claude({ type: 'assistant', message: { content: [text] } })
  const words = "The thinker's latest words:\nWaiting on the gate, then I merge."
  expect(core.brief()).toContain(words)
})

test("the desk's answer is marked as the desk's, above any comments on shapes", () => {
  const plain = desk(false)
  expect(plain.core.result({ type: 'result', subtype: 'success', result: 'ANSWER: 3 left.' }))
    .toEqual([{ kind: 'answer', id: 'r1', text: `3 left.\n\n${desk_mark}` }])
  const pinned = desk(false)
  const said = 'ANSWER: Here.\n\nComments on shapes:\n1. [shape:a] this one'
  expect(pinned.core.result({ type: 'result', subtype: 'success', result: said })).toEqual([
    {
      kind: 'answer',
      id: 'r1',
      text: `Here.\n\n${desk_mark}\n\nComments on shapes:\n1. [shape:a] this one`,
    },
  ])
})

test("a drawing of the person's takes the kept drawer when free, a spare when not", () => {
  expect(lane_pick(true, 0)).toBe('kept')
  expect(lane_pick(true, spares_max)).toBe('kept')
  expect(lane_pick(false, 0)).toBe('spare')
  expect(lane_pick(false, spares_max - 1)).toBe('spare')
  // No more spares than the limit: past it a drawing waits its turn with the kept drawer.
  expect(lane_pick(false, spares_max)).toBe('kept')
  expect(lane_pick(null, 0)).toBe('kept')
  expect(() => lane_pick(false, spares_max + 1)).toThrow()
})

test('the desk sees attached pictures (with or without words) and answers or passes', () => {
  const crop = { session: 's1', width: 758, height: 1381, bytes: 1000, sha256: 'abc123' }
  const with_caption: HostRequest = {
    id: 'pic-1',
    state: 'received',
    text: '@Sprocket ',
    page: 'page:edit-1',
    page_name: 'Desk: what it could do',
    crop,
    pictures_count: 2,
  }
  const core = new DeskCore(() => 'uuid', 'Sprocket', true, () => 'key-1')
  const [asked] = core.ask(with_caption, 'Not working on anything.')
  const prompt = written(asked)
  expect(prompt).toContain('Sent from page "Desk: what it could do" (page:edit-1).')
  expect(prompt).toContain('It came with pictures (request pic-1).')
  expect(prompt).toContain('whiteboard-crop')
  expect(prompt).toContain('"sha256":"abc123"')
  expect(prompt).toContain('"pictures_count":2')
  // Passing hands the original request with its crop intact to the thinker.
  expect(core.result(said('PASS'))).toEqual([{ kind: 'pass', request: with_caption }])

  // A picture sent with no words at all still reaches the desk, which can answer directly.
  const wordless: HostRequest = { id: 'pic-2', state: 'received', crop }
  const [asked_wordless] = core.ask(wordless, 'Not working on anything.')
  const wordless_prompt = written(asked_wordless)
  expect(wordless_prompt).toContain('on the board: (no words)')
  expect(wordless_prompt).toContain('It came with pictures (request pic-2).')
  expect(core.result(said('ANSWER: I see the underscores in the screenshot.'))).toEqual([
    {
      kind: 'answer',
      id: 'pic-2',
      text: `I see the underscores in the screenshot.\n\n${desk_mark}`,
    },
  ])

  // Video and selection attachments are also passed through; wordless sketches still bypass desk.
  const with_video: HostRequest = {
    id: 'vid-1',
    state: 'received',
    text: 'look at this',
    video: { bytes: 500 },
  }
  const video_prompt = written(core.ask(with_video, 'brief')[0])
  expect(video_prompt).toContain('It came with a video (request vid-1)')
  core.result(said('PASS'))
  const plain_sketch: HostRequest = { id: 'sk-1', state: 'received', include_sketch: true }
  expect(core.ask(plain_sketch, 'brief')).toEqual([{ kind: 'pass', request: plain_sketch }])
})
