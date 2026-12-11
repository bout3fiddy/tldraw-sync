// This computer's switches on disk, and the command line's side of a flag: what the list shows
// and the one refusal of every command of a feature switched off.

import { afterEach, beforeEach, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { feature_names, features } from '../shared/features'
import { command_refusal, features_shown } from './feature_commands'
import { feature_is_on, feature_switch, features_file, features_switched } from './features_kept'

let home = ''

beforeEach(() => {
  home = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'features-')), 'home')
})

afterEach(() => {
  fs.rmSync(path.dirname(home), { recursive: true })
})

test('no file is no switch; a switch is kept, read back, and leaves the others alone', () => {
  expect(features_switched(home)).toEqual({})
  expect(features_switched(null)).toEqual({})
  expect(feature_is_on('packs', home)).toBe(features.packs.on)

  expect(feature_switch(home, 'packs', false)).toBe(false)
  expect(features_switched(home)).toEqual({ packs: false })
  expect(feature_is_on('packs', home)).toBe(false)
  expect(feature_is_on('packs', null)).toBe(features.packs.on)

  expect(feature_switch(home, 'packs', true)).toBe(true)
  expect(JSON.parse(fs.readFileSync(features_file(home), 'utf8'))).toEqual({ packs: true })
})

test('a damaged or overlong switch file switches nothing', () => {
  fs.mkdirSync(home, { recursive: true })
  fs.writeFileSync(features_file(home), '{"packs": fal')
  expect(features_switched(home)).toEqual({})

  fs.writeFileSync(features_file(home), `{"packs":false,"pad":"${'x'.repeat(8192)}"}`)
  expect(features_switched(home)).toEqual({})
  expect(feature_is_on('packs', home)).toBe(features.packs.on)
})

test('every command of a feature switched off is refused, and none of any other', () => {
  for (const name of feature_names) {
    for (const command of features[name].commands) {
      feature_switch(home, name, true)
      expect(command_refusal(command, home)).toBeNull()

      feature_switch(home, name, false)
      const refused = command_refusal(command, home)
      expect(refused).toMatchObject({ kind: 'failure', code: 'feature_off' })
      expect(JSON.stringify(refused)).toContain(`tldraw-sync feature-on --name ${name}`)
    }
  }

  expect(command_refusal('session-list', home)).toBeNull()
  expect(command_refusal('feature-on', home)).toBeNull()
})

test('the list shows each feature, whose say it is, and one past its day as overdue', () => {
  expect(features_shown(home, '2026-12-11')).toEqual(
    feature_names.map((name) => ({
      name,
      on: features[name].on,
      switched: null,
      decide_by: features[name].decide_by,
      overdue: false,
    })),
  )
  feature_switch(home, 'packs', false)
  const late = features_shown(home, '2999-01-01').find((one) => one.name === 'packs')
  expect(late).toMatchObject({ on: false, switched: false, overdue: true })
})
