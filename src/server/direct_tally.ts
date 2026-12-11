// How many meetings (direct.ts) ended each way, kept across restarts: how often a device away
// reached this computer by a line of its own, and how often it could not, by the reason its
// person was told. Counts and nothing else: no address, no device, no time. Read it with
// `cat <data>/direct_tally.json`.

import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'
import { why_words } from '../shared/direct_why'
import type { Ended } from './direct'

export const tally_name = 'direct_tally.json'

export type Tally = Readonly<Record<Ended, number>>

const ends = ['opened', ...Object.keys(why_words)] as readonly Ended[]

// What is kept, or all zeroes where nothing is, or what is there cannot be read.
export function tally_read(directory: string): Tally {
  assert(path.isAbsolute(directory), 'the tally is kept in the data directory')
  let kept: Record<string, unknown> = {}
  try {
    const read: unknown = JSON.parse(fs.readFileSync(path.join(directory, tally_name), 'utf8'))
    if (read !== null && typeof read === 'object' && !Array.isArray(read)) {
      kept = read as Record<string, unknown>
    }
  } catch {
    // None kept yet, or one cut short: counting begins again.
  }
  const count = (end: Ended) => {
    const value = kept[end]
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0
  }
  const tally = Object.fromEntries(ends.map((end) => [end, count(end)])) as Tally
  assert(Object.keys(tally).length === ends.length, 'every end is counted')
  return tally
}

// Counts one meeting's end. A tally that cannot be written costs the count, never the meeting.
export function tally_keep(directory: string, log: (line: string) => void): (how: Ended) => void {
  assert(path.isAbsolute(directory), 'the tally is kept in the data directory')
  const tally = { ...tally_read(directory) }
  return (how) => {
    assert(ends.includes(how), 'a meeting ends one of the ways known')
    tally[how] += 1
    const file = path.join(directory, tally_name)
    try {
      fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(tally, null, 2)}\n`, { mode: 0o600 })
      fs.renameSync(`${file}.tmp`, file)
    } catch (error) {
      log(`direct: the tally was not kept: ${(error as Error).message.slice(0, 120)}`)
    }
  }
}
