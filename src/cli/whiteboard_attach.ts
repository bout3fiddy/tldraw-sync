import fs from 'node:fs'
import { AssertionError } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import { generation_headers, generation_valid } from '../shared/generation'
import {
  credential_pattern,
  owner_pattern,
  whiteboard_path,
  whiteboard_protocol,
} from '../shared/whiteboard'
import { api_request, board_find, type ApiAnswer } from './board_client'
import { delivery_summary, takeover_plan } from '../shared/takeover'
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
      (interrupt && interrupt !== '~' && !credential_pattern.test(interrupt)) ||
      (leave && leave !== '~' && !board_id_pattern.test(leave)) ||
      (displace && displace !== '~' && !owner_pattern.test(displace)))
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
    JSON.stringify({
      protocol, owner, session, revision,
      leave: leave === '~' ? null : leave,
      displace: displace === '~' ? null : displace,
      interrupt: interrupt === '~' ? null : interrupt,
      ...(action === 'attach' ? { workflow_version: 1 } : {}),
    }),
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
      'Assignment saved. Use the private bindings file for the inspected revision.',
      inspect_again,
    )
  }

  return success(
    'attached',
    `Attached to ${session}. Anyone with its link can chat with this host.`,
    session,
    { session },
  )
}

function inspected(session: string, data: Record<string, unknown>): Outcome {
  if (!takeover_plan(data, session)) return invalid()

  const { revision, leave, displace, recovery, deliveries, interrupted } = data
  const changes = [
    `Target: ${session}. Revision: ${revision}.`,
    `Leave: ${leave ?? '~'}. Displace: ${displace ?? '~'}.`,
    ...deliveries.map(delivery_summary),
    ...interrupted.map((e) => `Interrupt ${e.session}: ${e.id} (${e.state}).`),
    `Interrupt exposed unfinished deliveries without replay: ${recovery ?? '~'}.`,
  ]
  return success('inspected', changes.join('\n'), session, {
    workflow_version: 1, session, revision, leave, displace, deliveries, recovery, interrupted,
  })
}
