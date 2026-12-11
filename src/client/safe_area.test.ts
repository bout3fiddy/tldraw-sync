// The foot of the screen: the home bar's strip already keeps things off the edge, so a panel's
// own margin at its foot stands in for it, never on top of it: max(margin, inset), not their sum.
// Added together, every sheet, list and button at the foot sat 20 points too high on an iPad.

import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = import.meta.dir
const sheets = readdirSync(dir)
  .filter((name) => name.endsWith('.css'))
  .map((name) => ({ name, text: readFileSync(join(dir, name), 'utf8') }))

const stacked_inset = /env\(safe-area-inset-bottom\)\s*\+/

test('no margin is added to the bottom inset', () => {
  const stacked = sheets.flatMap(({ name, text }) =>
    text
      .split('\n')
      .flatMap((line, i) => (stacked_inset.test(line) ? [`${name}:${i + 1}`] : [])),
  )
  expect(stacked).toEqual([])
})
