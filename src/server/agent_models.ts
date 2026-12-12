// The models an agent may work with, as its own program lists them today, so that the board
// offers what Claude Code or Codex offers and nothing written here goes stale: Claude Code
// answers its initialize with its models, Codex's app server answers model/list. A few are
// offered, in the program's own order, leaving out its default alias, the older ones it keeps
// apart and the desk's small model; the one chosen is the agent's own model, or the one its
// program would use. Each program is asked again an hour on, and at once when its agent or the
// program's own settings change.

import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { assert } from '../shared/assert'
import {
  model_pattern,
  thinker_about_max,
  thinker_name_max,
  thinkers_max,
  type Thinker,
  type Thinkers,
} from '../shared/agent_models'
import {
  agent_folder,
  agent_speaks,
  claude_models_argv,
  codex_argv,
  type AgentConfig,
} from './agents_config'

// A model as its program lists it, and whether the program keeps it apart from those it offers.
type Listing = Thinker & { readonly apart: boolean }

// What a program lists, in its order, and the model it uses unless told otherwise.
export type Listed = { readonly models: readonly Listing[]; readonly usual: string }

export const ask_ms = 20_000
export const fresh_ms = 60 * 60_000
export const retry_ms = 60_000

type Entry = Record<string, unknown>
const is_entry = (value: unknown): value is Entry =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function listing(id: unknown, name: unknown, about: unknown, apart: boolean): Listing | null {
  if (typeof id !== 'string' || !model_pattern.test(id)) return null

  const named = typeof name === 'string' && name.trim() !== '' ? name.trim() : id
  const said = typeof about === 'string' ? about.trim() : ''
  const listed = {
    id,
    name: named.slice(0, thinker_name_max),
    about: said.length > thinker_about_max ? `${said.slice(0, thinker_about_max - 1)}…` : said,
    apart,
  }
  assert(listed.name !== '' && listed.name.length <= thinker_name_max, 'a model is named briefly')
  assert(listed.about.length <= thinker_about_max, 'what a model is for is said briefly')
  return listed
}

// Claude Code's models from its answer to initialize: `default` is its alias for the one it
// uses, `overflow` marks the older ones it lists apart.
export function claude_listed(models: unknown, desk: string | undefined): Listed | null {
  assert(desk === undefined || model_pattern.test(desk), 'the desk is a model')

  if (!Array.isArray(models)) return null

  const entries = models.filter(is_entry)
  const usual_model = entries.find((entry) => entry.value === 'default')?.resolvedModel
  const named = entries.filter((entry) => entry.value !== 'default')
  const listed = named.flatMap((entry) => {
    const apart = entry.overflow === true || entry.value === desk
    const one = listing(entry.value, entry.displayName, entry.description, apart)
    return one === null ? [] : [one]
  })
  const usual = named.find((entry) => entry.resolvedModel === usual_model)?.value
  const said = listed_with(listed, usual)
  assert(said === null || said.usual !== 'default', "Claude Code's alias is no model of its own")
  return said
}

// Codex's models from model/list, and the model its own config names, if any: hidden ones are
// those it lists apart; isDefault is the one it uses when its config names none.
export function codex_listed(list: unknown, configured: unknown, desk: string | undefined) {
  assert(desk === undefined || model_pattern.test(desk), 'the desk is a model')

  if (!is_entry(list) || !Array.isArray(list.data)) return null

  const entries = list.data.filter(is_entry)
  const listed = entries.flatMap((entry) => {
    const apart = entry.hidden === true || entry.model === desk
    const one = listing(entry.model, entry.displayName, entry.description, apart)
    return one === null ? [] : [one]
  })
  const own = listed.some((model) => model.id === configured) ? configured : undefined
  const said = listed_with(listed, own ?? entries.find((entry) => entry.isDefault === true)?.model)
  assert(said === null || own === undefined || said.usual === own, 'Codex uses what it is set to')
  return said
}

// Antigravity's models from `agy models`: a line each, the id, a tab, and the name; the first is
// the one it starts with, and any other line (it says it is fetching) is no model.
export function agy_listed(text: string): Listed | null {
  const listed = text.split('\n').flatMap((line) => {
    const [id, name] = line.trim().split('\t')
    const one = name === undefined ? null : listing(id, name, '', false)
    return one === null ? [] : [one]
  })
  const said = listed_with(listed, listed[0]?.id)
  assert(said === null || said.usual === listed[0]!.id, 'agy starts with its first model')
  assert(said === null || said.models.length === listed.length, 'each model listed is kept')
  return said
}

function listed_with(models: Listing[], usual: unknown): Listed | null {
  assert(
    models.every((model) => model_pattern.test(model.id)),
    'each model listed is named',
  )
  const offered = models.filter((model) => !model.apart)

  if (offered.length === 0) return null

  const known = typeof usual === 'string' && models.some((model) => model.id === usual)
  const listed = { models, usual: known ? (usual as string) : offered[0]!.id }
  assert(
    models.some((model) => model.id === listed.usual),
    'the usual model is listed',
  )
  return listed
}

// What the board offers for an agent: the first few its program offers, and the agent's own
// model ticked, added after them when it is not among them, as the program names it if listed.
export function thinkers_offered(listed: Listed, own: string | undefined): Thinkers {
  assert(own === undefined || model_pattern.test(own), "the agent's own model is named")
  const chosen = own ?? listed.usual
  const offered = listed.models.filter((model) => !model.apart).slice(0, thinkers_max)
  const found = listed.models.find((model) => model.id === chosen)
  const its = found ?? { id: chosen, name: chosen.slice(0, thinker_name_max), about: '' }
  const shown = offered.some((model) => model.id === chosen) ? offered : [...offered, its]
  const models = shown.map(({ id, name, about }) => ({ id, name, about }))
  assert(models.length <= thinkers_max + 1, 'a few models are offered')
  assert(
    models.some((model) => model.id === chosen),
    'the chosen model is among them',
  )
  return { models, chosen }
}

// The models the agent's program lists, or null when it does not say in time.
export async function models_ask(agent: AgentConfig): Promise<Listed | null> {
  assert(agent.desk === undefined || model_pattern.test(agent.desk), 'the desk is a model')

  if (agent_speaks(agent) === 'claude') {
    const asked = JSON.stringify({
      type: 'control_request',
      request_id: 'models',
      request: { subtype: 'initialize' },
    })
    const answer = await program_ask(agent, claude_models_argv(agent), [asked], (message) => {
      const response = is_entry(message.response) ? message.response : null
      const answered = message.type === 'control_response' && response?.request_id === 'models'
      return answered && is_entry(response.response) ? { models: response.response.models } : null
    })
    return answer === null ? null : claude_listed(answer.models, agent.desk)
  }

  if (agent_speaks(agent) === 'agy') return agy_models(agent)

  const client = { name: 'tldraw-sync', title: 'tldraw-sync', version: '1' }
  const calls = [
    { id: 1, method: 'initialize', params: { clientInfo: client, capabilities: null } },
    { method: 'initialized' },
    { id: 2, method: 'model/list', params: {} },
    { id: 3, method: 'config/read', params: { cwd: agent_folder(agent) } },
  ].map((call) => JSON.stringify(call))
  let list: unknown = null
  let config: unknown = undefined
  const answer = await program_ask(agent, codex_argv(agent), calls, (message) => {
    if (message.id === 2) list = message.result ?? {}

    if (message.id === 3) config = is_entry(message.result) ? message.result.config : {}

    return list !== null && config !== undefined ? { list, config } : null
  })
  const configured = is_entry(answer?.config) ? answer.config.model : undefined
  return answer === null ? null : codex_listed(answer.list, configured, agent.desk)
}

// Runs the program in the agent's folder, writes it the lines, and reads the lines it prints
// as JSON until `answered` makes an answer of them; then it is stopped. Null when it ends, or
// fails to start, or the time runs out, before that.
function program_ask<Answer>(
  agent: AgentConfig,
  argv: readonly string[],
  lines: readonly string[],
  answered: (message: Entry) => Answer | null,
): Promise<Answer | null> {
  assert(argv.length > 0 && argv[0] !== '', 'a program is asked')
  assert(lines.length > 0, 'the program is asked something')
  return new Promise((resolve) => {
    let child: ReturnType<typeof spawn>

    try {
      child = spawn(argv[0]!, argv.slice(1), {
        cwd: agent_folder(agent),
        stdio: ['pipe', 'pipe', 'ignore'],
        env: process.env,
      })
    } catch {
      return resolve(null)
    }

    let settled = false
    const settle = (answer: Answer | null) => {
      if (settled) return

      settled = true
      clearTimeout(timer)
      child.kill()
      resolve(answer)
    }
    const timer = setTimeout(() => settle(null), ask_ms)
    child.on('error', () => settle(null))
    child.on('exit', () => settle(null))
    child.stdin!.on('error', () => {})
    createInterface({ input: child.stdout! }).on('line', (line) => {
      let message: unknown

      try {
        message = JSON.parse(line)
      } catch {
        return
      }

      const answer = is_entry(message) ? answered(message) : null

      if (answer !== null) settle(answer)
    })

    for (const line of lines) child.stdin!.write(`${line}\n`)
  })
}

type Kept = {
  readonly key: string
  listed: Listed | null
  at_ms: number
  asking: Promise<void> | null
}

// The models each agent's program lists, kept: asked when first wanted, again an hour on, a
// minute on when it did not say, and at once when the agent's command, folder or desk change,
// or the settings where its program keeps the model it uses (`settings_stamp`).
// Asked by one question at a time for each agent.
export class ModelBook {
  private readonly kept = new Map<string, Kept>()

  constructor(
    private readonly ask: (agent: AgentConfig) => Promise<Listed | null>,
    private readonly now_ms: () => number,
    private readonly settings: (agent: AgentConfig) => string,
  ) {}

  // What is offered for the agent now, asking its program first when nothing is known yet.
  async offered(agent: AgentConfig): Promise<Thinkers | null> {
    assert(agent.model === undefined || model_pattern.test(agent.model), 'its model is named')
    const kept = this.asked(agent)

    if (kept.listed === null && kept.asking !== null) await kept.asking

    return kept.listed === null ? null : thinkers_offered(kept.listed, agent.model)
  }

  // Whether the agent may start with the model: its own, or one its program lists.
  allows(agent: AgentConfig, model: string): boolean {
    assert(model_pattern.test(model), 'a model is named')
    assert(agent.model === undefined || model_pattern.test(agent.model), 'its model is named')
    const listed = this.kept.get(agent.name)?.listed
    return model === agent.model || (listed?.models.some((one) => one.id === model) ?? false)
  }

  // The agent's entry, its program asked again when what is kept is out of date.
  asked(agent: AgentConfig): Kept {
    const key = [agent.start, agent.folder, agent.desk ?? '', this.settings(agent)].join('\n')
    const was = this.kept.get(agent.name)
    const kept = was?.key === key ? was : { key, listed: null, at_ms: -Infinity, asking: null }
    this.kept.set(agent.name, kept)
    const wait_ms = kept.listed === null ? retry_ms : fresh_ms

    if (kept.asking === null && this.now_ms() - kept.at_ms >= wait_ms) {
      kept.asking = this.ask(agent)
        .catch(() => null)
        .then((listed) => {
          kept.listed = listed ?? kept.listed
          kept.at_ms = this.now_ms()
          kept.asking = null
        })
    }

    assert(this.kept.get(agent.name) === kept, 'the agent is kept')
    assert(kept.key === key, 'what is kept is for the agent as it is now')
    assert(kept.asking !== null || kept.at_ms > -Infinity, 'its program is asked, or was')
    return kept
  }
}

// The models `agy models` lists, or null when it does not say in time.
function agy_models(agent: AgentConfig): Promise<Listed | null> {
  const words = agent.start.split(/\s+/u)
  assert(words[0] !== '', 'a command has a program')
  assert(agent_speaks(agent) === 'agy', 'only agy is asked this way')
  return new Promise((resolve) => {
    const options = { cwd: agent_folder(agent), timeout: ask_ms }
    execFile(words[0]!, [...words.slice(1), 'models'], options, (error, out) => {
      resolve(error === null ? agy_listed(out) : null)
    })
  })
}

// The files where each program keeps the model it uses unless told otherwise. On 2026-12-12 the
// person set Codex to a new model in its own config, and the board went on offering the old one
// for up to an hour. Antigravity keeps none that it names.
export function settings_files(agent: AgentConfig): string[] {
  const folder = agent_folder(agent)
  const speaks = agent_speaks(agent)

  if (speaks === 'codex') {
    const home = process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex')
    return [path.join(home, 'config.toml'), path.join(folder, '.codex', 'config.toml')]
  }

  if (speaks === 'claude') {
    const home = process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude')
    const local = path.join(folder, '.claude')
    return [
      path.join(home, 'settings.json'),
      path.join(local, 'settings.json'),
      path.join(local, 'settings.local.json'),
    ]
  }

  return []
}

// When each of those files last changed, as one word; one that is not there counts as 0.
export function settings_stamp(agent: AgentConfig): string {
  const files = settings_files(agent)
  assert(
    files.every((file) => path.isAbsolute(file)),
    'settings are found by whole paths',
  )
  return files.map((file) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0).join(' ')
}
