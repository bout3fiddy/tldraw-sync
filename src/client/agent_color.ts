// Each agent of a board has a colour of its own, by its place among the board's agents: its
// name beside the field and over its answers are the same colour. A board with one agent, or
// an agent no longer on the board, keeps the board's own agent colour.

import type { CSSProperties } from 'react'

// Pressed-plant colours: dark enough to read as words on the card, and told apart by hue.
// Ochre, plum, woad, then three more. The first is the board's own.
export const agent_colors = ['#946a1e', '#6e3f5c', '#3f5a80', '#2f6f6a', '#9a4a2a', '#5a5f2a']

// An agent's place among the board's agents; the first place for one not on the board.
export function agent_place(name: string | undefined, agents: readonly string[]): number {
  return Math.max(name === undefined ? -1 : agents.indexOf(name), 0)
}

export function agent_color(name: string | undefined, agents: readonly string[]): string {
  return agent_colors[agent_place(name, agents) % agent_colors.length]!
}

// Sets the agent colour for everything drawn inside one element.
export const agent_tint = (name: string | undefined, agents: readonly string[]) =>
  ({ '--agent': agent_color(name, agents) }) as CSSProperties
