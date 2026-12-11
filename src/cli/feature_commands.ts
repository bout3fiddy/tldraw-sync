// The feature commands: see the flagged features and switch one on or off on this computer
// (shared/features.ts). And the one refusal of every command that belongs to a feature
// switched off, so no command of its own need ask.

import path from 'node:path'
import { assert } from '../shared/assert'
import {
  feature_named,
  feature_names,
  feature_of_command,
  feature_on,
  features,
  type Feature,
} from '../shared/features'
import { context_home } from './board_context'
import { data_directory, repo_root } from './board_process'
import type { Options } from './commands'
import { feature_switch, features_switched } from './features_kept'
import { failure, success, type Outcome } from './output'

const command_list = 'tldraw-sync feature-list'

const home = () => context_home(data_directory(), path.join(repo_root, 'data'))

type Shown = {
  readonly name: Feature
  readonly on: boolean
  readonly switched: boolean | null
  readonly decide_by: string
  readonly overdue: boolean
}

// `today` is the day as its date is written, 2026-12-11: such dates sort as their days do.
export function features_shown(from: string, today: string): Shown[] {
  assert(/^\d{4}-\d{2}-\d{2}$/.test(today), 'a day is written as its date')
  const switched = features_switched(from)
  const shown = feature_names.map((name) => ({
    name,
    on: feature_on(name, switched),
    switched: switched[name] ?? null,
    decide_by: features[name].decide_by,
    overdue: features[name].decide_by < today,
  }))
  assert(shown.length === feature_names.length, 'every feature is shown')
  return shown
}

function line(shown: Shown): string {
  const state = shown.on ? 'on' : 'off'
  const whose = shown.switched === null ? 'as released' : 'switched here'
  const when = shown.overdue ? 'overdue, was to be decided by' : 'decide by'
  const say = `${state.padEnd(4)} ${whose.padEnd(14)}`
  return `  ${shown.name.padEnd(16)}  ${say}  ${when} ${shown.decide_by}`
}

export function feature_list(now = new Date()): Outcome {
  const shown = features_shown(home(), now.toISOString().slice(0, 10))
  const count = `${shown.length} flagged ${shown.length === 1 ? 'feature' : 'features'}:`
  const quiet = shown.map((one) => `${one.name} ${one.on ? 'on' : 'off'}`).join('\n')
  return success('features', [count, ...shown.map(line)].join('\n'), quiet, { features: shown })
}

// Switches the feature --name names on or off on this computer, from the next thing asked.
export function feature_switched(options: Options, on: boolean): Outcome {
  const command = on ? 'feature-on' : 'feature-off'
  const name = options.name === null ? null : feature_named(options.name)

  if (name === null) {
    const message = `Name a flagged feature with --name: ${feature_names.join(', ')}.`
    return failure('usage_error', message, { action: 'run', command: command_list })
  }

  const now = feature_switch(home(), name, on)
  assert(!now || on, 'a feature switched off is off')
  const needs = features[name].needs
  const held = on && !now ? `, but stays off while ${needs} is off` : ''
  const human = `${name} is switched ${on ? 'on' : 'off'} on this computer now${held}.`
  return success(on ? 'feature_on' : 'feature_off', human, command, { name, on: now })
}

// The refusal of a command whose feature is switched off, or null for the app's own commands
// and those of a feature that is on.
export function command_refusal(command: string, from = home()): Outcome | null {
  const feature = feature_of_command(command)

  if (feature === null || feature_on(feature, features_switched(from))) return null

  const message = `This computer has ${feature} switched off.`
  const back = `tldraw-sync feature-on --name ${feature}`
  assert(features[feature].commands.some((known) => known === command), 'the command is its own')
  return failure('feature_off', message, { action: 'run', command: back })
}
