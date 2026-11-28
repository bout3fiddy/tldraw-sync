import fs from 'node:fs'
import { AssertionError } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import { generation_headers, generation_valid } from '../shared/generation'
import {
  credential_pattern,
  events_count_max,
  owner_pattern,
  whiteboard_path,
  whiteboard_protocol,
} from '../shared/whiteboard'
import { api_request, board_find, type ApiAnswer } from './board_client'
import { data_directory } from './board_process'
import { daemon_upgrade, not_running, type Options } from './commands'
import { failure, success, type Outcome } from './output'
import { binding_directory, binding_install } from './whiteboard_file'
import { machine_headers } from './whiteboard_scope'

const inspect_again = { action: 'ask_human' as const, message: 'Inspect the assignment again.' }
const invalid = () => failure('invalid_response', 'Unexpected assignment response.', inspect_again)
const usage = (action: string) =>
  failure('usage_error', 'Check the selection and confirmations.', {
    action: 'fix_usage',
    command: `tldraw-sync whiteboard-${action} --help`,
  })

// Only extract an address. Never resolve, fetch, normalize or forward a supplied URL.
function selected_id(target: string, port: number): string | null {
  if (board_id_pattern.test(target)) return target

  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    const prefix = `http://${host}:${port}/s/`
    const id = target.slice(prefix.length)

    if (target.startsWith(prefix) && board_id_pattern.test(id)) return id
  }

  return null
}

export async function select_existing(action: 'inspect' | 'attach', options: Options) {
  const { target, owner, revision, leave, displace, interrupt, out } = options

  if (!target || target.length > 128 || !owner || !owner_pattern.test(owner)) return usage(action)

  if (
    action === 'attach' &&
    (!out ||
      !revision ||
      !credential_pattern.test(revision) ||
      (interrupt !== undefined && !credential_pattern.test(interrupt)) ||
      (leave !== undefined && !board_id_pattern.test(leave)) ||
      (displace !== undefined && !owner_pattern.test(displace)))
  )
    return usage(action)

  const found = await board_find(data_directory())

  if (found.kind !== 'running') return not_running(found)

  const { port, generation, native_only, protocol } = found.status

  if (
    !native_only ||
    protocol !== whiteboard_protocol ||
    (generation !== undefined && !generation_valid(generation))
  )
    return daemon_upgrade()

  const session = selected_id(target, port)

  if (session === null) return usage(action)

  if (out) {
    binding_directory(out, true)

    if (fs.lstatSync(out, { throwIfNoEntry: false })) {
      return failure('binding_exists', 'Choose a new private binding path.', inspect_again)
    }
  }

  const answer = await api_request(
    port,
    `${whiteboard_path}${action}`,
    JSON.stringify({ protocol, owner, session, leave, displace, revision, interrupt }),
    { ...machine_headers(), ...generation_headers(generation) },
  )

  if (answer.kind !== 'answer' || answer.status !== 200) return refused(answer)

  const data = answer.body

  if (data.session !== session) return invalid()

  if (action === 'inspect') return inspected(session, data)

  return installed(session, owner, out, generation, data)
}

function refused(answer: ApiAnswer) {
  if (answer.kind !== 'answer') {
    return failure('no_response', 'No assignment response. Inspect before retrying.', inspect_again)
  }

  const { code, message } = answer.body

  if (
    typeof code !== 'string' ||
    !/^[a-z_]{1,40}$/.test(code) ||
    typeof message !== 'string' ||
    message.length > 160 ||
    !message.endsWith('.')
  ) {
    return invalid()
  }

  return failure(code, message, inspect_again)
}

function installed(
  session: string,
  owner: string,
  out: string | null,
  generation: string | undefined,
  data: Record<string, unknown>,
) {
  const { token } = data

  if (
    !out ||
    data.generation !== generation ||
    owner !== data.owner ||
    typeof token !== 'string' ||
    !credential_pattern.test(token)
  )
    return invalid()

  try {
    binding_install(out, { session, owner, token, ...(generation ? { generation } : {}) })
  } catch (error) {
    if (error instanceof AssertionError) throw error

    return failure(
      'binding_install_failed',
      'Assignment saved, but binding installation failed. Inspect and use a new file.',
      inspect_again,
    )
  }

  return success(
    'attached',
    `Attached to ${session}. Existing iPad pairings still work.`,
    session,
    { session },
  )
}

function inspected(session: string, data: Record<string, unknown>): Outcome {
  const { revision, leave, displace } = data

  if (
    typeof revision !== 'string' ||
    !credential_pattern.test(revision) ||
    (leave !== null && (typeof leave !== 'string' || !board_id_pattern.test(leave))) ||
    (displace !== null && (typeof displace !== 'string' || !owner_pattern.test(displace)))
  ) {
    return invalid()
  }

  const changes = [`Selected ${session}.`, `Revision: ${revision}.`]

  if (leave) changes.push(`Leave board ${leave} without a host.`)

  if (displace) changes.push(`Replace host ${displace} on the selected board.`)

  const { recovery, deliveries } = data
  const assignment = { session, revision, leave, displace }

  // Older daemons can still confirm ordinary moves. Never synthesize a recovery token.
  if (deliveries === undefined && recovery === undefined) {
    return success('inspected', changes.join('\n'), session, assignment)
  }

  if (recovery !== null && (typeof recovery !== 'string' || !credential_pattern.test(recovery))) {
    return invalid()
  }

  if (!Array.isArray(deliveries) || deliveries.length !== (leave ? 2 : 1)) return invalid()

  for (const [index, row] of deliveries.entries()) {
    if (!row || row.session !== (index === 0 ? session : leave)) return invalid()

    const { unpolled, queued, received, working } = row
    const counts = [unpolled, queued, received, working]

    if (
      Object.keys(row).length !== 5 ||
      counts.some((n) => !Number.isSafeInteger(n) || n < 0) ||
      unpolled + queued + received + working > events_count_max
    )
      return invalid()

    changes.push(
      `${row.session}: ${unpolled} unpolled; ` +
        `${queued} exposed queued, ${received} received, ${working} working.`,
    )
  }

  if (recovery) changes.push(`Recovery (requires human confirmation): ${recovery}.`)

  return success('inspected', changes.join('\n'), session, { ...assignment, deliveries, recovery })
}
