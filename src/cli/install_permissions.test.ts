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

test('the agents are told in one line, and a voice flag needs its key', async () => {
  const { agents_line, voice_from } = await import('./install')
  const agent = { start: 'claude', folder: '~', permissions: 'auto' as const }
  expect(agents_line([{ ...agent, name: 'Claude' }], null)).toBe(
    'Agents: Claude, going ahead past a reviewer',
  )
  const both = [
    { ...agent, name: 'Claude' },
    { ...agent, name: 'ChatGPT', start: 'codex', permissions: 'ask' as const },
  ]
  expect(agents_line(both, '/nowhere/agents.toml')).toBe(
    'Agents: Claude and ChatGPT, going ahead past a reviewer or asking before each step ' +
      '(as set before)',
  )
  expect(voice_from(undefined, 'x')).toBeNull()
  expect(voice_from('here', undefined)).toEqual({ hear: 'here' })
  expect(voice_from('groq', 'gsk_0123456789abcdef')).toEqual({
    hear: 'groq',
    key: 'gsk_0123456789abcdef',
  })
  expect(voice_from('groq', undefined)).toBe('refused')
  expect(voice_from('groq', 'two words')).toBe('refused')
  expect(voice_from('loud', 'gsk_0123456789abcdef')).toBe('refused')
})
