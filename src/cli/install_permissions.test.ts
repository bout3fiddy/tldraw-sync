// The install asks once how much agents may do without asking, and never leaves the person
// without an answer: a typo is asked again, and silence takes the suggested way.
import { expect, test } from 'bun:test'
import { permissions_answer, permissions_ask } from './install_permissions'
import type { Terminal } from './install_terminal'

function typed(lines: (string | null)[]): Terminal & { shown: string } {
  const terminal = {
    shown: '',
    write: (text: string) => void (terminal.shown += text),
    line: () => (lines.length === 0 ? null : lines.shift()!),
    hidden: () => {},
  }
  return terminal
}

test('a number, a name or Return chooses a way of asking', () => {
  expect(permissions_answer('')).toBe('auto')
  expect(permissions_answer(' 1 ')).toBe('auto')
  expect(permissions_answer('2')).toBe('ask')
  expect(permissions_answer('ASK')).toBe('ask')
  expect(permissions_answer('3')).toBe('never-ask')
  expect(permissions_answer('never')).toBe('never-ask')
  expect(permissions_answer('4')).toBeNull()
  expect(permissions_answer('yes')).toBeNull()
})

test('the question is shown once, and a typo is asked again', () => {
  const terminal = typed(['x', '3'])
  expect(permissions_ask(terminal)).toBe('never-ask')
  expect(terminal.shown.match(/How much may agents do/g)).toHaveLength(1)
  expect(terminal.shown.match(/Choose 1, 2 or 3/g)).toHaveLength(2)
  expect(terminal.shown).toContain('(dangerous)')
})

test('no answer, or typo after typo, takes the suggested auto', () => {
  expect(permissions_ask(typed([null]))).toBe('auto')
  expect(permissions_ask(typed(['x', 'y', 'z', '2']))).toBe('auto')
})
