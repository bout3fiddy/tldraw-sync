// The drawer between a host and the small model that draws, driven with the lines Claude Code
// prints over stream-json, and the desk as the switchboard that sends it work.

import { expect, test } from 'bun:test'
import { DeskCore, desk_mark, type DeskAction, type HostRequest } from './agent_host_core'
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
  expect(words).toContain('The person says to you, Sprocket, on the board: add a card')
  expect(words).toContain('What you are doing now, each step with what it came back with:')
  expect(words).toContain('You are Sprocket: say I')
  expect(words.replace(/\s+/gu, ' ')).toContain('Look it up rather than say you cannot see it')
  expect(words).toContain('--idempotency-key key-1')
  expect(words).not.toMatch(/What Sprocket is doing|Sprocket's drawer/u)
  // What it is refused is the thinker's: no one can approve it, so it never asks for that.
  expect(words.replace(/\s+/gu, ' ')).toContain('never ask the person for approval')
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
