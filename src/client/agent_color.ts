// Each agent of a board has a colour of its own, by its place among the board's agents: its
// name beside the field and over its answers are the same colour. A board with one agent, or
// an agent no longer on the board, keeps the board's own agent colour.

import type { CSSProperties } from 'react'

// Dark enough to read as words on paper, and told apart by hue. The first is the board's own.
export const agent_colors = ['#6a4fd0', '#0b7a75', '#b4491c', '#1f6fb5', '#a8327e', '#5f7313']

export function agent_color(name: string | undefined, agents: readonly string[]): string {
  const place = name === undefined ? -1 : agents.indexOf(name)
  return agent_colors[Math.max(place, 0) % agent_colors.length]!
}

// Sets the agent colour for everything drawn inside one element.
export const agent_tint = (name: string | undefined, agents: readonly string[]) =>
  ({ '--agent': agent_color(name, agents) }) as CSSProperties
