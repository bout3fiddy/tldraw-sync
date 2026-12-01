import { expect, test } from 'bun:test'
import { agent_color, agent_colors } from './agent_color'

test('each agent of a board keeps one colour, and a stranger the board’s own', () => {
  const agents = ['Agent', 'acme', 'FastBridge']
  const colors = agents.map((name) => agent_color(name, agents))
  expect(new Set(colors).size).toBe(3)
  expect(colors[0]).toBe(agent_colors[0]!)
  expect(agent_color('gone', agents)).toBe(agent_colors[0]!)
  expect(agent_color(undefined, agents)).toBe(agent_colors[0]!)
  expect(agent_color('acme', [])).toBe(agent_colors[0]!)
  expect(new Set(agent_colors).size).toBe(agent_colors.length)
})
