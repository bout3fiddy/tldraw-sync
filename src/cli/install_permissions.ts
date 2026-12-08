// Part of `tldraw-sync install`: how much agents started from a board may do without asking, asked
// of the person once, when their agents are first written. An agent that asks before every
// command stops a person who looked away; one that never asks can do anything. Auto, between
// them, is suggested: Claude's auto mode and Codex's own reviewer let the safe steps through and
// ask only of the rest.
import fs from 'node:fs'
import { assert } from '../shared/assert'
import { permissions_modes, type Permissions } from '../server/agents_config'

export const permissions_suggested: Permissions = 'auto'

export const permissions_question = [
  'How much may agents do without asking you first?',
  '  1  Auto: they go ahead, and a reviewer stops anything risky (suggested)',
  '  2  Ask: they ask you on the board before each command or change',
  '  3  Never ask: they do anything at all, unchecked (dangerous)',
].join('\n')

const prompt = 'Choose 1, 2 or 3, or press Return for 1: '
const tries_max = 3
const answer_bytes_max = 256

// One answer, as typed: a number, a mode's name, or nothing for the suggested one.
export function permissions_answer(text: string): Permissions | null {
  const answer = text.trim().toLowerCase()
  assert(answer.length <= answer_bytes_max, 'an answer is one short line')

  if (answer === '' || answer === '1' || answer === 'auto') return 'auto'
  if (answer === '2' || answer === 'ask') return 'ask'
  if (answer === '3' || answer === 'never' || answer === 'never-ask') return 'never-ask'
  return null
}

export type Terminal = {
  write(text: string): void
  // The next line typed, or null when there is none to read.
  line(): string | null
}

// Asks until an answer is one of the three, a few times at most, then takes the suggested one.
export function permissions_ask(terminal: Terminal): Permissions {
  terminal.write(`${permissions_question}\n`)

  for (let tries = 0; tries < tries_max; tries++) {
    terminal.write(prompt)
    const line = terminal.line()

    if (line === null) break

    const chosen = permissions_answer(line.slice(0, answer_bytes_max))

    if (chosen !== null) {
      assert(permissions_modes.includes(chosen), 'a known way of asking')
      return chosen
    }
  }

  terminal.write('\n')
  return permissions_suggested
}

// The person's terminal itself, as `curl … | sh` gives the install no input of its own: null
// when there is no terminal, as in a script, and then nobody is asked.
export function terminal_open(): (Terminal & { close(): void }) | null {
  let fd: number

  try {
    fd = fs.openSync('/dev/tty', 'r+')
  } catch {
    return null
  }

  return {
    write: (text) => void fs.writeSync(fd, text),
    line: () => {
      const bytes = Buffer.alloc(answer_bytes_max)
      let read = 0

      try {
        read = fs.readSync(fd, bytes, 0, bytes.length, null)
      } catch {
        return null
      }

      return read === 0 ? null : bytes.subarray(0, read).toString('utf8').split('\n')[0]!
    },
    close: () => fs.closeSync(fd),
  }
}
