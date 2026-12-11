// What an agent a host runs knows of the board before its first request: the commands it will
// use, its binding named once for them, the rules of working on a board, and the essentials of
// an edit. It is made from the CLI's own directives and help each time an agent starts, so an
// agent always reads the CLI it runs, and nothing on disk has to be kept up to date.

import path from 'node:path'
import { assert } from '../shared/assert'
import { context_home } from './board_context'
import { data_directory, repo_root } from './board_process'
import { feature_is_on } from './features_kept'
import { edit_essentials } from './help'
import { directives, working_rules } from './whiteboard_directives'

// The primer's own words are held to a budget, so that what an agent reads before its first
// stroke does not grow back to the help it replaced. The binding is apart from it: its path is
// as long as the Mac makes it, and is said once. Each command names it by this word.
export const primer_chars_max = 9000
export const binding_word = '<binding>'

// The commands of the work itself, by what they do: joining, listening and acknowledging are
// the host's.
const commands = [
  ['find where words are (without --find: every page’s regions, as now)', 'map'],
  ['read one area’s records and hashes, into a file it names', 'scene_area'],
  ['read the whole scene, into a file it names', 'scene'],
  ['apply one edit', 'edit'],
  ['see what you drew (or --area=<x,y,w,h> --page <page:id>)', 'render'],
  ['mark the shapes you are working on', 'working_at'],
  ['save a picture the request carries', 'crop'],
  ['save a recording', 'voice'],
  ['save a video', 'video'],
  ['show a file on the canvas', 'show'],
  ['say something unasked', 'say'],
  ['ask another agent of the board', 'ask'],
] as const

// The capabilities an agent needs at hand, as the directives say them.
const capabilities_kept = [
  'name what was asked',
  'pin comments to shapes',
  'make and name pages',
  'see what you drew',
]

export function primer(
  binding_file: string,
  home: string | null = context_home(data_directory(), path.join(repo_root, 'data')),
): string {
  assert(binding_file !== '' && !binding_file.includes('\n'), 'a binding is one path')
  const outcome = directives(binding_word)
  assert(outcome.kind === 'success', 'the directives are made')
  const { argv, capabilities } = outcome.data as {
    argv: Record<string, string[]>
    capabilities: { name: string; how: string }[]
  }
  const lines = commands.map(([what, key]) => {
    const words = argv[key]
    assert(words !== undefined, 'every command named is in the directives')
    return `  ${what}: ${words.join(' ')}`
  })
  if (feature_is_on('todos', home)) {
    lines.push(
      `  suggest a human-only follow-up (errand, approval, date; max 1/turn, 2/board): ` +
        `tldraw-sync todo-suggest --binding ${binding_word} --title <words> ` +
        `[--due YYYY-MM-DD] [--key <topic>] [--event <id>] --json`,
      `  add a to-do when the person explicitly asks for one: ` +
        `tldraw-sync todo-add --binding ${binding_word} --requested-by <event-id> ` +
        `--title <words> [--due YYYY-MM-DD] --json`,
    )
  }
  const kept = capabilities.filter((capability) => capabilities_kept.includes(capability.name))
  assert(kept.length === capabilities_kept.length, 'every capability named is in the directives')
  const text = [
    'How to work on the board, from tldraw-sync itself: enough to read it, draw, see what you',
    'drew and answer, so read no help for those. For a script, view controls, a take, or a',
    'refusal you cannot read, see `tldraw-sync <command> --help`.',
    '',
    `Your binding is ${binding_file}: put it for ${binding_word} in the commands.`,
    'Commands (substitute whole arguments; run them without a shell):',
    ...lines,
    '',
    working_rules.join(' '),
    '',
    ...kept.map((capability) => `To ${capability.name}: ${capability.how}`),
    '',
    'Editing:',
    edit_essentials,
    '',
    'An edit answers with the hashes of what it wrote and the next base_sequence: build the next',
    'edit from them, and read the scene again only to see what others changed. A render reports',
    "each shape's box, {id, type, x, y, w, h} in page units: check words and overlaps there.",
  ].join('\n')
  assert(text.length - binding_file.length <= primer_chars_max, 'the primer stays short')
  return text
}
