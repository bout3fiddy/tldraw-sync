import { assert } from '../shared/assert'
import { board_default_id, board_id_pattern } from '../shared/board_session'
import { owner_pattern, whiteboard_protocol } from '../shared/whiteboard'
import type { BoardRegistry } from './board_registry'
import { body_read, json_error } from './http_body'
import { json_no_store } from './http_sessions'

const unavailable = () => json_error(503, 'board_unavailable', 'A board is busy or unavailable.')

// Same-machine machine-key authority is checked before entering either route. The revision
// binds both identities to the registry that was inspected, not to any drawing or chat text.
export async function attach_route(
  request: Request,
  registry: BoardRegistry,
  key: string,
  action: 'inspect' | 'attach',
) {
  const body = await body_read(request, 1024)

  if (!body.ok) return body.response

  const fields = body.value as Record<string, unknown> | null
  const session = fields?.session
  const owner = fields?.owner
  const allowed = ['session', 'owner', 'protocol']

  if (action === 'attach') allowed.push('revision', 'leave', 'displace', 'interrupt')

  if (
    fields?.protocol !== whiteboard_protocol ||
    typeof session !== 'string' ||
    !board_id_pattern.test(session) ||
    typeof owner !== 'string' ||
    !owner_pattern.test(owner) ||
    Object.keys(fields).some((k) => !allowed.includes(k))
  ) {
    return json_error(400, 'invalid_request', 'Supply an exact board id and a bounded owner id.')
  }

  if (session === board_default_id) {
    return json_error(409, 'personal_board', 'The personal default board cannot be linked.')
  }

  if (!registry.find(session)) return json_error(404, 'unknown_session', 'No such board.')

  if (action === 'inspect') {
    const snapshot = registry.inspect_deliveries(key, session, owner)
    return snapshot ? json_no_store(snapshot.public) : unavailable()
  }

  const result = registry.attach(key, session, owner, fields)

  if (result === 'assignment_changed') {
    return json_error(409, 'assignment_changed', 'Inspect the board again before attaching.')
  }

  if (result === 'confirmation_required') {
    return json_error(409, 'confirmation_required', 'Confirm each ownership change separately.')
  }

  if (result === 'in_flight') {
    return json_error(409, 'event_in_flight', 'A previous delivery is unresolved. No boards moved.')
  }

  if (result !== 'attached') return unavailable()

  assert(registry.owner(session) === owner, 'only the new writer receives the private binding')
  assert(registry.find(session) !== null, 'the same listed board is returned')
  return json_no_store({
    owner,
    session,
    token: registry.credential(key, 'host', session, owner),
    ...(registry.generation ? { generation: registry.generation } : {}),
  })
}
