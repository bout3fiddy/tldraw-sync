import { member_id_valid, member_label_valid } from '../shared/board_member'
import { credential_pattern } from '../shared/whiteboard'
import { assert } from '../shared/assert'
import type { BoardRegistry } from './board_registry'
import { body_read, json_error } from './http_body'
import { json_no_store } from './http_sessions'

// The router requires loopback, no browser Origin, the generation fence and the operator key.
export async function membership_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  key: string,
) {
  const body = await body_read(request, 2048)

  if (!body.ok) return body.response

  const value = body.value as Record<string, unknown> | null
  const action = value?.action
  const label = value?.label
  const remove = value?.member
  const revision = value?.revision
  const chat = value?.chat
  const carries = chat !== undefined
  const adds = action === 'join' || action === 'replace'
  const removes = action === 'revoke' || action === 'replace'

  if (
    !value ||
    (!adds && !removes && action !== 'list') ||
    (adds && !member_label_valid(label)) ||
    (carries && (action !== 'join' || !member_label_valid(chat) || chat === label)) ||
    (removes &&
      (!member_id_valid(remove) ||
        typeof revision !== 'string' ||
        !credential_pattern.test(revision))) ||
    Object.keys(value).length !== 1 + Number(adds) + Number(removes) * 2 + Number(carries)
  ) {
    return json_error(400, 'invalid_membership', 'Supply the exact membership action and fields.')
  }

  if (!registry.find(session)) return json_error(404, 'unknown_board', 'No such board.')

  if (action === 'list') return members_listed(registry, session, key)

  const result = registry.change_members(
    key,
    session,
    adds ? String(label) : null,
    removes ? String(remove) : undefined,
    removes ? String(revision) : undefined,
    carries ? String(chat) : undefined,
  )

  if (typeof result === 'string') {
    return json_error(409, result, 'Membership unchanged. Check the board, label and revision.')
  }

  const member = result.member

  if (!member) return json_no_store({ session, revoked: remove })

  assert(adds, 'only join or replace returns a new binding')
  assert(member.id !== remove, 'replacement cannot revive a retired credential')
  return json_no_store({
    session,
    owner: member.id,
    token: registry.credential(key, session, member.id),
    ...(registry.generation && { generation: registry.generation }),
  })
}

// The board's members, which of them listen now, and the revision a change must name.
function members_listed(registry: BoardRegistry, session: string, key: string) {
  const members = registry.members(session)
  const listening = members.filter((m) => registry.listening(session, m.id)).map((m) => m.id)
  assert(listening.length <= members.length, 'only members listen')
  assert(new Set(members.map((m) => m.label)).size === members.length, 'each member is named once')
  return json_no_store({
    session,
    members,
    listening,
    revision: registry.membership_revision(key, session),
  })
}
