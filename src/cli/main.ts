#!/usr/bin/env bun

// The `yink` command. `bun link` in the repository puts it on the PATH, so it runs from
// any folder; every path it uses itself is relative to the repository, never to the current
// folder. A path it is given is read from the folder it runs in, as a shell would.

import '../runtime/yink_env'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { assert } from '../shared/assert'
import { fetch_drawing, serve, start, status, stop, type Options } from './commands'
import { next_main } from './listen_spool'
import { listen_main } from './whiteboard_listen'
import { agent_host_main } from './agent_host'
import { install_main, pair_main, unpair_main } from './install'
import { update_main } from './update'
import { script_try_main } from './script_try'
import { whiteboard } from './whiteboard_commands'
import { uuid_v7 } from '../runtime/runtime'
import { commands, help_commands, help_top, type Command } from './help'
import { failure, outcome_print, type Outcome, type OutputMode } from './output'
import { command_refusal, feature_list, feature_switched } from './feature_commands'
import { todo_add, todo_list, todo_suggest } from './todo_commands'
import { pack_fetch, pack_given, pack_list, pack_removed } from './pack_commands'
import { project_create, project_list, project_move, session_move } from './project_commands'
import { session_create, session_list, session_rename } from './session_commands'
import { board_id_pattern, board_name_clean } from '../shared/board_session'
import { tailnet_discovery } from '../server/tailnet'
import { board_name_length_max } from '../shared/constants'
import package_json from '../../package.json'

const options_common = {
  json: { type: 'boolean' },
  quiet: { type: 'boolean', short: 'q' },
  help: { type: 'boolean', short: 'h' },
} as const

// An explicit identity, or resolve the home board once at the start of the command.
const option_session = { session: { type: 'string' } } as const

const string_option = { type: 'string' } as const
const bound = { ...options_common, binding: string_option }
const selection = { ...options_common, owner: string_option, target: string_option }
const options_by_command = {
  'whiteboard-wake': { ...bound, receiver: string_option },
  'whiteboard-directives': { ...bound, 'workflow-version': string_option },
  'whiteboard-members': { ...options_common, ...option_session },
  'whiteboard-join': {
    ...options_common, ...option_session, label: string_option, out: string_option,
  },
  'whiteboard-revoke': {
    ...options_common, ...option_session, member: string_option, revision: string_option,
  },
  'whiteboard-replace': { ...options_common, ...option_session, member: string_option,
    revision: string_option, label: string_option, out: string_option },
  'whiteboard-inspect': selection,
  'whiteboard-attach': {
    ...selection, revision: string_option, leave: string_option,
    displace: string_option, interrupt: string_option, out: string_option,
  },
  'whiteboard-link': {
    ...options_common,
    protocol: string_option,
    binding: string_option,
    owner: string_option,
    out: string_option,
    native: { type: 'boolean' },
  },
  'whiteboard-say': {
    ...bound,
    message: string_option,
    'message-file': string_option,
    'idempotency-key': string_option,
  },
  'whiteboard-ask': {
    ...bound,
    to: string_option,
    board: string_option,
    message: string_option,
    'message-file': string_option,
    'idempotency-key': string_option,
    event: string_option,
    wait: string_option,
  },
  'whiteboard-draw': {
    ...bound,
    message: string_option,
    'message-file': string_option,
    wait: string_option,
  },
  'whiteboard-crop': {
    ...bound,
    out: string_option,
    event: string_option,
    picture: string_option,
  },
  'whiteboard-voice': { ...bound, out: string_option, event: string_option },
  'whiteboard-video': { ...bound, out: string_option, event: string_option },
  'whiteboard-take': { ...bound, out: string_option, take: string_option },
  'whiteboard-scene': { ...bound, out: string_option, area: string_option, page: string_option },
  'whiteboard-map': { ...bound, page: string_option, find: string_option },
  'whiteboard-edit': { ...bound, file: string_option, 'dry-run': { type: 'boolean' } },
  'whiteboard-picture': { ...bound, file: string_option, page: string_option },
  'whiteboard-render': {
    ...bound, shapes: string_option, area: string_option, page: string_option,
    out: string_option, 'no-open': { type: 'boolean' },
  },
  'whiteboard-show': {
    ...bound, file: string_option, lines: string_option, language: string_option,
    x: string_option, y: string_option, rows: string_option, page: string_option,
  },
  'whiteboard-poll': { ...bound, protocol: string_option },
  'whiteboard-ack': {
    ...bound,
    event: string_option,
    state: string_option,
    message: string_option,
    'message-file': string_option,
    draft: string_option,
    heard: string_option,
    said: string_option,
    stream: { type: 'boolean' },
    at: string_option,
  },
  start: { ...options_common, port: { type: 'string' }, 'no-open': { type: 'boolean' } },
  fetch: {
    ...options_common,
    ...option_session,
    out: { type: 'string' },
    'no-open': { type: 'boolean' },
  },
  status: { ...options_common, ...option_session },
  stop: options_common,
  serve: { ...options_common, port: { type: 'string' } },
  'session-list': options_common,
  'session-create': { ...options_common, name: { type: 'string' }, project: { type: 'string' } },
  'session-move': {
    ...options_common,
    ...option_session,
    project: { type: 'string' },
    loose: { type: 'boolean' },
  },
  'project-list': options_common,
  'project-create': { ...options_common, name: { type: 'string' }, in: { type: 'string' } },
  'project-move': {
    ...options_common,
    project: { type: 'string' },
    in: { type: 'string' },
    top: { type: 'boolean' },
  },
  'pack-list': options_common,
  'pack-get': { ...options_common, name: { type: 'string' } },
  'pack-remove': { ...options_common, name: { type: 'string' } },
  'pack-give': { ...options_common, ...option_session, name: { type: 'string' } },
  'pack-take': { ...options_common, ...option_session, name: { type: 'string' } },
  'feature-list': options_common,
  'feature-on': { ...options_common, name: { type: 'string' } },
  'feature-off': { ...options_common, name: { type: 'string' } },
  'todo-list': { ...options_common, project: string_option },
  'todo-suggest': {
    ...bound,
    title: string_option,
    note: string_option,
    due: string_option,
    key: string_option,
    event: string_option,
    replace: string_option,
  },
  'todo-add': {
    ...bound,
    title: string_option,
    note: string_option,
    due: string_option,
    key: string_option,
    project: string_option,
    'requested-by': string_option,
  },
  'session-rename': { ...options_common, ...option_session, name: { type: 'string' } },
} as const

async function main(argv: readonly string[]): Promise<number> {
  const mode: OutputMode = argv.includes('--json')
    ? 'json'
    : argv.includes('--quiet') || argv.includes('-q')
      ? 'quiet'
      : 'human'
  const [name, ...rest] = argv

  if (name === undefined || name === 'help' || name === '--help' || name === '-h') {
    const topic = commands.find((command) => command === rest[0])
    console.log(topic === undefined ? help_top : help_commands[topic])
    return 0
  }

  if (name === '--version') {
    console.log(package_json.version)
    return 0
  }

  const command = commands.find((candidate) => candidate === name)

  if (command === undefined) {
    return outcome_print(usage_error(`Unknown command "${name}".`, 'yink --help'), mode)
  }

  // Each command explains itself, whatever else is on its line.
  if (rest.includes('--help') || rest.includes('-h')) {
    console.log(help_commands[command])
    return 0
  }

  if (command === 'whiteboard-listen') return listen_main(rest)

  if (command === 'agent-host') return agent_host_main(rest)

  if (command === 'install') return install_main(rest)

  if (command === 'update') return update_main(rest)

  if (command === 'pair') return pair_main()

  if (command === 'unpair') return unpair_main()

  if (command === 'whiteboard-next') return next_main(rest, help_commands[command])

  if (command === 'script-try') return script_try_main(rest)

  if (command === 'whiteboard-key') {
    console.log(uuid_v7())
    return 0
  }

  const parsed = arguments_parse(command, rest)

  if ('outcome' in parsed) return outcome_print(parsed.outcome, mode)

  if (parsed.help) {
    console.log(help_commands[command])
    return 0
  }

  const outcome = await command_run(command, parsed.options)
  const exit_code = outcome_print(outcome, mode)

  // A serving board keeps the process alive; -1 tells the caller not to exit.
  return command === 'serve' && outcome.kind === 'success' ? -1 : exit_code
}

type Parsed = { options: Options; help: boolean } | { outcome: Outcome }

type Unparsed =
  | 'whiteboard-listen'
  | 'whiteboard-next'
  | 'agent-host'
  | 'install'
  | 'pair'
  | 'unpair'
  | 'update'
  | 'script-try'
  | 'whiteboard-key'
type Parsable = Exclude<Command, Unparsed>

function arguments_parse(command: Parsable, rest: string[]): Parsed {
  const help_command = `yink ${command} --help`
  const action = command === 'whiteboard-wake' && !rest[0]?.startsWith('-') ? rest.shift() : null
  let values: Record<string, string | boolean | undefined>

  try {
    values = parseArgs({
      args: [...rest],
      options: options_by_command[command],
      allowPositionals: false,
      strict: true,
    }).values as Record<string, string | boolean | undefined>
  } catch (error) {
    const message = (error as Error).message.replace(/\.?$/, '.')
    return { outcome: usage_error(message, help_command) }
  }

  let port: number | null = null

  if (typeof values.port === 'string') {
    port = Number(values.port)

    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      const message = '--port must be a whole number from 1 to 65535.'
      return { outcome: usage_error(message, help_command) }
    }
  }

  const session = typeof values.session === 'string' ? values.session : null

  if (session !== null && !board_id_pattern.test(session)) {
    const message = '--session takes an id from session-list: 16 hex digits, or default.'
    return { outcome: usage_error(message, help_command) }
  }

  const name =
    typeof values.name === 'string' ? board_name_clean(values.name, board_name_length_max) : null

  if (typeof values.name === 'string' && name === null) {
    const message = `--name takes 1 to ${board_name_length_max} characters on one line.`
    return { outcome: usage_error(message, help_command) }
  }

  if (command.startsWith('whiteboard-') || command.startsWith('todo-')) paths_resolve(values)

  const options: Options = {
    ...(action ? { wake_action: action } : {}),
    ...Object.fromEntries(Object.entries(values).filter(([, value]) => typeof value === 'string')),
    port,
    no_open: values['no-open'] === true,
    ...(values.stream === true && { stream: true }),
    ...(values['dry-run'] === true && { dry_run: true }),
    ...(values.loose === true && { loose: true }),
    ...(values.top === true && { top: true }),
    out: typeof values.out === 'string' ? values.out : null,
    terminal: process.stdout.isTTY === true && values.json !== true && values.quiet !== true,
    file: typeof values.file === 'string' ? values.file : null,
    session,
    name,
  }
  assert(options.port === null || options.port > 0, 'a parsed port is positive')
  return { options, help: values.help === true }
}

// A binding or output path given relative is taken from the folder the command runs in, as a
// shell would, and then checked as the absolute path it names. Templates print it absolute.
function paths_resolve(values: Record<string, string | boolean | undefined>): void {
  for (const name of ['binding', 'out']) {
    const given = values[name]

    if (typeof given === 'string' && given !== '') values[name] = path.resolve(given)
  }
}

// A feature switched off has no commands: asked here once, for every flagged command there is.
async function command_run(command: Command, options: Options): Promise<Outcome> {
  return command_refusal(command) ?? command_open(command, options)
}

async function command_open(command: Command, options: Options): Promise<Outcome> {
  if (command.startsWith('whiteboard-')) return whiteboard(command, options)

  if (command === 'feature-list') return feature_list()

  if (command === 'feature-on') return feature_switched(options, true)

  if (command === 'feature-off') return feature_switched(options, false)

  if (command === 'todo-list') return todo_list(options)

  if (command === 'todo-suggest') return todo_suggest(options)

  if (command === 'todo-add') return todo_add(options)

  if (command === 'start') return start(options)

  if (command === 'fetch') return fetch_drawing(options)

  if (command === 'status') return status(options, tailnet_discovery())

  if (command === 'session-list') return session_list()

  if (command === 'session-create') return session_create(options)

  if (command === 'session-rename') return session_rename(options)

  if (command === 'session-move') return session_move(options)

  if (command === 'project-list') return project_list()

  if (command === 'project-create') return project_create(options)

  if (command === 'project-move') return project_move(options)

  if (command === 'pack-list') return pack_list()

  if (command === 'pack-get') return pack_fetch(options)

  if (command === 'pack-remove') return pack_removed(options)

  if (command === 'pack-give') return pack_given(options, true)

  if (command === 'pack-take') return pack_given(options, false)

  if (command === 'stop') return stop()

  assert(command === 'serve', 'every command is dispatched')
  return serve(options)
}

function usage_error(message: string, help_command: string): Outcome {
  return failure('usage_error', message, { action: 'fix_usage', command: help_command })
}

const exit_code = await main(process.argv.slice(2))

if (exit_code >= 0) process.exit(exit_code)
