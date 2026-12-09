// The models an agent may work with, as its own program names and describes them, and the one
// it starts with: what the board offers beside each agent, and what a page checks it reads.

import { assert } from './assert'
import { member_label_valid } from './board_member'

// A model's name as its program takes it, such as "fable" or "gpt-6.2-astra": never an option.
export const model_pattern = /^[a-z0-9][a-z0-9.-]{0,63}$/u

export type Thinker = { readonly id: string; readonly name: string; readonly about: string }

// For one agent: a few of its program's models, and the one it starts with, which is among them.
export type Thinkers = { readonly models: readonly Thinker[]; readonly chosen: string }

// Offered at most, newest first as the program orders them; the chosen one besides, when it is
// an older one.
export const thinkers_max = 3
export const thinker_name_max = 40
export const thinker_about_max = 160

// The offer as a page reads it from the board, or null when it is not one.
export function thinkers_checked(
  value: unknown,
  agents_max: number,
): Record<string, Thinkers> | null {
  assert(agents_max > 0, 'some agents may be offered')

  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null

  const entries = Object.entries(value)

  if (entries.length > agents_max) return null

  const offered: Record<string, Thinkers> = {}

  for (const [agent, thinkers] of entries) {
    if (!member_label_valid(agent) || !thinkers_valid(thinkers)) return null

    offered[agent] = thinkers
  }

  assert(Object.keys(offered).length === entries.length, 'every agent offered is read')
  return offered
}

function thinkers_valid(value: unknown): value is Thinkers {
  if (typeof value !== 'object' || value === null) return false

  const { models, chosen } = value as { models?: unknown; chosen?: unknown }

  if (!Array.isArray(models) || models.length === 0 || models.length > thinkers_max + 1) {
    return false
  }

  const valid = models.every(thinker_valid)
  return valid && models.some((model: Thinker) => model.id === chosen)
}

function thinker_valid(value: unknown): value is Thinker {
  if (typeof value !== 'object' || value === null) return false

  const { id, name, about } = value as { id?: unknown; name?: unknown; about?: unknown }
  return (
    typeof id === 'string' &&
    model_pattern.test(id) &&
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= thinker_name_max &&
    typeof about === 'string' &&
    about.length <= thinker_about_max
  )
}
