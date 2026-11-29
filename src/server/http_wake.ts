import { assert } from '../shared/assert'
import { wake_actions, wake_receiver_valid } from '../shared/wake'
import type { BoardRegistry } from './board_registry'
import type { BoardWake } from './board_wake'
import { body_read, json_error, lookup_error } from './http_body'
import { json_no_store } from './http_sessions'

export async function wake_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  wake: BoardWake,
  current: () => boolean,
  member = 'initial',
) {
  const body = await body_read(request, 256)

  if (!body.ok) return body.response

  if (!current()) return json_error(403, 'binding_changed', 'Use the current binding.')

  const value = body.value as Record<string, unknown> | null
  const action = wake_actions.find((name) => name === value?.action)
  const receiver = value?.receiver

  if (
    !value ||
    !action ||
    Object.keys(value).length !== (action === 'enable' ? 2 : 1) ||
    (action === 'enable' && !wake_receiver_valid(receiver))
  ) {
    return json_error(400, 'invalid_registration', 'Supply an exact wake action and receiver name.')
  }

  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  assert(lookup.board.session === session, 'only the authorized board can be registered')
  assert(current(), 'the decoded operation still holds the term')

  if (action === 'enable') {
    assert(typeof receiver === 'string', 'enable has a checked receiver name')
    const refusal = wake.enable(lookup.board, receiver, member)

    if (refusal) return json_error(409, 'wake_conflict', refusal)
  }

  if (action === 'disable') wake.disable(lookup.board, member)

  return json_no_store(wake.status(lookup.board, member))
}
