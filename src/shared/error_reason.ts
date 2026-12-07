// Why something failed, said on one line and kept short, for a caller who reports it onward:
// the thrown message only, never a stack.

import { assert } from './assert'

export const reason_characters_max = 400

export function error_reason(error: unknown, characters_max = reason_characters_max): string {
  assert(Number.isSafeInteger(characters_max) && characters_max >= 16, 'a reason has room')

  const message = error instanceof Error ? error.message : String(error)
  const line = message.replace(/\s+/gu, ' ').trim()
  const characters = Array.from(line === '' ? 'No reason was given' : line)
  const reason =
    characters.length <= characters_max
      ? characters.join('')
      : `${characters.slice(0, characters_max - 1).join('')}…`
  assert(Array.from(reason).length <= characters_max, 'a reason is bounded')
  assert(!/[\r\n]/u.test(reason), 'a reason is one line')
  return reason
}

// The reason as a sentence of a failure's message, which ends in a full stop.
export function reason_sentence(reason: string): string {
  assert(reason.length > 0, 'a reason says something')
  const sentence = reason.endsWith('.') ? reason : `${reason}.`
  assert(sentence.endsWith('.'), 'a sentence ends in a full stop')
  return sentence
}
