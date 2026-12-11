import { status_focused } from '../shared/agent_marks'
import { membership_command } from './whiteboard_members'
import { download_crop } from './whiteboard_crop'
import { download_voice } from './whiteboard_voice'
import { download_video } from './whiteboard_video'
import { download_take } from './whiteboard_take'
import { render_command } from './whiteboard_render'
import fs from 'node:fs'
import { wake_actions, wake_receiver_valid } from '../shared/wake'
import { directives } from './whiteboard_directives'
import { select_existing } from './whiteboard_attach'
import { selection_delivery_valid } from '../shared/chat_selection'
import { asker_valid } from '../shared/request_stream'
import { AssertionError } from '../shared/assert'
import { generation_headers, generation_valid } from '../shared/generation'
import { board_sessions_count_max, document_hash_pattern, path_sessions } from '../shared/constants'
import { board_id_pattern, board_query } from '../shared/board_session'
import {
  event_message_valid,
  event_carried_here,
  event_request_complete,
  event_state_terminal,
  event_states,
  event_kinds,
  events_count_max,
  text_code_points_max,
  request_id_pattern,
  request_text_valid,
  reply_text_valid,
  type BoardEvent,
  message_length_max,
  owner_pattern,
  whiteboard_path,
  whiteboard_protocol,
  type Binding,
} from '../shared/whiteboard'
import { api_request, type ApiAnswer } from './board_client'
import { browser_open } from './board_process'
import { native_edit, native_scene } from './native_commands'
import { native_picture_or_video } from './native_video'
import { map_command } from './whiteboard_map'
import { board_port } from './session_commands'
import { session_find, start, type Options } from './commands'
import { error_reason, reason_sentence } from '../shared/error_reason'
import { exit_codes, failure, success, type NextAction, type Outcome } from './output'
import { file_read_bounded } from './proposal_reader'
import { binding_directory, binding_install, binding_read } from './whiteboard_file'
import { binding_headers, machine_headers } from './whiteboard_scope'
import { show_block } from './whiteboard_show'
import { answer_stream } from './whiteboard_stream'
import { port_ask, port_read, port_text_valid, port_wait_s_max } from './drawer_port'
import { sleep } from '../runtime/runtime'

export type BoardFlags = Partial<
  Record<
    | 'member'
    | 'label'
    | 'chat'
    | 'workflow-version'
    | 'wake_action'
    | 'receiver'
    | 'protocol'
    | 'owner'
    | 'event'
    | 'picture'
    | 'message'
    | 'message-file'
    | 'draft'
    | 'heard'
    | 'said'
    | 'take'
    | 'at'
    | 'idempotency-key'
    | 'state'
    | 'binding'
    | 'target'
    | 'revision'
    | 'leave'
    | 'displace'
    | 'interrupt'
    | 'lines'
    | 'language'
    | 'x'
    | 'y'
    | 'rows'
    | 'to'
    | 'board'
    | 'wait'
    | 'shapes'
    | 'area'
    | 'find'
    | 'page'
    | 'title'
    | 'note'
    | 'due'
    | 'key'
    | 'replace'
    | 'requested-by',
    string
  >
> & { readonly stream?: boolean; readonly dry_run?: boolean }
const usage = (command: string, message: string) =>
  failure('usage_error', message, { action: 'fix_usage', command: `tldraw-sync ${command} --help` })

const invalid_reply = () =>
  failure('invalid_response', 'Unexpected response from the board.', {
    action: 'ask_human',
    message: 'Check the bound session and update the board.',
  })
const protocol_text = String(whiteboard_protocol)
const upgrade = () =>
  failure('upgrade_required', `Whiteboard protocol ${protocol_text} is required.`, {
    action: 'ask_human',
    message: `Upgrade the CLI and daemon, restart safely and use --protocol ${protocol_text}.`,
  })

// Commands that need only the binding and their options.
const bound_commands = new Map<string, (binding: Binding, options: Options) => Promise<Outcome>>([
  ['whiteboard-crop', download_crop],
  ['whiteboard-voice', download_voice],
  ['whiteboard-video', download_video],
  ['whiteboard-take', download_take],
  ['whiteboard-render', render_command],
  ['whiteboard-map', map_command],
  ['whiteboard-say', (binding, options) => say(binding, options)],
  ['whiteboard-ask', (binding, options) => ask(binding, options)],
  ['whiteboard-draw', (_binding, options) => draw(options)],
])

export async function whiteboard(command: string, options: Options): Promise<Outcome> {
  try {
    if (command === 'whiteboard-directives') {
      const version = options['workflow-version']

      if (version !== undefined && version !== '2') {
        return usage(command, 'Use workflow version 2: read argv.stream and cancel it when done.')
      }

      return directives(options.binding)
    }

    const versioned = ['whiteboard-link', 'whiteboard-poll'].includes(command)

    if (versioned && options.protocol !== protocol_text) return upgrade()

    if (['join', 'members', 'revoke', 'replace'].includes(command.slice(11))) {
      return await membership_command(command.slice(11), options)
    }

    if (command === 'whiteboard-link') return await link(options)

    if (command === 'whiteboard-inspect') return await select_existing('inspect', options)

    if (command === 'whiteboard-attach') return await select_existing('attach', options)

    if (!options.binding) return usage(command, 'Supply --binding with the private file path.')

    const binding = binding_read(options.binding)

    const bound = bound_commands.get(command)

    if (bound) return await bound(binding, options)

    if (command === 'whiteboard-wake') return await wake_command(options, binding)

    if (command === 'whiteboard-picture') {
      const port = await board_port()
      return typeof port === 'number' ? await native_picture_or_video(port, binding, options) : port
    }

    if (command === 'whiteboard-show') {
      const port = await board_port()
      return typeof port === 'number' ? await show_block(port, binding, options) : port
    }

    if (command === 'whiteboard-scene' || command === 'whiteboard-edit') {
      const port = await board_port()

      if (typeof port !== 'number') return port

      return command === 'whiteboard-scene'
        ? await native_scene(port, binding, options)
        : await native_edit(port, binding, options)
    }

    return await delivery(command, binding, options)
  } catch (error) {
    if (error instanceof AssertionError) throw error

    return io_failure(error)
  }
}

// What went wrong with a private file, said in the failure and as its reason. A parser's
// message may quote the file, and a binding file holds a credential.
function io_failure(error: unknown): Outcome {
  const reason = error instanceof SyntaxError ? 'A private file is not JSON.' : error_reason(error)
  const message = `Cannot read or save the private whiteboard files. ${reason_sentence(reason)}`
  const check = 'Check the binding path, owner and daemon version.'
  const next: NextAction = { action: 'ask_human', message: check }
  return failure('whiteboard_io', message, next, exit_codes.failure, { reason })
}

// Words too long or too marked up for an argument are read from a file, where no shell reads
// them: backticks, quotes and new lines arrive as written. An answer is at most four bytes a
// character. Null when the file cannot stand for --message.
const message_file_bytes_max = text_code_points_max * 4

function message_filed(options: Options): Options | null {
  const file = options['message-file']

  if (file === undefined) return options

  if (options.message !== undefined || options.stream) return null

  const read = file_read_bounded(file, message_file_bytes_max)

  if (read.kind !== 'read') return null

  try {
    const message = new TextDecoder('utf-8', { fatal: true }).decode(read.bytes).trim()
    return { ...options, message }
  } catch {
    return null
  }
}

const message_file_usage = (command: string) =>
  usage(command, 'Give --message-file alone: a readable UTF-8 file of 1 to 4000 characters.')

async function say(binding: Binding, said: Options): Promise<Outcome> {
  const options = message_filed(said)

  if (options === null) return message_file_usage('whiteboard-say')

  const key = options['idempotency-key']
  const message = options.message

  if (!key || !request_id_pattern.test(key) || !reply_text_valid(message)) {
    return usage('whiteboard-say', 'Supply a UUIDv7 --idempotency-key and 1 to 4000 characters.')
  }

  const port = await board_port()

  if (typeof port !== 'number') return port

  const route = `${whiteboard_path}say?${board_query(binding.session)}`
  const body = JSON.stringify({ key, message })
  const reply = await api_request(port, route, body, binding_headers(binding))

  if (reply.kind === 'answer' && reply.status >= 400 && reply.status < 500) return refusal(reply)

  const receipt = reply.kind === 'answer' && reply.status === 200 ? reply.body : null
  const seq = receipt?.answer_seq

  if (
    receipt?.key !== key || receipt.session !== binding.session ||
    typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 1
  ) {
    return failure('send_unconfirmed', 'The computer did not confirm the send.', {
      action: 'ask_human', message: 'Retry only with the same binding, key and exact text.',
    })
  }

  return success('message_sent', 'Message sent to board chat.', key, {
    session: binding.session, key, answer_seq: seq,
  })
}

// Hand the drawer of this binding's agent a drawing: it draws alone and says on the board what
// it drew, or with --wait the command returns with what it drew.
async function draw(asked: Options): Promise<Outcome> {
  const options = message_filed(asked)

  if (options === null) return message_file_usage('whiteboard-draw')

  const wait = options.wait === undefined ? null : Number(options.wait)

  if (wait !== null && (!Number.isInteger(wait) || wait < 1 || wait > port_wait_s_max)) {
    return usage('whiteboard-draw', `Give --wait whole seconds, at most ${port_wait_s_max}.`)
  }

  if (!port_text_valid(options.message)) {
    return usage('whiteboard-draw', 'Say what to draw, in 1 to 4000 characters.')
  }

  const drawer = port_read(options.binding!)

  if (drawer === null) {
    const next: NextAction = { action: 'ask_human', message: 'Draw it yourself.' }
    return failure('no_drawer', 'This agent has no drawer.', next, exit_codes.not_ready)
  }

  const answer = await port_ask(drawer, options.message, wait)

  if (answer === null) {
    const next: NextAction = { action: 'ask_human', message: 'Look at the board, then decide.' }
    return failure('draw_unconfirmed', 'The drawer did not answer in time.', next)
  }

  const known = ['drawn', 'handed', 'handed_up', 'draw_failed'].includes(answer.code)

  if (!known) {
    const next: NextAction = { action: 'ask_human', message: answer.answer }
    return failure('draw_refused', 'The drawer turned the drawing away.', next)
  }

  return success(answer.code, answer.answer, answer.answer, { answer: answer.answer })
}

// The longest an agent waits on another agent's answer in one command, and how often it looks.
const ask_wait_s_max = 600
const ask_look_ms = 2000

// Ask another agent, of the board or with --board of another board of its project, named by its
// label, or read back what was asked with --event. With --wait <seconds> the command returns
// once the answer has come, or the time is up.
async function ask(binding: Binding, asked: Options): Promise<Outcome> {
  const options = message_filed(asked)

  if (options === null) return message_file_usage('whiteboard-ask')

  const wait = options.wait === undefined ? 0 : Number(options.wait)

  if (!Number.isInteger(wait) || wait < 0 || wait > ask_wait_s_max) {
    return usage('whiteboard-ask', `Give --wait whole seconds, at most ${ask_wait_s_max}.`)
  }

  const board = options.board

  if (board !== undefined && (board.length === 0 || board.length > 200)) {
    return usage('whiteboard-ask', 'Give --board a board of this project, by its id or name.')
  }

  const elsewhere = board === undefined ? '' : `&board=${encodeURIComponent(board)}`

  const port = await board_port()

  if (typeof port !== 'number') return port

  let event = options.event

  if (event === undefined) {
    const sent = await ask_send(port, binding, options)

    if (typeof sent !== 'string') return sent

    event = sent
  } else if (!/^[a-f0-9-]{36}$/.test(event)) {
    return usage('whiteboard-ask', 'Give --event an id that whiteboard-ask returned.')
  }

  const deadline_ms = Date.now() + wait * 1000

  for (;;) {
    const route = `${whiteboard_path}ask?${board_query(binding.session)}&event=${event}${elsewhere}`
    const read = await api_request(port, route, null, binding_headers(binding))

    if (read.kind !== 'answer' || read.status !== 200) return refusal(read)

    // What the agent asked is doing, while it works: the board calls it status.
    const { state, to, answer, status: working } = read.body
    const ended = state === 'updated' || state === 'failed'

    if (ended || Date.now() + ask_look_ms > deadline_ms) {
      const there = read.body.board === undefined ? {} : { board: read.body.board }
      const data = { session: binding.session, ...there, event, to, state, answer, working }
      return ended
        ? success('asked_answered', `${String(to)} answered.`, event, data)
        : success('asked_waiting', `Waiting on ${String(to)}.`, event, data)
    }

    await sleep(ask_look_ms)
  }
}

// Sends the request and returns its event id, or why it was not sent.
async function ask_send(port: number, binding: Binding, options: Options) {
  const key = options['idempotency-key']
  const message = options.message
  const to = options.to

  if (!key || !request_id_pattern.test(key) || !to || !reply_text_valid(message)) {
    return usage(
      'whiteboard-ask',
      'Supply --to <agent>, a UUIDv7 --idempotency-key and 1 to 4000 characters.',
    )
  }

  const route = `${whiteboard_path}ask?${board_query(binding.session)}`
  const board = options.board === undefined ? {} : { board: options.board }
  const body = JSON.stringify({ key, to, message, ...board })
  const reply = await api_request(port, route, body, binding_headers(binding))

  if (reply.kind !== 'answer' || reply.status !== 200) return refusal(reply)

  const event = reply.body.event

  if (typeof event !== 'string' || reply.body.session !== binding.session) return invalid_reply()

  return event
}

async function wake_command(options: Options, binding: Binding): Promise<Outcome> {
  const action = wake_actions.find((name) => name === options.wake_action)
  const name = options.receiver

  if (!action || (action === 'enable' ? !wake_receiver_valid(name) : name !== undefined)) {
    return usage('whiteboard-wake', 'Use enable with --receiver <name>, status or disable.')
  }

  const port = await board_port()

  if (typeof port !== 'number') return port

  const route = `${whiteboard_path}wake?${board_query(binding.session)}`
  const answer = await api_request(port, route, JSON.stringify({ action, receiver: name }), {
    ...binding_headers(binding),
    'x-wake-operator': machine_headers().authorization,
  })

  if (answer.kind !== 'answer' || answer.status !== 200) return refusal(answer)

  const { session, enabled, receiver, oldest_pending, last_success_ms, last_error } = answer.body

  const pending = wake_pending(oldest_pending)

  if (
    session !== binding.session ||
    typeof enabled !== 'boolean' ||
    (enabled ? !wake_receiver_valid(receiver) : receiver !== null) ||
    (action === 'enable' && receiver !== name) ||
    (action === 'disable' && enabled) ||
    (last_error !== null &&
      (typeof last_error !== 'string' || !/^[a-z_:]{1,40}$/.test(last_error))) ||
    (last_success_ms !== null && !wake_time_valid(last_success_ms)) ||
    pending === false
  ) return invalid_reply()

  const data = {
    session, enabled, receiver, oldest_pending: pending,
    last_success_ms, last_error,
  }
  const human = [
    enabled ? `Wake enabled for local receiver ${receiver}.` : 'Wake disabled.',
    `Oldest pending: ${pending ? `${pending.event} at ${pending.created_at_ms} ms` : 'none'}.`,
    `Last confirmed handoff: ${last_success_ms === null ? 'none' : `${last_success_ms} ms`}.`,
    `Last error: ${last_error ?? 'none'}.`,
  ].join('\n')
  return success('wake_registration', human, JSON.stringify(data), data)
}

const wake_time_valid = (ms: unknown): ms is number =>
  typeof ms === 'number' && Number.isSafeInteger(ms) && ms >= 0

function wake_pending(value: unknown) {
  if (value === null) return null

  const { event, created_at_ms } = (value ?? {}) as Record<string, unknown>

  if (typeof event !== 'string' || !/^[0-9a-f-]{36}$/.test(event)) return false

  return wake_time_valid(created_at_ms) ? { event, created_at_ms } : false
}

async function link(options: Options): Promise<Outcome> {
  const { out, owner } = options

  if (!out || !owner || !owner_pattern.test(owner)) {
    return usage('whiteboard-link', 'Supply a bounded owner id and absolute binding path.')
  }

  const running = await start({ ...options, terminal: false, no_open: true })

  if (running.kind === 'failure') return running

  const port = Number(running.data.port)
  const { protocol, generation } = running.data

  // Negotiate from the discovery response before touching either private file.
  if (protocol !== whiteboard_protocol) return upgrade()

  if (generation !== undefined && !generation_valid(generation)) return upgrade()

  binding_directory(out, true)
  const existing = fs.lstatSync(out, { throwIfNoEntry: false }) ? binding_read(out) : null

  if (existing && existing.owner !== owner) {
    return usage('whiteboard-link', 'This binding file belongs to another session.')
  }

  const proof = options.binding ? binding_read(options.binding) : null

  if (proof && (existing || proof.owner !== owner)) {
    return usage('whiteboard-link', 'Use the current owner and a new private output path.')
  }

  const bound = await link_binding(port, existing, out, owner, generation, proof)

  if ('kind' in bound) return bound

  const { session } = bound
  const found = await session_find(session)

  if ('kind' in found) return found

  const { draw_url, stage_url, stage_connected } = found.status

  if (!stage_connected && !browser_open(stage_url)) {
    return failure(
      'stage_closed',
      'The bound stage could not be opened.',
      { action: 'ask_human', message: `Open ${stage_url} on the computer and link again.` },
      4,
    )
  }

  const opened = `Open this link on a tablet or phone, or scan the stage QR code.\n${draw_url}`
  return success('linked', opened, draw_url, {
    session,
    owner,
    draw_url,
    stage_url,
    binding_file: out,
    protocol: whiteboard_protocol,
    native: true,
  })
}

async function link_binding(
  port: number,
  existing: Binding | null,
  out: string,
  owner: string,
  generation: string | undefined,
  proof: Binding | null,
): Promise<Binding | Outcome> {
  if (existing) {
    const route = `${whiteboard_path}binding?${board_query(existing.session)}`
    const checked = await api_request(port, route, null, binding_headers(existing))

    if (
      checked.kind === 'answer' &&
      checked.status === 403 &&
      checked.body.code === 'not_authorized'
    )
      return relink_denied(port, existing)

    if (checked.kind === 'answer' && checked.body.code === 'unknown_route') return upgrade()

    if (checked.kind !== 'answer' || checked.status !== 200) return refusal(checked)

    if (checked.body.protocol !== whiteboard_protocol) return upgrade()

    if (checked.body.session !== existing.session || checked.body.owner !== owner) {
      return invalid_reply()
    }

    if (existing.generation !== generation) return upgrade()

    // Discovery established the native-only contract. Validate the binding without reading ink.
    return existing
  }

  const response = await api_request(
    port,
    `${whiteboard_path}link`,
    JSON.stringify({ protocol: whiteboard_protocol, owner }),
    {
      ...machine_headers(),
      ...generation_headers(generation),
      ...(proof
        ? { 'x-binding-proof': `Bearer ${proof.token}`, 'x-binding-session': proof.session }
        : {}),
    },
  )

  if (response.kind !== 'answer' || response.status !== 200) return refusal(response)

  if (response.body.protocol !== whiteboard_protocol) return upgrade()

  const { session, token } = response.body

  if (typeof session !== 'string' || typeof token !== 'string' || response.body.owner !== owner) {
    return refusal({ kind: 'unreachable' })
  }

  if (response.body.native !== true) return invalid_reply()

  if (response.body.generation !== generation) return invalid_reply()

  const binding = { owner, session, token, ...(generation ? { generation } : {}) }
  binding_install(out, binding)
  return binding
}

// Only an explicit relink consults registry metadata. Never probe another room or send its key.
async function relink_denied(port: number, binding: Binding): Promise<Outcome> {
  const { session, owner, generation } = binding
  const headers = { 'x-board-owner': owner, ...generation_headers(generation) }
  const registry = await api_request(port, path_sessions, null, headers)

  if (registry.kind === 'unreachable' || registry.status !== 200) return refusal(registry)

  const { sessions } = registry.body

  if (!Array.isArray(sessions) || sessions.length > board_sessions_count_max) return invalid_reply()

  let present = false

  for (const entry of sessions) {
    if (typeof entry?.id !== 'string' || !board_id_pattern.test(entry.id)) return invalid_reply()

    if (entry.id === session) present = true
  }

  if (present) {
    return failure('not_authorized', 'The board exists but rejected this host binding.', {
      action: 'ask_human',
      message: 'Check the host owner and binding file. The board link grants no host control.',
    })
  }

  return failure(
    'binding_session_missing',
    `The bound board ${session} is not in this computer’s board registry.`,
    {
      action: 'ask_human',
      message:
        'Keep the binding file and check the board’s data directory. To start a new link, ' +
        'confirm with the user and rerun whiteboard-link with a new private binding path.',
    },
    1,
    { session },
  )
}

// The answer so far is an answer's kind of text, told by an agent at work.
const draft_tellable = (state: string | undefined, draft: string) =>
  state === 'working' && draft !== '' && reply_text_valid(draft)

// What is wrong with the words told beside a state, if anything.
function words_untellable(
  state: string | undefined,
  draft?: string,
  heard?: string,
  said?: string,
) {
  if (heard !== undefined && (heard === '' || !request_text_valid(heard))) {
    return 'Give --heard the words of the recording, as a request is.'
  }

  if (draft !== undefined && !draft_tellable(state, draft)) {
    return 'Give --draft with working: the answer so far, as an answer is.'
  }

  if (said !== undefined && !draft_tellable(state, said)) {
    return 'Give --said with working: a message to the person, as an answer is.'
  }

  return null
}

function streamed(port: number, binding: Binding, options: Options): Promise<Outcome> | Outcome {
  const lone = options.event && !options.state && !options.message && !options.draft
  return lone
    ? answer_stream(port, binding, options.event!, refusal)
    : usage('whiteboard-ack', 'Give --stream with --event alone: the answer is read from stdin.')
}

async function delivery(command: string, binding: Binding, given: Options): Promise<Outcome> {
  const options = message_filed(given)

  if (options === null) return message_file_usage(command)

  const port = await board_port()

  if (typeof port !== 'number') return port

  const ack = command === 'whiteboard-ack'

  if (ack && options.stream) return streamed(port, binding, options)

  const state = event_states.find((s) => s !== 'queued' && s === options.state)

  if (ack && (!options.event || options.event.length > 128 || state === undefined)) {
    return usage(command, 'Supply an event and an acknowledgement state.')
  }

  // The shapes being worked on are said at the end of the status line, where the board reads
  // them. An answer names shapes in its own comments, not here.
  const at = options.at?.split(/[\s,]+/u).filter((id) => id !== '') ?? []
  const focused = at.length > 0 ? status_focused(options.message ?? '', at) : null

  if (at.length > 0 && (state === undefined || event_state_terminal(state) || focused === null)) {
    return usage(command, 'Give --at with received or working: up to 16 shape ids that fit.')
  }

  const message = focused ?? options.message

  // A status line while working; the answer for the pad when the request ends.
  if (ack && state !== undefined && !event_message_valid(state, message)) {
    return event_state_terminal(state)
      ? usage(command, `Give --message as an answer of 1 to ${text_code_points_max} characters.`)
      : usage(command, `Keep a --message for ${state} to ${message_length_max} characters.`)
  }

  const query = `?protocol=${protocol_text}&${board_query(binding.session)}`
  const route = `${whiteboard_path}${ack ? 'ack' : 'poll'}${query}`
  const { draft, heard, said } = options
  const untellable = words_untellable(state, draft, heard, said)

  if (untellable !== null) return usage(command, untellable)

  const body = ack
    ? JSON.stringify({ event: options.event, state: options.state, message, draft, heard, said })
    : null
  const answer = await api_request(port, route, body, binding_headers(binding))

  if (answer.kind !== 'answer' || answer.status !== 200) return refusal(answer)

  if (ack) {
    const { session, event, state } = answer.body

    if (session !== binding.session || event !== options.event || state !== options.state) {
      return invalid_reply()
    }

    const data = { session, event, state }
    return success('acknowledged', JSON.stringify(data), binding.session, data)
  }

  if (answer.body.protocol !== whiteboard_protocol) return upgrade()

  const data = poll_checked(answer.body, binding)

  if (!data) return invalid_reply()

  return success('polled', JSON.stringify(data), binding.session, data)
}

// What a request carries beside its words, as a host is handed it: the page it was sent from,
// its pictures, recording, video and selection.
function carried_handed(event: BoardEvent) {
  const { page, page_name, crop, crops, voice, video, selection, selected_shapes } = event
  return {
    ...(page !== undefined && { page }),
    ...(page_name !== undefined && { page_name }),
    ...(crop && { crop }),
    ...(crops && { crops, pictures_count: 1 + crops.length }),
    ...(voice && { voice }),
    ...(video && { video }),
    ...(selection && { selection, selected_shapes }),
  }
}

// Select only public protocol fields. Text is an opaque value, not a bag of fields to redact.
function poll_checked(body: Record<string, unknown>, binding: Binding) {
  const { session, owner, sketch_hash, agent_revision, events } = body

  if (
    session !== binding.session ||
    owner !== binding.owner ||
    typeof sketch_hash !== 'string' ||
    !document_hash_pattern.test(sketch_hash) ||
    typeof agent_revision !== 'number' ||
    !Number.isSafeInteger(agent_revision) ||
    agent_revision < 0 ||
    !Array.isArray(events) ||
    events.length > events_count_max
  )
    return null

  const pending = []

  for (const value of events) {
    if (!value || typeof value !== 'object') return null

    const event = value as BoardEvent
    const { id, kind, request_id, sketch_hash, created_at_ms, state, text, include_sketch } = event
    const { asked_by, asked_from } = value as { asked_by?: unknown; asked_from?: unknown }

    if (
      !event_kinds.some((known) => known === kind) ||
      typeof id !== 'string' ||
      !/^[0-9a-f-]{36}$/.test(id) ||
      typeof request_id !== 'string' ||
      !request_id_pattern.test(request_id) ||
      typeof sketch_hash !== 'string' ||
      !document_hash_pattern.test(sketch_hash) ||
      !Number.isSafeInteger(created_at_ms) ||
      created_at_ms < 0 ||
      !['queued', 'received', 'working'].includes(state) ||
      (text !== undefined && (!request_text_valid(text) || !text.length)) ||
      (include_sketch !== undefined && typeof include_sketch !== 'boolean') ||
      !selection_delivery_valid(event.selection, event.selected_shapes, include_sketch, session) ||
      !event_carried_here(event, String(session)) ||
      (event.crops && !event.crop) ||
      !event_request_complete(event) ||
      !asker_valid(asked_by, asked_from)
    )
      return null

    // Preserve the old whole-sketch meaning only when the original event requested it.
    const sketch = include_sketch === undefined ? {} : { include_sketch }
    pending.push({
      id,
      kind,
      request_id,
      sketch_hash,
      created_at_ms,
      state,
      text,
      ...sketch,
      ...carried_handed(event),
      ...(asked_by !== undefined && { asked_by, ...(asked_from !== undefined && { asked_from }) }),
    })
  }

  const protocol = whiteboard_protocol
  return { protocol, session, owner, sketch_hash, agent_revision, events: pending }
}

function refusal(answer: ApiAnswer): Outcome {
  if (answer.kind === 'unreachable')
    return failure(
      'not_running',
      'The board is not answering.',
      { action: 'ask_human', message: 'Check the board daemon on the computer.' },
      2,
    )

  const { code, message } = answer.body
  return failure(
    typeof code === 'string' && /^[a-z_]+$/.test(code) ? code : 'request_failed',
    typeof message === 'string' && message.endsWith('.') ? message : 'Board request failed.',
    { action: 'ask_human', message: 'Check the session binding and the board status.' },
  )
}
