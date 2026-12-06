// The agents a person can start from a board, each as they set it up once with `install`: what
// it is called, the command that starts it, whether it asks before it acts, and the folder it
// works in. One file per person, `~/.config/tldraw-sync/agents.toml`; nothing here is shared.
//
//   [Claude]
//   start = "claude"
//   permissions = "never-ask"   # or "ask", or "auto"
//   folder = "~/Projects/git/tldraw-sync"

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert } from '../shared/assert'

export const permissions_modes = ['ask', 'auto', 'never-ask'] as const
export type Permissions = (typeof permissions_modes)[number]

export type AgentConfig = {
  readonly name: string
  readonly start: string
  readonly permissions: Permissions
  readonly folder: string

  // A program that hears a recording and prints its words, for the listener: see
  // whiteboard-listen --help. Without one, the agent hears recordings itself.
  readonly transcriber?: string

  // The model of the desk that answers quick questions while the agent works, or none.
  readonly desk?: string
}

export const agents_max = 8
const agent_name_pattern = /^[A-Za-z][A-Za-z0-9 ]{0,23}$/

export function agents_config_path(): string {
  const base = process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config')
  const file = path.join(base, 'tldraw-sync', 'agents.toml')
  assert(path.isAbsolute(file), 'the agents file has a definite place')
  return file
}

const home = (folder: string) =>
  folder === '~' || folder.startsWith('~/') ? path.join(os.homedir(), folder.slice(1)) : folder

// Every agent the file names, in its order, or why the file cannot be used. No file is no agents.
export function agents_read(file = agents_config_path()): AgentConfig[] | { error: string } {
  assert(path.isAbsolute(file), 'the agents file is read from a definite place')
  let text: string

  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []

    return { error: `Cannot read ${file}.` }
  }

  return agents_parse(text)
}

export function agents_parse(text: string): AgentConfig[] | { error: string } {
  let parsed: Record<string, unknown>

  try {
    parsed = Bun.TOML.parse(text) as Record<string, unknown>
  } catch {
    return { error: 'The agents file is not TOML.' }
  }

  const agents: AgentConfig[] = []

  for (const [name, value] of Object.entries(parsed)) {
    if (!agent_name_pattern.test(name)) return { error: `"${name}" is not a name to show.` }

    const entry = value as Record<string, unknown> | null

    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { error: `[${name}] is not a table.` }
    }

    const { start, permissions = 'ask', folder = '~', transcriber, desk } = entry

    if (typeof start !== 'string' || start.trim() === '') {
      return { error: `[${name}] needs start, the command that starts it.` }
    }

    if (!permissions_modes.includes(permissions as Permissions)) {
      return { error: `[${name}] permissions is one of ${permissions_modes.join(', ')}.` }
    }

    if (typeof folder !== 'string' || !path.isAbsolute(home(folder))) {
      return { error: `[${name}] folder is a full path or starts with ~.` }
    }

    if (transcriber !== undefined && (typeof transcriber !== 'string' || transcriber === '')) {
      return { error: `[${name}] transcriber is the path of a program.` }
    }

    if (desk !== undefined && (typeof desk !== 'string' || !/^[a-z0-9.-]{1,64}$/u.test(desk))) {
      return { error: `[${name}] desk is the name of a model, such as "haiku".` }
    }

    agents.push({
      name,
      start: start.trim(),
      permissions: permissions as Permissions,
      folder,
      ...(transcriber !== undefined && { transcriber: home(transcriber) }),
      ...(desk !== undefined && { desk }),
    })
  }

  if (agents.length > agents_max) return { error: `Name up to ${agents_max} agents.` }

  assert(
    agents.every((agent) => agent.start !== ''),
    'every agent has a command',
  )
  assert(new Set(agents.map((a) => a.name)).size === agents.length, 'each name is one agent')
  return agents
}

export function agent_folder(agent: AgentConfig): string {
  const folder = home(agent.folder)
  assert(path.isAbsolute(folder), 'an agent works in a definite folder')
  return folder
}

// Only Claude Code is started by the host for now. Its own command, as the person runs it,
// then how the host talks to it, then how it asks: never, through the board, or as it decides.
export function claude_argv(agent: AgentConfig, system: string): string[] {
  const words = agent.start.split(/\s+/u)
  assert(words.length > 0 && words[0] !== '', 'a command has a program')
  const asking =
    agent.permissions === 'never-ask'
      ? ['--dangerously-skip-permissions']
      : [
          '--permission-mode',
          agent.permissions === 'auto' ? 'auto' : 'default',
          '--permission-prompt-tool',
          'stdio',
        ]
  const argv = [...stream_argv(words), '--replay-user-messages', ...asking]
  const skips = argv.includes('--dangerously-skip-permissions')
  assert(skips === (agent.permissions === 'never-ask'), 'it skips asking only when told to')
  return [...argv, '--append-system-prompt', system]
}

// The person's own command, then how the host talks to it: lines of JSON each way.
function stream_argv(words: readonly string[]): string[] {
  assert(words.length > 0 && words[0] !== '', 'a command has a program')
  const argv = [...words, '-p', '--input-format', 'stream-json']
  assert(argv[0] === words[0], "the program is the person's own")
  return [...argv, '--output-format', 'stream-json', '--verbose']
}

// The desk: the same command on a small model, which may only look, with no tools of the
// person's own (MCP servers) and no memory of its own between runs.
export function desk_argv(agent: AgentConfig, system: string): string[] {
  assert(agent.desk !== undefined, 'only an agent with a desk starts one')
  const words = agent.start.split(/\s+/u)
  assert(!agent.start.includes('--dangerously-skip-permissions'), 'a desk never skips asking')
  return [
    ...stream_argv(words),
    '--model',
    agent.desk,
    '--tools',
    'Read,Grep,Glob',
    '--strict-mcp-config',
    '--permission-mode',
    'default',
    '--no-session-persistence',
    '--append-system-prompt',
    system,
  ]
}

// What install writes when there is no file yet: Claude, asking first unless told otherwise.
export function agents_default(permissions: Permissions, folder: string): string {
  assert(permissions_modes.includes(permissions), 'a known way of asking')
  const text = [
    '# The agents you can start from a board. See `tldraw-sync install --help`.',
    '',
    '[Claude]',
    'start = "claude"',
    `permissions = "${permissions}"   # or ${permissions_modes
      .filter((mode) => mode !== permissions)
      .map((mode) => `"${mode}"`)
      .join(', or ')}`,
    `folder = ${JSON.stringify(folder)}`,
    'desk = "haiku"   # answers quick questions while Claude works; remove for none',
    '',
  ].join('\n')
  const agents = agents_parse(text)
  assert(Array.isArray(agents) && agents.length === 1, 'what install writes reads back')
  assert(agents[0]!.permissions === permissions, 'it asks as the person chose')
  return text
}
