import { expect, test } from 'bun:test'
import { binding_word, primer, primer_chars_max } from './agent_primer'

const binding = '/Users/someone/Projects/git/tldraw-sync/data/agents/0123456789abcdef-x.binding'

// The binding was written into each of a dozen commands, so a Mac whose path was a few
// characters longer took the primer past its budget and the host stopped before the agent
// joined: no agent started in the tests, whose boards sit in a long temporary folder.
test('a binding of any length is named once, and every agent starts', () => {
  for (const file of [binding, `/private/var/folders/${'x'.repeat(900)}/agent.binding`]) {
    const text = primer(file)
    expect(text.split(file)).toHaveLength(2)
    expect(text).toContain(`Your binding is ${file}`)
  }
})

test('every command names the binding by its word', () => {
  const commands = (line: string) => line.includes('tldraw-sync whiteboard')
  const lines = primer(binding).split('\n').filter(commands)
  expect(lines.length).toBeGreaterThanOrEqual(12)
  for (const line of lines) expect(line).toContain(`--binding ${binding_word}`)
})

// What an agent reads before its first stroke stays within its budget, the binding apart.
test('the primer’s own words stay within their budget', () => {
  expect(primer(binding).length - binding.length).toBeLessThanOrEqual(primer_chars_max)
})
