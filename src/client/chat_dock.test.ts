import { expect, test } from 'bun:test'
import { crew_doing, crew_line, work_crews } from './chat_dock'
import type { Answer } from './chat_thread'

// An answer an agent has taken and not yet begun to write, as the tray holds it.
function taken(id: string, author: string | undefined, rest: Partial<Answer> = {}): Answer {
  return {
    type: 'answer',
    key: `${id}:answer`,
    lane: author ?? null,
    ...(author !== undefined && { author }),
    text: '',
    at_ms: 1_000,
    failed: false,
    canvas_revision: null,
    unread: false,
    writing: true,
    at_work: true,
    request: id,
    ...rest,
  }
}

const step = (at_ms: number, text: string) => ({ at_ms, text })

// The person sent three messages to Lichen while it worked, steering it: one job, one row.
test('messages steering one agent are one crew, its steps one list in the order taken', () => {
  const first = taken('a', 'Lichen', { status: 'Read the whiteboard', steps: [step(10, 'Read')] })
  const other = taken('b', 'Fern', { at_ms: 15, status: 'Draw', steps: [step(16, 'Draw')] })
  const second = taken('c', 'Lichen', { at_ms: 20, steps: [step(30, 'Find names')] })
  const third = taken('d', 'Lichen', { at_ms: 40, status: 'Record', steps: [step(50, 'Record')] })
  const crews = work_crews([first, other, second, third])

  expect(crews.map((crew) => crew.author)).toEqual(['Lichen', 'Fern'])
  expect(crews[0]!.answers).toEqual([first, second, third])
  expect(crews[0]!.steps.map((one) => one.text)).toEqual(['Read', 'Find names', 'Record'])
  expect(crew_line(crews[0]!)).toBe('Lichen · 3 messages · 3 steps')
  expect(crew_line(crews[1]!)).toBe('Fern · 1 step')
  expect(crew_doing(crews[0]!)).toBe('Record')
})

test('a crew says what it did last, that it waits on the person, or nothing yet', () => {
  const told = taken('a', 'Lichen', { status: 'Read', steps: [step(10, 'Read')] })
  const newer = taken('b', 'Lichen', { at_ms: 5, status: 'Write', steps: [step(20, 'Write')] })
  expect(crew_doing(work_crews([newer, told])[0]!)).toBe('Write')

  const question = { key: 'q', text: 'Run it?', choices: ['Allow', 'Deny'] }
  const asking = taken('c', 'Lichen', { question })
  expect(crew_doing(work_crews([told, asking])[0]!)).toBe('Waiting for you')

  const quiet = work_crews([taken('d', undefined, { at_work: false })])[0]!
  expect(crew_doing(quiet)).toBeUndefined()
  expect(crew_line(quiet)).toBe('Agent')
})
