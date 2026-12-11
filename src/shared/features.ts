// The features still in doubt, each behind a flag: a name here, whether a build has it on, and
// the ways into it. A flag is temporary. It ends when the person keeps the feature, and its
// line is taken away, or drops it, and the code goes with the line. What is not in doubt has
// no line: it is the app.
//
// A feature is closed at the four places that hand out work, never at each use: the server
// refuses its routes (http_features.ts), the command line its commands (feature_commands.ts),
// the page shows none of its places (features_data.ts), and what its agents are told is asked
// of `feature_on` where it is read. Take a name off this list and the build fails at each of
// them: that is the map for removing it.

import { assert } from './assert'

type Flag = {
  // Whether a build has it on, where this computer's own switch says nothing.
  readonly on: boolean

  // When it was put behind a flag, and the day by which to keep it or drop it.
  readonly asked: string
  readonly decide_by: string

  // A flagged feature it is built on: off while that one is off.
  readonly needs: string | null

  // Its ways in. A route is its own path and every path under it.
  readonly routes: readonly string[]
  readonly commands: readonly string[]
  readonly places: readonly string[]
}

export const features = {
  packs: {
    on: true,
    asked: '2026-12-11',
    decide_by: '2027-01-11',
    needs: null,
    routes: ['/api/packs'],
    commands: ['pack-list', 'pack-get', 'pack-remove', 'pack-give', 'pack-take'],
    places: ['packs'],
  },
  follow: {
    on: false,
    asked: '2026-12-11',
    decide_by: '2027-01-11',
    needs: null,
    routes: ['/api/follow'],
    commands: [],
    places: [],
  },
  todos: {
    on: false,
    asked: '2026-12-11',
    decide_by: '2027-01-11',
    needs: null,
    routes: ['/api/todos'],
    commands: ['todo-list', 'todo-suggest', 'todo-add'],
    places: [],
  },
  // The chat's own composer at the foot of an ask's sheet, on Home and a project's page.
  ask_reply: {
    on: false,
    asked: '2026-12-11',
    decide_by: '2027-01-11',
    needs: null,
    routes: [],
    commands: [],
    places: [],
  },
  // Board-scoped guest multiplayer: 1-time QR, Knock-to-Admit, guest gate, and Draft & Approve.
  multiplayer: {
    on: false,
    asked: '2026-12-11',
    decide_by: '2027-01-11',
    needs: null,
    routes: ['/api/multiplayer'],
    commands: [],
    places: [],
  },
} as const satisfies Record<string, Flag>

export type Feature = keyof typeof features
export const feature_names = Object.keys(features) as Feature[]

// This computer's own switches: only the features its person switched, on or off.
export type Switched = Partial<Record<Feature, boolean>>
export type FeaturesNow = Record<Feature, boolean>

export const features_file_bytes_max = 4096

export const feature_named = (name: string): Feature | null =>
  feature_names.find((known) => known === name) ?? null

// Whether a feature is on: as this computer switched it, else as the build has it, and never
// while a feature it is built on is off.
export function feature_on(name: Feature, switched: Switched): boolean {
  assert(feature_names.includes(name), 'a feature asked after is on the list')
  let flag: Flag = features[name]
  let asked: Feature = name

  for (let depth = 0; depth < feature_names.length; depth++) {
    assert(depth === 0 || asked !== name, 'no feature is built on itself')

    if (!(switched[asked] ?? flag.on)) return false

    const needs = flag.needs === null ? null : feature_named(flag.needs)

    if (needs === null) return true

    asked = needs
    flag = features[needs]
  }

  assert(false, 'what a feature is built on ends within the list')
}

export function features_now(switched: Switched): FeaturesNow {
  const now = {} as FeaturesNow

  for (const name of feature_names) now[name] = feature_on(name, switched)

  const said = (name: Feature) => !now[name] || (switched[name] ?? features[name].on)
  assert(Object.keys(now).length === feature_names.length, 'every feature is said')
  assert(feature_names.every(said), 'a feature that is on was switched on or released on')
  return now
}

// The switches as their file holds them. The file is the person's to edit and may be damaged:
// what is not a known name with true or false is passed by, and the build's own say stands.
export function switched_parse(text: string): Switched {
  assert(text.length <= features_file_bytes_max, 'the switches read are bounded')
  const switched: Switched = {}
  let read: unknown

  try {
    read = JSON.parse(text)
  } catch {
    return switched
  }

  if (read === null || typeof read !== 'object' || Array.isArray(read)) return switched

  for (const name of feature_names) {
    const value = (read as Record<string, unknown>)[name]

    if (typeof value === 'boolean') switched[name] = value
  }

  assert(Object.keys(switched).length <= feature_names.length, 'only known features are switched')
  return switched
}

function feature_with(way: 'routes' | 'commands' | 'places', named: string): Feature | null {
  assert(named.length > 0, 'a way in has a name')
  const under = (route: string) => named === route || named.startsWith(`${route}/`)
  const found = feature_names.find((name) => {
    const ways: readonly string[] = features[name][way]
    return way === 'routes' ? ways.some(under) : ways.includes(named)
  })
  assert(found === undefined || feature_names.includes(found), 'a found feature is on the list')
  return found ?? null
}

// The feature a route, a command or a place of the page belongs to, or null for the app's own.
export const feature_of_route = (pathname: string) => feature_with('routes', pathname)
export const feature_of_command = (command: string) => feature_with('commands', command)
export const feature_of_place = (place: string) => feature_with('places', place)
