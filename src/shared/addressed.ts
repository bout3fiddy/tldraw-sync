// A message that opens with @ and an agent's name is for that agent alone. The name is one
// of the board's own, whole, in any case: words that name no agent are words for everyone.

import { assert } from './assert'

export const agents_shown_max = 32

const wordlike = /[\p{L}\p{N}_]/u

// The agent a message names, as the board spells it.
export function addressed_to(text: string | undefined, names: readonly string[]): string | null {
  assert(Array.isArray(names), 'the agents of a board are listed')
  assert(names.every((name) => name.length > 0), 'an agent has a name')
  const said = (text ?? '').trimStart()

  if (!said.startsWith('@')) return null

  const rest = said.slice(1).toLowerCase()
  let found: string | null = null

  for (const name of names) {
    const after = rest.charAt(name.length)
    const whole = rest.startsWith(name.toLowerCase()) && !wordlike.test(after)

    // Of two names where one begins the other, the longer is the one written out.
    if (whole && name.length > (found?.length ?? 0)) found = name
  }

  assert(found === null || names.includes(found), 'only an agent of this board is named')
  return found
}

// The names a message being typed could still become: what follows a lone @ so far.
export function address_matches(text: string, names: readonly string[]): readonly string[] {
  assert(Array.isArray(names), 'the agents of a board are listed')

  if (!text.startsWith('@') || text.includes('\n') || addressed_to(text, names) !== null) return []

  const typed = text.slice(1).toLowerCase()
  const matches = names.filter((name) => name.toLowerCase().startsWith(typed))
  assert(matches.length <= names.length, 'a match is one of the names')
  return matches
}

// The message, addressed to this agent in place of whoever it named, or to no one.
export function address_set(text: string, names: readonly string[], name: string | null): string {
  assert(name === null || names.includes(name), 'only an agent of this board is named')
  const held = addressed_to(text, names)
  const typing = address_matches(text, names).length > 0 || text === '@'
  const said = held !== null ? text.trimStart().slice(held.length + 1) : typing ? '' : text
  const words = said.trimStart()
  assert(words.length <= text.length, 'addressing adds no words')
  return name === null ? words : `@${name} ${words}`
}
