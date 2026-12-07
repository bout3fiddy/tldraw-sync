// Starting and ending agents from a board. The agents a person can start are the ones they set
// up on this Mac (agents.toml); Start runs `agent-host` for the board, which joins it like any
// agent from a terminal. End revokes an agent's membership: a hosted agent ends with it, and
// one from a terminal is let go. Both are for the person's own devices: the Mac, or a device
// paired with it (devices.ts).

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { assert } from '../shared/assert'
import { board_default_id } from '../shared/board_session'
import { member_label_valid } from '../shared/board_member'
import { agents_config_path, agents_max, agents_read, type AgentConfig } from './agents_config'
import { cli_entry, repo_root } from '../cli/board_process'
import { body_read, json_error } from './http_body'
import { json_no_store } from './http_sessions'
import type { BoardRegistry } from './board_registry'
import type { Devices } from './devices'

export const device_header = 'x-board-device'
export const starting_ms_max = 120_000

// Runs the host for one agent on one board, in a new chat or carrying on the one named; says
// when it has ended.
export type Launch = (session: string, agent: string, chat?: string) => { ended: Promise<void> }

type Starting = { agent: string; at_ms: number; members: number }

type AgentsState = {
  devices: Devices
  launch: Launch
  agents: () => readonly AgentConfig[]
  now_ms: () => number
  starting: Map<string, Starting>
}

let state: AgentsState | null = null

export function agents_serve(
  devices: Devices,
  launch: Launch = host_launch,
  agents: () => readonly AgentConfig[] = agents_configured,
  now_ms: () => number = Date.now,
) {
  assert(Number.isFinite(now_ms()), 'agents start on a clock')
  state = { devices, launch, agents, now_ms, starting: new Map() }
  assert(state.starting.size === 0, 'a new board serves with no agent starting')
}

// What the page is told about starting agents on a board: whom it can start, and whom it is
// starting now, until that one joins, its host ends, or too long has passed.
export function agents_offer(registry: BoardRegistry, session: string) {
  if (state === null || session === board_default_id) return {}

  const startable = state.agents().map((agent) => agent.name)
  assert(new Set(startable).size === startable.length, 'each agent set up has its own name')
  const starting = state.starting.get(session)
  assert(starting === undefined || starting.at_ms <= state.now_ms(), 'a start is in the past')
  const joined = starting !== undefined && registry.members(session).length > starting.members
  const late = starting !== undefined && state.now_ms() - starting.at_ms > starting_ms_max

  if (joined || late) state.starting.delete(session)

  const still = joined || late ? undefined : starting
  assert(still === undefined || state.starting.has(session), 'what is starting is still kept')
  return {
    ...(startable.length > 0 && { startable }),
    ...(still && { starting: still.agent }),
  }
}

export function agents_power(request: Request, local: boolean): boolean {
  assert(typeof local === 'boolean', 'a request is from the Mac or not')
  const token = request.headers.get(device_header)
  const paired = state !== null && state.devices.paired(token)
  assert(!paired || token !== null, 'only a device that shows a token is paired')

  if (!local && !paired) {
    const shown = token === null ? 'no token' : 'a token not known'
    console.error(`pairing: ${device_named(request)} not paired, with ${shown}, asked for an agent`)
  }
  return local || paired
}

// The kind of device and browser a request came from, for the log: no more than that.
export function device_named(request: Request): string {
  const agent = request.headers.get('user-agent') ?? ''
  const device = ['iPhone', 'iPad', 'Android', 'Macintosh'].find((d) => agent.includes(d))
  const browser = agent.includes('CriOS') ? 'Chrome' : agent.includes('Safari') ? 'Safari' : 'icon'
  return `${device ?? 'a device'} ${browser}`
}

export async function agent_start_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  local: boolean,
) {
  const body = await body_read(request, 1024)

  if (!body.ok) return body.response

  if (state === null || session === board_default_id || registry.find(session) === null) {
    return json_error(404, 'unavailable', 'Agents cannot be started on this board.')
  }

  if (!agents_power(request, local)) return unpaired()

  const asked = body.value as { agent?: unknown; chat?: unknown } | null
  const name = asked?.agent
  const chat = asked?.chat
  const agent = state.agents().find((known) => known.name === name)
  assert(agent === undefined || typeof name === 'string', 'an agent is started by its name')

  if (agent === undefined) return json_error(404, 'unknown_agent', 'No such agent on this Mac.')

  // A chat carried on is named by the agent that began it.
  if (chat !== undefined && !member_label_valid(chat)) {
    return json_error(400, 'invalid_chat', 'Name the chat by the agent that began it.')
  }

  if (agents_offer(registry, session).starting !== undefined) {
    return json_error(409, 'starting', 'An agent is starting here already.')
  }

  assert(registry.find(session) !== null, 'an agent starts on a listed board')
  const starting = {
    agent: agent.name,
    at_ms: state.now_ms(),
    members: registry.members(session).length,
  }
  state.starting.set(session, starting)
  assert(agents_offer(registry, session).starting === agent.name, 'the board says it is starting')
  const { ended } = state.launch(session, agent.name, chat)
  void ended.then(() => {
    if (state?.starting.get(session) === starting) state.starting.delete(session)
  })
  return json_no_store({ status: 'success', code: 'starting', agent: agent.name })
}

export async function agent_end_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  key: string,
  local: boolean,
) {
  const body = await body_read(request, 1024)

  if (!body.ok) return body.response

  if (!agents_power(request, local)) return unpaired()

  const label = (body.value as { agent?: unknown } | null)?.agent
  const member = registry.members(session).find((known) => known.label === label)
  assert(member === undefined || typeof label === 'string', 'an agent is ended by its name')

  if (member === undefined) return json_error(404, 'unknown_agent', 'No such agent on this board.')

  const revision = registry.membership_revision(key, session)
  const result = registry.change_members(key, session, null, member.id, revision)

  if (typeof result === 'string') {
    return json_error(409, result, 'The agent could not be ended now.')
  }

  assert(result.member === null, 'an end adds no one')
  assert(!registry.members(session).some((known) => known.id === member.id), 'an ended agent left')
  return json_no_store({ status: 'success', code: 'ended', agent: member.label })
}

// A code a device pairs with, for the Mac's own command line only.
export function device_code_route(local: boolean, authorized: boolean) {
  if (state === null || !local || !authorized) {
    return json_error(403, 'forbidden', 'Not authorized.')
  }

  const code = state.devices.code(state.now_ms())
  assert(/^[0-9a-f]{32}$/.test(code), 'a pairing code is 128 bits of hex')
  return json_no_store({ code })
}

export async function device_pair_route(request: Request) {
  const body = await body_read(request, 1024)

  if (!body.ok) return body.response

  const code = (body.value as { code?: unknown } | null)?.code
  const token = state?.devices.pair(code, state.now_ms()) ?? null
  assert(token === null || /^[0-9a-f]{64}$/.test(token), 'a token is 256 bits of hex')

  const told = token === null ? 'a code refused to' : 'paired'
  console.error(`pairing: ${told} ${device_named(request)}`)

  if (token === null) return json_error(403, 'pair_refused', 'That code is spent or too old.')

  assert(state !== null && state.devices.paired(token), 'a token given out is known')
  return json_no_store({ token })
}

export const unpaired = () => {
  const words = 'Pair this device with the Mac first: run tldraw-sync pair there.'
  return json_error(403, 'unpaired', words)
}

// The host runs on its own, apart from the board: a board restarted leaves its agents running.
function host_launch(session: string, agent: string, chat?: string) {
  assert(/^[0-9a-f]{16}$/.test(session), 'a host runs for one listed board')
  assert(agent.length > 0 && !agent.startsWith('-'), 'an agent name is no option')
  assert(chat === undefined || member_label_valid(chat), 'a chat carried on is named')
  const carried = chat === undefined ? [] : ['--chat', chat]
  const child = spawn(
    process.execPath,
    [cli_entry, 'agent-host', '--session', session, '--agent', agent, ...carried],
    {
      cwd: repo_root,
      detached: true,
      stdio: 'ignore',
      env: process.env,
    },
  )
  child.unref()
  const ended = new Promise<void>((resolve) => {
    child.on('exit', () => resolve())
    child.on('error', () => resolve())
  })
  return { ended }
}

// The agents file is read again only when it has changed.
let configured: { mtime_ms: number; agents: readonly AgentConfig[] } | null = null

function agents_configured(): readonly AgentConfig[] {
  const file = agents_config_path()
  const mtime_ms = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? -1

  if (configured?.mtime_ms === mtime_ms) return configured.agents

  const read = agents_read(file)
  configured = { mtime_ms, agents: Array.isArray(read) ? read : [] }
  assert(configured.agents.length <= agents_max, 'the agents set up are few')
  return configured.agents
}
