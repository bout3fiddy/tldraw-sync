// The agents a person can start from a board, each as they set it up once with `install`: what
// it is called, the command that starts it, whether it asks before it acts, and the folder it
// works in. One file per person, `~/.config/tldraw-sync/agents.toml`; nothing here is shared.
//
//   [Claude]
//   start = "claude"
//   permissions = "never-ask"   # or "ask", or "auto"
//   folder = "~/Projects/git/tldraw-sync"
//
//   [ChatGPT]
//   start = "codex"
//   permissions = "never-ask"
//   folder = "~/Projects/git/tldraw-sync"

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assert } from '../shared/assert'
import { toml_parse } from '../runtime/runtime'
import type { CodexThread } from '../cli/codex_bridge'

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
    parsed = toml_parse(text)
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

// The program an agent starts with decides how the host talks to it: Codex through its app
// server, on the person's ChatGPT plan; anything else as Claude Code.
export function agent_speaks(agent: AgentConfig): 'claude' | 'codex' {
  const program = agent.start.split(/\s+/u)[0]!
  assert(program !== '', 'a command has a program')
  return path.basename(program) === 'codex' ? 'codex' : 'claude'
}

// Claude Code's own command, as the person runs it, then how the host talks to it, then how it
// asks: never, through the board, or as it decides.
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

// Codex's own command, as the person runs it, serving the host instead of a terminal.
export function codex_argv(agent: AgentConfig): string[] {
  assert(agent_speaks(agent) === 'codex', 'only Codex has an app server')
  return [...agent.start.split(/\s+/u), 'app-server']
}

// How Codex asks, for each way of asking: never, with nothing walled off, as the person's
// `--dangerously-bypass-approvals-and-sandbox`; past its own reviewer first, as the person's
// `--approve-for-me`, as Claude's auto mode is; or before anything not known safe.
const codex_asking = {
  'never-ask': { approval: 'never', sandbox: 'danger-full-access' },
  auto: { approval: 'on-request', sandbox: 'workspace-write', reviewer: 'auto_review' },
  ask: { approval: 'untrusted', sandbox: 'workspace-write' },
} as const satisfies Record<Permissions, Pick<CodexThread, 'approval' | 'sandbox' | 'reviewer'>>

export function codex_thread(agent: AgentConfig, instructions: string): CodexThread {
  const thread = { cwd: agent_folder(agent), instructions, ...codex_asking[agent.permissions] }
  assert(
    (thread.approval === 'never') === (agent.permissions === 'never-ask'),
    'it skips asking only when told to',
  )
  return thread
}

// The desk on Codex: the small model, which may only look, quickly, and keeps no history.
export function codex_desk_thread(agent: AgentConfig, instructions: string): CodexThread {
  assert(agent.desk !== undefined, 'only an agent with a desk starts one')
  const folder = agent_folder(agent)
  return {
    cwd: folder,
    instructions,
    approval: 'never',
    sandbox: 'read-only',
    model: agent.desk,
    effort: 'low',
    ephemeral: true,
  }
}

// What install writes when there is no file yet: Claude, and ChatGPT when Codex is here, each
// asking first unless told otherwise, and hearing recordings with the transcriber if there is one.
export function agents_default(
  permissions: Permissions,
  folder: string,
  here: { codex: boolean; transcriber: string | null },
): string {
  assert(permissions_modes.includes(permissions), 'a known way of asking')
  const others = permissions_modes.filter((mode) => mode !== permissions)
  const shared = [
    `permissions = "${permissions}"   # or ${others.map((mode) => `"${mode}"`).join(', or ')}`,
    `folder = ${JSON.stringify(folder)}`,
    ...(here.transcriber === null ? [] : [`transcriber = ${JSON.stringify(here.transcriber)}`]),
  ]
  const chatgpt = ['', '[ChatGPT]', 'start = "codex"', ...shared]
  const text = [
    '# The agents you can start from a board. See `tldraw-sync install --help`.',
    '',
    '[Claude]',
    'start = "claude"',
    ...shared,
    'desk = "haiku"   # answers quick questions while Claude works; remove for none',
    ...(here.codex ? chatgpt : []),
    '',
  ].join('\n')
  const agents = agents_parse(text)
  assert(Array.isArray(agents) && agents.length === (here.codex ? 2 : 1), 'it reads back')
  assert(
    agents.every((agent) => agent.permissions === permissions),
    'they ask as chosen',
  )
  return text
}
