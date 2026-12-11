// The flag list itself: what a switch says against what a build says, a damaged file, and the
// ways in each feature names.

import { expect, test } from 'bun:test'
import { commands } from '../cli/help'
import {
  feature_named,
  feature_names,
  feature_of_command,
  feature_of_place,
  feature_of_route,
  feature_on,
  features,
  features_now,
  switched_parse,
} from './features'

test("a feature is on as the build has it, unless this computer's switch says otherwise", () => {
  for (const name of feature_names) {
    expect(feature_on(name, {})).toBe(features[name].on)
    expect(feature_on(name, { [name]: false })).toBe(false)
    expect(features_now({ [name]: false })[name]).toBe(false)
  }

  expect(feature_on('packs', { packs: true })).toBe(true)
  expect(feature_named('packs')).toBe('packs')
  expect(feature_named('constructor')).toBeNull()
})

test('a damaged switch file switches nothing: only known names with true or false do', () => {
  expect(switched_parse('')).toEqual({})
  expect(switched_parse('{"packs":')).toEqual({})
  expect(switched_parse('[]')).toEqual({})
  expect(switched_parse('null')).toEqual({})
  expect(switched_parse('{"packs":"off","other":false}')).toEqual({})
  expect(switched_parse('{"packs":false}')).toEqual({ packs: false })
})

test("a route, a command and a place are found by their feature, and the app's own by none", () => {
  expect(feature_of_route('/api/packs')).toBe('packs')
  expect(feature_of_route('/api/packs/get')).toBe('packs')
  expect(feature_of_route('/api/packsmore')).toBeNull()
  expect(feature_of_route('/api/settings')).toBeNull()
  expect(feature_of_command('pack-give')).toBe('packs')
  expect(feature_of_command('session-list')).toBeNull()
  expect(feature_of_place('packs')).toBe('packs')
  expect(feature_of_place('home')).toBeNull()
})

test('every flag names commands there are, a real day to decide by, and a feature to need', () => {
  for (const name of feature_names) {
    const flag = features[name]

    for (const command of flag.commands) expect(commands as readonly string[]).toContain(command)

    for (const route of flag.routes) expect(route).toMatch(/^\/api\/[a-z]+$/)

    expect(flag.asked).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(flag.decide_by > flag.asked).toBe(true)
    expect(flag.needs === null || feature_named(flag.needs) !== null).toBe(true)
    expect(flag.needs).not.toBe(name)
  }

  // Every command named for packs is behind the flag: a new one cannot be left open.
  const pack_commands = commands.filter((command) => command.startsWith('pack-'))
  expect(pack_commands.map(feature_of_command)).toEqual(pack_commands.map(() => 'packs'))
})
