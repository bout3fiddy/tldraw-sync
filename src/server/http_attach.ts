import { createHmac } from 'node:crypto'
import { authorized, takeover_key } from './whiteboard_keys'
import { takeover_scope, type TakeoverAction } from '../shared/takeover_scope'
import { assert } from '../shared/assert'
import { board_default_id, board_id_pattern } from '../shared/board_session'
import {
  credential_pattern,
  owner_pattern,
  whiteboard_protocol,
  type Binding,
} from '../shared/whiteboard'
import type { BoardRegistry } from './board_registry'
import { body_read, json_error } from './http_body'
import { json_no_store } from './http_sessions'

const unavailable = () => json_error(503, 'board_unavailable', 'A board is busy or unavailable.')

export class BindingArchiveFull extends Error {}

export type PrepareBinding = (revision: string, binding: Binding) => void

// The stage signs the exact action locally; a chat or host token cannot sign a move.
const stage_authorized = (
  request: Request,
  key: string,
  generation: string | null,
  action: TakeoverAction,
  target: string,
  owner: string,
  revision: unknown,
) => {
  if (
    action === 'inspect'
      ? revision !== ''
      : typeof revision !== 'string' || !credential_pattern.test(revision)
  )
    return false

  const scope = takeover_scope(action, target, owner, String(revision))
  const expected = createHmac('sha256', takeover_key(key, generation)).update(scope).digest('hex')
  return authorized(request, expected)
}

export async function attach_route(
  request: Request,
  registry: BoardRegistry,
  key: string,
  action: 'inspect' | 'attach',
  prepare?: PrepareBinding,
  stage_target?: string,
) {
  const body = await body_read(request, 1024)

  if (!body.ok) return body.response

  const fields = body.value as Record<string, unknown> | null
  const session = fields?.session
  const owner = fields?.owner
  const allowed = ['session', 'owner', 'protocol']

  if (action === 'attach')
    allowed.push('workflow_version', 'revision', 'leave', 'displace', 'interrupt')

  if (
    fields?.protocol !== whiteboard_protocol ||
    (action === 'attach' && fields.workflow_version !== 1) ||
    typeof session !== 'string' ||
    !board_id_pattern.test(session) ||
    typeof owner !== 'string' ||
    !owner_pattern.test(owner) ||
    Object.keys(fields).some((k) => !allowed.includes(k))
  ) {
    return json_error(400, 'invalid_request', 'Supply an exact board id and a bounded owner id.')
  }

  if (
    stage_target &&
    (stage_target !== session ||
      !stage_authorized(
        request,
        key,
        registry.generation,
        action,
        session,
        owner,
        fields.revision ?? '',
      ))
  ) {
    return json_error(403, 'not_authorized', 'Use the local takeover key for this assignment.')
  }

  if (session === board_default_id) {
    return json_error(409, 'personal_board', 'The personal default board cannot be linked.')
  }

  if (!registry.find(session)) return json_error(404, 'unknown_session', 'No such board.')

  if (action === 'inspect') {
    const snapshot = registry.inspect_deliveries(key, session, owner)
    return snapshot ? json_no_store({ ...snapshot.public, workflow_version: 1 }) : unavailable()
  }

  return commit_attach(registry, key, session, owner, fields, prepare, stage_target !== undefined)
}

const commit_attach = (
  registry: BoardRegistry,
  key: string,
  session: string,
  owner: string,
  fields: Record<string, unknown>,
  prepare: PrepareBinding | undefined,
  stage: boolean,
) => {
  const generation = registry.generation ? { generation: registry.generation } : {}
  const save = (revision: string, token: string) => {
    prepare?.(revision, { session, owner, token, ...generation })
  }
  let result: ReturnType<BoardRegistry['attach']>

  try {
    result = registry.attach(key, session, owner, fields, save)
  } catch (error) {
    if (!(error instanceof BindingArchiveFull)) throw error

    return json_error(
      409,
      'binding_archive_full',
      'Move obsolete files out of the bindings folder.',
    )
  }

  if (result !== 'attached') return attach_refused(result)

  assert(registry.owner(session) === owner, 'only the new writer receives the private binding')
  assert(registry.find(session) !== null, 'the same listed board is returned')

  if (stage) return json_no_store({ session, owner, revision: fields.revision })

  return json_no_store({
    owner,
    session,
    token: registry.credential(key, 'host', session, owner),
    ...generation,
  })
}

const attach_refused = (result: Exclude<ReturnType<BoardRegistry['attach']>, 'attached'>) => {
  if (result === 'already_bound') {
    return json_error(409, 'already_bound', 'Use the current private binding to reopen this board.')
  }

  if (result === 'assignment_changed') {
    return json_error(409, 'assignment_changed', 'Inspect the board again before attaching.')
  }

  if (result === 'confirmation_required') {
    return json_error(409, 'confirmation_required', 'Confirm each ownership change separately.')
  }

  if (result === 'in_flight') {
    return json_error(409, 'event_in_flight', 'A previous delivery is unresolved. No boards moved.')
  }

  return unavailable()
}
