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
import { ModelBook, type Listed } from './agent_models'
import { model_pattern, type Thinkers } from '../shared/agent_models'
import { cli_entry, repo_root } from '../cli/board_process'
import { body_read, json_error } from './http_body'
import { json_no_store } from './http_sessions'
import type { BoardRegistry } from './board_registry'
import { device_code_ms, device_name_length_max, type Devices } from './devices'
import { device_cookie_header, device_token } from './http_gate'

export const starting_ms_max = 120_000

// Runs the host for one agent on one board, in a new chat or carrying on the one named, with
// the model given or its own; says when it has ended.
export type Launch = (
  session: string,
  agent: string,
  chat?: string,
  model?: string,
) => { ended: Promise<void> }

// How the models an agent may work with are found, and how the one chosen is kept for its next
// start. A board under test asks no program and keeps nothing.
export type Models = {
  ask: (agent: AgentConfig) => Promise<Listed | null>
  save: (agent: string, model: string) => boolean
}

const models_none: Models = { ask: async () => null, save: () => false }

// How long the page waits for an agent's program to say what it offers, the first time.
export const models_wait_ms = 8_000

type Starting = { agent: string; at_ms: number; members: number }

type AgentsState = {
  devices: Devices
  launch: Launch
  agents: () => readonly AgentConfig[]
  now_ms: () => number
  starting: Map<string, Starting>
  models: ModelBook
  save: Models['save']
}

let state: AgentsState | null = null

export function agents_serve(
  devices: Devices,
  launch: Launch = host_launch,
  agents: () => readonly AgentConfig[] = agents_configured,
  now_ms: () => number = Date.now,
  models: Models = models_none,
) {
  assert(Number.isFinite(now_ms()), 'agents start on a clock')
  const book = new ModelBook(models.ask, now_ms)
  state = { devices, launch, agents, now_ms, starting: new Map(), models: book, save: models.save }
  assert(state.starting.size === 0, 'a new board serves with no agent starting')
}

// What the page is told about starting agents on a board: whom it can start, and whom it is
// starting now, until that one joins, its host ends, or too long has passed.
export function agents_offer(registry: BoardRegistry, session: string) {
  if (state === null || session === board_default_id) return {}

  const agents = state.agents()
  const startable = agents.map((agent) => agent.name)
  assert(new Set(startable).size === startable.length, 'each agent set up has its own name')

  // What each offers is asked ahead, and kept fresh while pages look; a page asks for it when
  // it offers a start.
  for (const agent of agents) state.models.asked(agent)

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
  const token = device_token(request, false, device_paired)
  const paired = token !== null
  assert(!paired || device_paired(token), 'only a device that shows a known token is paired')

  if (!local && !paired) {
    console.error(`pairing: ${device_named(request)}, not paired, asked for an agent`)
  }
  return local || paired
}

// The kind of device and browser a request came from, for the log: no more than that.
export function device_named(request: Request): string {
  const agent = request.headers.get('user-agent') ?? ''
  const device = ['iPhone', 'iPad', 'Android', 'Macintosh'].find((d) => agent.includes(d))
  const browser = agent.includes('CriOS') ? 'Chrome' : agent.includes('Safari') ? 'Safari' : 'icon'
  const named = `${device ?? 'a device'} ${browser}`
  // A log line names a device by a few words of ours, never by anything it sent.
  assert(/^[A-Za-z ]+$/.test(named), 'a device is named in plain words')
  assert(named.length < 40, 'a device is named briefly')
  return named
}

// What a device is first called in the list of paired devices: a guess from what its browser
// says it is, in a word of ours. An iPad often says it is a Mac; it can name itself after.
export function device_kind(request: Request): string {
  const agent = request.headers.get('user-agent') ?? ''
  const kinds = ['iPhone', 'iPad', 'Android', 'Macintosh', 'Windows', 'Linux']
  const kind = kinds.find((known) => agent.includes(known)) ?? 'Device'
  const named = kind === 'Macintosh' ? 'Mac' : kind
  assert(/^[A-Za-z]+$/.test(named), 'a device is named by a word of ours, never by what it sent')
  assert(named.length <= device_name_length_max, 'a guessed name is short')
  return named
}

// The id of the device whose token a live connection came in with: by it the connection is
// closed when that device is forgotten. The gate has let the request in, so a token is known.
// On the home road (home_road.ts) the token is the one its ticket stands for.
export function device_socket_id(
  request: Request,
  relay: boolean,
  road: string | null = null,
): string | null {
  const token = road ?? device_token(request, relay, device_paired)
  const id = state?.devices.id_of(token) ?? null
  assert(id === null || token !== null, 'only a token shown has an id')
  assert(id === null || /^[0-9a-f]{16}$/.test(id), 'an id is 64 bits of hex')
  return id
}

// The devices kept and the clock they are judged by, for the routes that list and remove them
// (http_devices.ts); null on a board that serves none.
export function devices_serving(): { devices: Devices; now_ms: () => number } | null {
  assert(state === null || Number.isFinite(state.now_ms()), 'devices are judged on a clock')
  return state === null ? null : { devices: state.devices, now_ms: state.now_ms }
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

  const asked = body.value as { agent?: unknown; chat?: unknown; model?: unknown } | null
  const name = asked?.agent
  const chat = asked?.chat
  const model = asked?.model
  const agent = state.agents().find((known) => known.name === name)
  assert(agent === undefined || typeof name === 'string', 'an agent is started by its name')

  if (agent === undefined) {
    return json_error(404, 'unknown_agent', 'No such agent on this computer.')
  }

  // A model is the agent's own, or one its program offers.
  const named = typeof model === 'string' && model_pattern.test(model)

  if (model !== undefined && !(named && state.models.allows(agent, model))) {
    return json_error(400, 'unknown_model', 'That model is not one this agent offers.')
  }

  // A chat carried on is named by the id of the agent that began it.
  if (chat !== undefined && !member_label_valid(chat)) {
    return json_error(400, 'invalid_chat', 'Name the chat by the id of the agent that began it.')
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

  // The model chosen is kept for the agent's next start, wherever it is started from.
  if (model !== undefined && model !== agent.model && !state.save(agent.name, model)) {
    console.error(`agents: ${agent.name}'s model is not kept in ${agents_config_path()}`)
  }

  const { ended } = state.launch(session, agent.name, chat, model)
  void ended.then(() => {
    if (state?.starting.get(session) === starting) state.starting.delete(session)
  })
  return json_no_store({ status: 'success', code: 'starting', agent: agent.name })
}

// The models each agent may work with, as its program lists them, and the one it starts with.
// An agent whose program has not said within a few seconds is left out; the page asks again.
export async function agent_models_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  local: boolean,
) {
  if (state === null || session === board_default_id || registry.find(session) === null) {
    return json_error(404, 'unavailable', 'Agents cannot be started on this board.')
  }

  if (!agents_power(request, local)) return unpaired()

  const { models } = state
  const agents = state.agents()
  assert(agents.length <= agents_max, 'a few agents are set up')
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => (timer = setTimeout(resolve, models_wait_ms, null)))
  const asked = agents.map((agent) => Promise.race([models.offered(agent), late]))
  const offered = await Promise.all(asked)
  clearTimeout(timer)
  const thinkers: Record<string, Thinkers> = {}

  for (const [index, agent] of agents.entries()) {
    const one = offered[index]

    if (one !== null && one !== undefined) thinkers[agent.name] = one
  }

  assert(Object.keys(thinkers).length <= agents.length, 'models are offered for agents set up')
  assert(
    Object.values(thinkers).every((one) => one.models.some((model) => model.id === one.chosen)),
    "each agent's model is among those offered",
  )
  return json_no_store({ status: 'success', code: 'models', thinkers })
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

// A code a device pairs with: for the Mac's own command line (`mac`: loopback, with its key), and
// for a device already paired, which shows it so the person can pair another. A paired device
// may do all the Mac's person may; a code is no more than it holds already. Loopback alone is
// not enough: any program on the Mac could ask, so one that is not a paired page shows the key.
export function device_code_route(request: Request, mac: boolean, relay: boolean) {
  if (state === null) return json_error(403, 'forbidden', 'Not authorized.')

  const device = device_token(request, relay, device_paired) !== null

  if (!mac && !device) return json_error(403, 'forbidden', 'Not authorized.')

  assert(mac || device, 'only the Mac itself or a paired device mints a code')
  const now_ms = state.now_ms()
  const code = state.devices.code(now_ms)
  assert(/^[0-9a-f]{32}$/.test(code), 'a pairing code is 128 bits of hex')
  console.error(`pairing: a code minted for ${mac ? 'this computer' : device_named(request)}`)
  return json_no_store({ code, until_ms: now_ms + device_code_ms })
}

// A device already paired, by the cookie its page opened with, is told its own token again;
// another trades a code for a new one. Either way it keeps the token in a cookie as well.
export async function device_pair_route(request: Request, secure: boolean, relay: boolean) {
  assert(request.method === 'POST', 'a device pairs by a POST')
  assert(!relay || secure, 'the handshake server is always https')
  const body = await body_read(request, 1024)

  if (!body.ok) return body.response

  const shown = device_token(request, relay, device_paired)

  if (shown !== null) return token_given(shown, secure)

  const code = (body.value as { code?: unknown } | null)?.code
  const token = device_pair_code(code, request)

  if (token === null) return json_error(403, 'pair_refused', 'That code is spent or too old.')

  return token_given(token, secure)
}

// A page paired before cookies keeps its token in its own storage: it trades it for the cookie
// that now opens the board.
export async function device_cookie_route(request: Request, secure: boolean) {
  assert(request.method === 'POST', 'a cookie is asked for by a POST')
  assert(typeof secure === 'boolean', 'a cookie is secure or plain')
  const body = await body_read(request, 1024)

  if (!body.ok) return body.response

  const token = device_token(request, false, device_paired)

  if (token === null) return unpaired()

  return token_given(token, secure)
}

// Every device is forgotten, for the Mac's own command line only (`tldraw-sync unpair`).
// Each device's open pages are closed with it: `forgotten` closes their live connections.
export function device_forget_route(local: boolean, authorized: boolean, forgotten: () => void) {
  if (state === null || !local || !authorized) {
    return json_error(403, 'forbidden', 'Not authorized.')
  }

  assert(typeof forgotten === 'function', 'what the devices kept open is closed')
  state.devices.forget_all()
  assert(!state.devices.paired(null), 'no device is paired once forgotten')
  forgotten()
  console.error('pairing: every device forgotten')
  return json_no_store({ status: 'success', code: 'forgotten' })
}

function token_given(token: string, secure: boolean): Response {
  assert(device_paired(token), 'a token given out is known')
  const response = json_no_store({ token })
  response.headers.append('set-cookie', device_cookie_header(token, secure))
  assert(response.headers.get('cache-control') === 'no-store', 'a token is never cached')
  return response
}

// Whether a token shown is a paired device's: asked of every request from elsewhere, so the
// device is noted as seen now.
export function device_paired(token: string | null): boolean {
  const paired = state !== null && state.devices.seen(token, state.now_ms())
  assert(!paired || token !== null, 'only a token shown is paired')
  return paired
}

// A code traded for a token, or null when the code is spent, too old or no code at all.
export function device_pair_code(code: unknown, request: Request): string | null {
  const token = state?.devices.pair(code, state.now_ms(), device_kind(request)) ?? null
  assert(token === null || /^[0-9a-f]{64}$/.test(token), 'a token is 256 bits of hex')
  const told = token === null ? 'a code refused to' : 'paired'
  console.error(`pairing: ${told} ${device_named(request)}`)
  return token
}

// A fresh code for a QR the Mac's own stage shows.
export function device_code_mint(): string | null {
  const code = state?.devices.code(state.now_ms()) ?? null
  assert(code === null || /^[0-9a-f]{32}$/.test(code), 'a code is 128 bits of hex')
  return code
}

export const unpaired = () => {
  const words = 'Pair this device with the computer first: run tldraw-sync pair there.'
  return json_error(403, 'unpaired', words)
}

// The host runs on its own, apart from the board: a board restarted leaves its agents running.
function host_launch(session: string, agent: string, chat?: string, model?: string) {
  assert(/^[0-9a-f]{16}$/.test(session), 'a host runs for one listed board')
  assert(agent.length > 0 && !agent.startsWith('-'), 'an agent name is no option')
  assert(chat === undefined || member_label_valid(chat), 'a chat carried on is named')
  assert(model === undefined || model_pattern.test(model), 'a model is named, never an option')
  const carried = chat === undefined ? [] : ['--chat', chat]
  const thinking = model === undefined ? [] : ['--model', model]
  const child = spawn(
    process.execPath,
    [cli_entry, 'agent-host', '--session', session, '--agent', agent, ...carried, ...thinking],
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
