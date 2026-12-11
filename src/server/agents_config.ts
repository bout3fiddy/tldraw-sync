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
import { model_pattern } from '../shared/agent_models'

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

  // The model of the drawer, which only draws: the desk sends it simple drawings and the agent
  // hands it its own. None without one.
  readonly drawer?: string

  // The model that does the work, as chosen on a board or written here; without one, the
  // program's own default.
  readonly model?: string
}

export const agents_max = 8
const agent_name_pattern = /^[A-Za-z][A-Za-z0-9 ]{0,23}$/

export function agents_config_path(): string {
  const base = process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), '.config')
  const file = path.join(base, 'tldraw-sync', 'agents.toml')
  assert(path.isAbsolute(file), 'the agents file has a definite place')
  return file
}

// The person's own words to every agent on every board, kept beside the agents file.
export const prompt_chars_max = 8000

export function prompt_config_path(): string {
  const file = path.join(path.dirname(agents_config_path()), 'prompt.md')
  assert(path.isAbsolute(file), 'the prompt file has a definite place')
  assert(path.dirname(file) === path.dirname(agents_config_path()), 'beside the agents file')
  return file
}

// The person's prompt, or none: no file, an empty one, and one that cannot be read are none.
export function prompt_read(file = prompt_config_path()): string | null {
  assert(path.isAbsolute(file), 'the prompt is read from a definite place')

  try {
    const text = fs.readFileSync(file, 'utf8').trim().slice(0, prompt_chars_max)
    assert(text.length <= prompt_chars_max, 'a prompt read is bounded')
    return text === '' ? null : text
  } catch {
    return null
  }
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

// The first of an agent's models that is not the name of one, said as the file's error.
function model_unnamed(name: string, models: Record<string, unknown>): { error: string } | null {
  assert(agent_name_pattern.test(name), 'an agent is named')

  for (const [key, value] of Object.entries(models)) {
    if (value === undefined || (typeof value === 'string' && model_pattern.test(value))) continue

    const such = key === 'model' ? 'fable' : key === 'drawer' ? 'sonnet' : 'haiku'
    return { error: `[${name}] ${key} is the name of a model, such as "${such}".` }
  }

  return null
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

    const { start, permissions = 'ask', folder = '~', transcriber, desk, drawer, model } = entry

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

    const unnamed = model_unnamed(name, { desk, drawer, model })

    if (unnamed !== null) return unnamed

    agents.push({
      name,
      start: start.trim(),
      permissions: permissions as Permissions,
      folder,
      ...(transcriber !== undefined && { transcriber: home(transcriber) }),
      ...(typeof desk === 'string' && { desk }),
      ...(typeof drawer === 'string' && { drawer }),
      ...(typeof model === 'string' && { model }),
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
// server, on the person's ChatGPT plan; Antigravity's agy through its stream-json, on the
// person's Google sign-in; anything else as Claude Code.
export function agent_speaks(agent: AgentConfig): 'claude' | 'codex' | 'agy' {
  const program = path.basename(agent.start.split(/\s+/u)[0]!)
  assert(program !== '', 'a command has a program')
  return program === 'codex' ? 'codex' : program === 'agy' ? 'agy' : 'claude'
}

// Antigravity's own command, as the person runs it, then how the host talks to it: lines of
// JSON each way. Headless agy cannot ask the person, so how it asks is set here: never, as it
// decides, or (ask) as its default, which refuses what it would have asked about.
export function agy_argv(agent: AgentConfig): string[] {
  assert(agent_speaks(agent) === 'agy', 'only agy is started this way')
  const words = agent.start.split(/\s+/u)
  const asking =
    agent.permissions === 'never-ask'
      ? ['--dangerously-skip-permissions']
      : ['--mode', agent.permissions === 'auto' ? 'auto' : 'default']
  const model = agent.model === undefined ? [] : ['--model', agent.model]
  const argv = [...words, '--input-format', 'stream-json', '--output-format', 'stream-json']
  assert(argv[0] === words[0], "the program is the person's own")
  const skips = asking.includes('--dangerously-skip-permissions')
  assert(skips === (agent.permissions === 'never-ask'), 'it skips asking only when told to')
  return [...argv, ...model, ...asking]
}

// How an agent asks before it acts: never, through the board, or as it decides.
function asking_argv(agent: AgentConfig): string[] {
  assert(permissions_modes.includes(agent.permissions), 'a known way of asking')
  assert(!/--(dangerously-skip-permissions|permission-mode)\b/u.test(agent.start), 'asked once')
  return agent.permissions === 'never-ask'
    ? ['--dangerously-skip-permissions']
    : [
        '--permission-mode',
        agent.permissions === 'auto' ? 'auto' : 'default',
        '--permission-prompt-tool',
        'stdio',
      ]
}

// Claude Code's own command, as the person runs it, then how the host talks to it, then how it
// asks: never, through the board, or as it decides. It may also read and write the folders
// named, beside the one it starts in.
export function claude_argv(
  agent: AgentConfig,
  system: string,
  folders: readonly string[] = [],
): string[] {
  const words = agent.start.split(/\s+/u)
  assert(words.length > 0 && words[0] !== '', 'a command has a program')
  const asking = asking_argv(agent)
  const model = agent.model === undefined ? [] : ['--model', agent.model]
  const added = folders.flatMap((folder) => ['--add-dir', folder])
  const argv = [...stream_argv(words), '--replay-user-messages', ...model, ...added, ...asking]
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

// Claude Code started only to say which models it offers: none of the person's own tools
// (MCP servers) started, and nothing kept of it.
export function claude_models_argv(agent: AgentConfig): string[] {
  assert(agent_speaks(agent) === 'claude', 'only Claude Code is asked this way')
  const words = agent.start.split(/\s+/u)
  const argv = [...stream_argv(words), '--no-session-persistence', '--strict-mcp-config']
  assert(argv[0] === words[0], "the program is the person's own")
  return argv
}

// The board's commands the desk may run without asking: those that read the board, and one that
// asks another agent of it. Any other command runs only if Claude Code finds it only reads.
export const desk_board_commands = [
  'whiteboard-map',
  'whiteboard-scene',
  'whiteboard-render',
  'whiteboard-ask',
] as const

// GitHub's commands that only read, so the desk can say how a gate run or a pull request
// stands. Not gh api, which can write.
export const desk_github_commands = [
  'run view',
  'run list',
  'pr view',
  'pr list',
  'pr checks',
  'issue view',
  'issue list',
] as const

// What the desk may do without asking: read and search any file, as its agent's work is often
// in a worktree outside its folders (a gate log in /tmp), and the commands above.
export const desk_allowed = [
  'Read',
  'Grep',
  'Glob',
  ...desk_board_commands.map((command) => `Bash(tldraw-sync ${command}:*)`),
  ...desk_github_commands.map((command) => `Bash(gh ${command}:*)`),
] as const

// The desk: the same command on a small model, which may only look, with no tools of the
// person's own (MCP servers) and no memory of its own between runs. It has a shell, asking in
// the default way: with no one to ask, a command that would write is refused, and git log,
// git status and the commands above run. It reads any file: reading changes nothing. A project's
// own settings are not read, so a project's allowed commands (npm install) do not reach it.
export function desk_argv(
  agent: AgentConfig,
  system: string,
  folders: readonly string[] = [],
): string[] {
  assert(agent.desk !== undefined, 'only an agent with a desk starts one')
  const words = agent.start.split(/\s+/u)
  assert(!agent.start.includes('--dangerously-skip-permissions'), 'a desk never skips asking')
  return [
    ...stream_argv(words),
    '--model',
    agent.desk,
    ...folders.flatMap((folder) => ['--add-dir', folder]),
    '--tools',
    'Bash,Read,Grep,Glob',
    '--allowedTools',
    desk_allowed.join(','),
    '--strict-mcp-config',
    '--setting-sources',
    'user',
    '--permission-mode',
    'default',
    '--no-session-persistence',
    '--append-system-prompt',
    system,
  ]
}

// The drawer: the same command on a small model, with the tools drawing takes (commands and
// files, so it can run the board's commands and write a part) and none of the person's own
// (MCP servers). It asks before it acts as its agent does, and keeps nothing between starts.
export const drawer_tools = 'Bash,Read,Write,Edit,Glob,Grep'

export function drawer_argv(
  agent: AgentConfig,
  system: string,
  folders: readonly string[] = [],
): string[] {
  assert(agent.drawer !== undefined, 'only an agent with a drawer starts one')
  assert(agent_speaks(agent) === 'claude', 'the drawer is Claude Code')
  const words = agent.start.split(/\s+/u)
  const argv = [
    ...stream_argv(words),
    '--model',
    agent.drawer,
    ...folders.flatMap((folder) => ['--add-dir', folder]),
    '--tools',
    drawer_tools,
    '--strict-mcp-config',
    ...asking_argv(agent),
    '--no-session-persistence',
  ]
  const skips = argv.includes('--dangerously-skip-permissions')
  assert(skips === (agent.permissions === 'never-ask'), 'it skips asking only when told to')
  return [...argv, '--append-system-prompt', system]
}

// The desk's back office: one run of its small model that is given words and answers in words,
// with no tools at all, none of the person's own, and nothing kept of it.
export function note_argv(agent: AgentConfig): string[] {
  assert(agent.desk !== undefined, 'only an agent with a desk writes notes')
  assert(agent_speaks(agent) === 'claude', 'notes are written by Claude Code')
  const words = agent.start.split(/\s+/u)
  const argv = [...words, '-p', '--model', agent.desk, '--tools', '', '--strict-mcp-config']
  assert(!argv.includes('--dangerously-skip-permissions'), 'a note never skips asking')
  return [...argv, '--no-session-persistence', '--output-format', 'text']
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

export function codex_thread(
  agent: AgentConfig,
  instructions: string,
  cwd = agent_folder(agent),
): CodexThread {
  assert(path.isAbsolute(cwd), 'Codex works in a definite folder')
  const asking = codex_asking[agent.permissions]
  const model = agent.model === undefined ? {} : { model: agent.model }
  const thread = { cwd, instructions, ...asking, ...model }
  assert(
    (thread.approval === 'never') === (agent.permissions === 'never-ask'),
    'it skips asking only when told to',
  )
  return thread
}

// The desk on Codex: the small model, which may only look, quickly, and keeps no history.
export function codex_desk_thread(
  agent: AgentConfig,
  instructions: string,
  cwd = agent_folder(agent),
): CodexThread {
  assert(agent.desk !== undefined, 'only an agent with a desk starts one')
  assert(path.isAbsolute(cwd), 'the desk looks in a definite folder')
  return {
    cwd,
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
  here: { codex: boolean; agy?: boolean; transcriber: string | null },
): string {
  assert(permissions_modes.includes(permissions), 'a known way of asking')
  const others = permissions_modes.filter((mode) => mode !== permissions)
  const shared = [
    `permissions = "${permissions}"   # or ${others.map((mode) => `"${mode}"`).join(', or ')}`,
    `folder = ${JSON.stringify(folder)}`,
    ...(here.transcriber === null ? [] : [`transcriber = ${JSON.stringify(here.transcriber)}`]),
  ]
  const chatgpt = ['', '[ChatGPT]', 'start = "codex"', ...shared]
  const antigravity = ['', '[Antigravity]', 'start = "agy"', ...shared]
  const text = [
    '# The agents you can start from a board. See `tldraw-sync install --help`.',
    '',
    '[Claude]',
    'start = "claude"',
    ...shared,
    'desk = "haiku"   # answers quick questions while Claude works; remove for none',
    'drawer = "sonnet"   # draws simple drawings at once, and big ones Claude hands it',
    ...(here.codex ? chatgpt : []),
    ...(here.agy === true ? antigravity : []),
    '',
  ].join('\n')
  const agents = agents_parse(text)
  const count = 1 + (here.codex ? 1 : 0) + (here.agy === true ? 1 : 0)
  assert(Array.isArray(agents) && agents.length === count, 'it reads back')
  assert(
    agents.every((agent) => agent.permissions === permissions),
    'they ask as chosen',
  )
  return text
}

// A table's header, [Name] or ["Name"], read for the name it opens.
const header_pattern = /^\s*\[\s*(?:"([^"\\]*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*\]\s*(?:#.*)?$/u

const header_name = (line: string) => {
  const found = header_pattern.exec(line)
  return found === null ? null : (found[1] ?? found[2] ?? found[3])!
}

// The agents file with one line of one agent's table set, as the person would have written it:
// that line changed, or added after the table's last line, and every other line as it was. Null
// when the file does not read back the same but for that one value, so that a file laid out in
// a way not foreseen here is never rewritten.
function agents_line_set(
  text: string,
  name: string,
  key: 'model' | 'permissions',
  value: string,
  said: string,
): string | null {
  assert(agent_name_pattern.test(name), 'an agent is named')
  assert(said.startsWith(`${key} = "${value}"`), 'the line says the value')
  const before = agents_parse(text)

  if (!Array.isArray(before) || !before.some((agent) => agent.name === name)) return null

  const lines = text.split('\n')
  const first = lines.findIndex((line) => header_name(line) === name)

  if (first < 0) return null

  const next = lines.findIndex((line, at) => at > first && /^\s*\[/u.test(line))
  const end = next < 0 ? lines.length : next
  assert(end > first, 'a table ends after its header')
  const written = new RegExp(`^\\s*${key}\\s*=`, 'u')
  const at = lines.findIndex((line, at) => at > first && at < end && written.test(line))

  if (at >= 0) {
    lines[at] = said
  } else {
    let last = end - 1

    while (last > first && lines[last]!.trim() === '') last--

    lines.splice(last + 1, 0, said)
  }

  const changed = lines.join('\n')
  const after = agents_parse(changed)
  const plain = (agent: AgentConfig) => JSON.stringify({ ...agent, [key]: undefined })
  const same =
    Array.isArray(after) &&
    after.length === before.length &&
    after.every((agent, index) => {
      const was = before[index]!
      const now = agent.name === name ? value : was[key]
      return plain(agent) === plain(was) && agent[key] === now
    })

  if (!same) return null

  assert(changed.includes(said), 'the line is written')
  return changed
}

export function agents_model_set(text: string, name: string, model: string): string | null {
  assert(agent_name_pattern.test(name), 'an agent is named')
  assert(model_pattern.test(model), 'a model is named')
  const said = `model = "${model}"   # does the work; chosen on a board`
  return agents_line_set(text, name, 'model', model, said)
}

// How an agent asks, set as install writes it, with the other ways beside it.
export function agents_permissions_set(
  text: string,
  name: string,
  permissions: Permissions,
): string | null {
  assert(agent_name_pattern.test(name), 'an agent is named')
  assert(permissions_modes.includes(permissions), 'a known way of asking')
  const others = permissions_modes.filter((mode) => mode !== permissions)
  const said = `permissions = "${permissions}"   # or ${others.map((m) => `"${m}"`).join(', or ')}`
  return agents_line_set(text, name, 'permissions', permissions, said)
}

// The agents file changed and kept. False when it cannot be read, written, or safely changed.
function agents_save(file: string, change: (text: string) => string | null): boolean {
  assert(path.isAbsolute(file), 'the agents file is written in a definite place')

  try {
    const text = fs.readFileSync(file, 'utf8')
    const changed = change(text)

    if (changed === null) return false

    if (changed === text) return true

    assert(Array.isArray(agents_parse(changed)), 'what is written reads as agents')

    // Written whole beside it, then moved over it, so a reader never sees half a file.
    const mode = fs.statSync(file).mode & 0o777
    const temporary = `${file}.${process.pid}.set`
    fs.writeFileSync(temporary, changed, { mode })
    fs.renameSync(temporary, file)
    return true
  } catch {
    return false
  }
}

// The agent's model kept in the agents file for its next start. False when the file cannot be
// read, written, or safely changed: the agent still starts with the model, only not kept.
export function agents_model_save(name: string, model: string, file = agents_config_path()) {
  assert(agent_name_pattern.test(name), 'an agent is named')
  assert(model_pattern.test(model), 'a model is named')
  return agents_save(file, (text) => agents_model_set(text, name, model))
}

// How the agent asks, kept in the agents file for its next start, as chosen in Settings.
export function agents_permissions_save(
  name: string,
  permissions: Permissions,
  file = agents_config_path(),
) {
  assert(agent_name_pattern.test(name), 'an agent is named')
  assert(permissions_modes.includes(permissions), 'a known way of asking')
  return agents_save(file, (text) => agents_permissions_set(text, name, permissions))
}
