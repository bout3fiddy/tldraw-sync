import fs from 'node:fs'
import { member_id_valid, member_label_valid, member_valid } from '../shared/board_member'
import { credential_pattern, whiteboard_path, whiteboard_protocol } from '../shared/whiteboard'
import { generation_headers } from '../shared/generation'
import { api_request, board_find } from './board_client'
import { data_directory } from './board_process'
import { daemon_upgrade, not_running, type Options } from './commands'
import { success, failure } from './output'
import { binding_install, binding_directory } from './whiteboard_file'
import { machine_headers } from './whiteboard_scope'

const inspect = {
  action: 'ask_human' as const,
  message: 'Check whiteboard-members before retrying.',
}

export async function membership_command(operation: string, options: Options) {
  const { session, member, revision, label, out, chat } = options
  const action = operation === 'members' ? 'list' : operation
  const adding = action === 'join' || action === 'replace'
  const removing = action === 'replace' || action === 'revoke'

  if (
    !session ||
    (adding && (!out || !member_label_valid(label))) ||
    (chat !== undefined && (action !== 'join' || !member_label_valid(chat) || chat === label)) ||
    (removing && (!member_id_valid(member) || !revision || !credential_pattern.test(revision)))
  ) {
    return failure('usage_error', 'Supply an exact board and the required membership fields.', {
      action: 'fix_usage',
      command: `tldraw-sync whiteboard-${operation} --help`,
    })
  }

  if (adding && out) {
    binding_directory(out, true)

    if (fs.lstatSync(out, { throwIfNoEntry: false })) {
      return failure('binding_exists', 'Use a new private binding file.', inspect)
    }
  }

  const found = await board_find(data_directory())

  if (found.kind !== 'running') return not_running(found)

  const { port, generation, protocol } = found.status

  if (protocol !== whiteboard_protocol) return daemon_upgrade()

  const answer = await api_request(
    port,
    `${whiteboard_path}members?session=${session}`,
    JSON.stringify({ action, label, member, revision, chat }),
    { ...machine_headers(), ...generation_headers(generation) },
  )

  if (answer.kind !== 'answer') return failure('unconfirmed', 'No membership receipt.', inspect)

  const { body } = answer

  if (answer.status === 409 && typeof body.code === 'string') {
    const problems: Record<string, string> = {
      invalid_label: 'Choose a different label on this board.',
      membership_changed: 'Membership changed. Review the current list before confirming.',
      unavailable: 'Choose a listed board other than the personal board.',
      members_full: 'Membership storage is full.',
      member_writing: 'This member is committing an edit. Retry after it settles.',
    }
    const message = Object.hasOwn(problems, body.code) && problems[body.code]

    if (message) return failure(body.code, message, inspect)
  }

  if (answer.status !== 200 || body.session !== session) {
    return failure(
      'membership_refused',
      'Check membership, label, revision and daemon version.',
      inspect,
    )
  }

  return membership_receipt(action, options, session, generation, body)
}

function membership_receipt(
  action: string, options: Options, session: string, generation: string | undefined,
  body: Record<string, unknown>,
) {
  const { member, label, out } = options
  const adding = action === 'join' || action === 'replace'

  if (
    action === 'list' &&
    Array.isArray(body.members) &&
    body.members.every(member_valid) &&
    typeof body.revision === 'string' &&
    credential_pattern.test(body.revision)
  ) {
    const { members, revision, listening } = body

    if (!Array.isArray(listening) || !listening.every(member_id_valid)) {
      return failure('invalid_response', 'Unexpected listener list.', inspect)
    }

    const lines = members.map(
      (m) => `${m.id}: ${m.label}${listening.includes(m.id) ? ' (listening)' : ''}`,
    )
    lines.push(`Revision: ${revision}`)
    return success('members', lines.join('\n'), session, { session, members, revision, listening })
  }

  if (action === 'revoke' && body.revoked === member) {
    return success('revoked', 'Member revoked.', session, { session, member })
  }

  const { owner, token } = body

  if (
    !adding ||
    !out ||
    !member_id_valid(owner) ||
    owner === 'initial' ||
    body.generation !== generation ||
    typeof token !== 'string' ||
    !credential_pattern.test(token)
  ) {
    return failure('invalid_response', 'Unexpected membership receipt.', inspect)
  }

  binding_install(out, { session, owner, token, ...(generation && { generation }) })
  return success('joined', `Joined ${session} as ${label}.`, session, {
    session,
    member: owner,
    binding_file: out,
  })
}
