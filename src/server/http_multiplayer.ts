// HTTP routes for board-scoped multiplayer (`/api/multiplayer/*`).
// All routes here are gated by the `multiplayer` feature flag in `http.ts` (`feature_closed`),
// so when the flag is off none of these execute. Every body is untrusted and bounded.

import { randomBytes } from 'node:crypto'
import { assert } from '../shared/assert'
import {
  board_draw_path,
  board_id_pattern,
  board_label,
} from '../shared/board_session'
import {
  guest_draft_shapes_max,
  path_multiplayer,
  person_name_length_max,
  shape_is_guest,
} from '../shared/multiplayer'
import type { Board } from './board'
import type { BoardRegistry } from './board_registry'
import { body_discard, body_read, json_error, lookup_error } from './http_body'
import { guest_cookie_header, guests_store } from './http_guest_gate'
import type { GuestSession } from './guests'
import { json_no_store } from './http_sessions'
import { pairing_board, pairing_secure, type Pairing } from './pairing'
import { profile_name_read, profile_name_write } from './profile'

const small_body_bytes_max = 16 * 1024

export type MultiplayerContext = {
  readonly registry: BoardRegistry
  readonly home: string | null
  readonly owner: boolean
  readonly guest: GuestSession | null
  readonly secure: boolean
  readonly pairing: Pairing
  readonly handshake_origin: string | null
  readonly now_ms: number
}

export async function multiplayer_route(
  request: Request,
  url: URL,
  ctx: MultiplayerContext,
): Promise<Response> {
  assert(url.pathname.startsWith(path_multiplayer), 'only multiplayer paths come here')
  assert(!(ctx.owner && ctx.guest !== null), 'a caller is either owner or guest, never both')

  const sub = url.pathname.slice(path_multiplayer.length)

  if (sub === '/invite-info') return invite_info_route(request, url, ctx)
  if (sub === '/knock') return knock_route(request, ctx)
  if (sub === '/knock/poll') return knock_poll_route(request, ctx)
  if (sub === '/me') return me_route(request, ctx)
  if (sub === '/name') return name_route(request, ctx)

  const session = url.searchParams.get('session') ?? ''
  if (!board_id_pattern.test(session)) {
    await body_discard(request)
    return json_error(400, 'malformed_session', 'Name one valid board with ?session=<id>.')
  }

  if (ctx.guest !== null && ctx.guest.board !== session) {
    await body_discard(request)
    return json_error(403, 'guest_forbidden', 'Guest access is limited to one board.')
  }

  if (sub === '/chat') return people_chat_route(request, session, ctx)
  if (sub === '/draft') return draft_create_route(request, session, ctx)
  if (sub === '/draft/cancel') return draft_cancel_route(request, session, ctx)

  if (!ctx.owner) {
    await body_discard(request)
    return json_error(403, 'owner_only', 'Only the board owner may manage guests.')
  }

  if (sub === '/invite') return invite_create_route(request, session, ctx)
  if (sub === '/admit') return admit_route(request, session, ctx)
  if (sub === '/deny') return deny_route(request, session, ctx)
  if (sub === '/kick') return kick_route(request, session, ctx)
  if (sub === '/draft/decide') return draft_decide_route(request, session, ctx)

  await body_discard(request)
  return json_error(404, 'unknown_route', 'No such multiplayer route.')
}

function invite_info_route(request: Request, url: URL, ctx: MultiplayerContext): Response {
  assert(url.pathname === `${path_multiplayer}/invite-info`, 'invite info path')
  if (request.method !== 'GET') return json_error(405, 'method_not_allowed', 'Use GET.')

  const code = url.searchParams.get('code')
  const board_id = guests_store().invite_board(code, ctx.now_ms)
  if (board_id === null) return json_error(404, 'invalid_code', 'This invite expired or was used.')

  const listed = ctx.registry.find(board_id)
  if (listed === null) return json_error(404, 'not_found', 'That board is no longer available.')

  const owner_name = profile_name_read(ctx.home) || 'Host'
  assert(owner_name.length > 0, 'owner display label is non-empty')
  return json_no_store({ board: board_id, board_name: board_label(listed), owner_name })
}

async function knock_route(request: Request, ctx: MultiplayerContext): Promise<Response> {
  assert(ctx.now_ms >= 0, 'knock runs at a finite time')
  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use POST to knock.')
  }

  const body = await body_read(request, 1024)
  if (!body.ok) return body.response

  const { code, name } = (body.value ?? {}) as { code?: unknown; name?: unknown }
  const board_id = guests_store().invite_board(code, ctx.now_ms)
  if (board_id === null) return json_error(404, 'invalid_code', 'This invite expired or was used.')

  const agents = ctx.registry.members(board_id).map((m) => m.label)
  const owner_name = profile_name_read(ctx.home)
  const outcome = guests_store().knock(code, name, agents, owner_name, ctx.now_ms)

  if (outcome === 'invalid_code') {
    return json_error(404, 'invalid_code', 'This invite expired or was used.')
  }
  if (outcome === 'invalid_name') {
    const msg = `Choose a plain name (1-${person_name_length_max} chars), not host or agent.`
    return json_error(400, 'invalid_name', msg)
  }
  if (outcome === 'full') return json_error(429, 'knocks_full', 'Too many guests knocking at once.')

  assert(outcome.board === board_id, 'knock stays on the invited board')
  return json_no_store(outcome)
}

async function knock_poll_route(request: Request, ctx: MultiplayerContext): Promise<Response> {
  assert(ctx.now_ms >= 0, 'poll runs at a finite time')
  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use POST to check knock status.')
  }

  const body = await body_read(request, 1024)
  if (!body.ok) return body.response

  const { id, secret } = (body.value ?? {}) as { id?: unknown; secret?: unknown }
  const polled = guests_store().knock_poll(id, secret, ctx.now_ms)
  if (polled === null) return json_error(404, 'unknown_knock', 'No such knock is waiting.')

  if (polled.state !== 'admitted') return json_no_store(polled)

  const board_url = board_draw_path(polled.guest.board)
  assert(board_url.startsWith('/'), 'board path is absolute')
  return new Response(
    JSON.stringify({ state: 'admitted', guest: polled.guest, board_url }),
    {
      status: 200,
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
        'set-cookie': guest_cookie_header(polled.token, ctx.secure),
      },
    },
  )
}

function me_route(request: Request, ctx: MultiplayerContext): Response {
  assert(request.url.length > 0, 'request carries a url')
  if (request.method !== 'GET') return json_error(405, 'method_not_allowed', 'Use GET.')

  const owner_name = profile_name_read(ctx.home) ?? ''
  if (ctx.guest !== null) {
    const listed = ctx.registry.find(ctx.guest.board)
    assert(ctx.guest.board.length > 0, 'guest is bound to a board')
    return json_no_store({
      role: 'guest',
      guest: ctx.guest,
      board_name: listed ? board_label(listed) : 'Board',
      owner_name: owner_name || 'Host',
    })
  }
  if (!ctx.owner) return json_error(403, 'not_authorized', 'Not authorized.')
  return json_no_store({ role: 'owner', owner_name })
}

async function name_route(request: Request, ctx: MultiplayerContext): Promise<Response> {
  assert(request.method.length > 0, 'name route checks method')
  if (!ctx.owner) {
    await body_discard(request)
    return json_error(403, 'owner_only', 'Only the owner may change their display name.')
  }
  if (request.method === 'GET') {
    return json_no_store({ name: profile_name_read(ctx.home) ?? '' })
  }
  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use GET or POST.')
  }
  if (ctx.home === null) return json_error(503, 'no_home', 'Settings storage is unavailable.')

  const body = await body_read(request, 1024)
  if (!body.ok) return body.response

  const raw = (body.value as { name?: unknown } | null)?.name
  const saved = profile_name_write(ctx.home, raw)
  if (saved === null) {
    return json_error(400, 'invalid_name', `Use up to ${person_name_length_max} plain characters.`)
  }
  assert(saved.length <= person_name_length_max, 'saved owner name is bounded')
  return json_no_store({ name: saved })
}

async function invite_create_route(
  request: Request,
  session: string,
  ctx: MultiplayerContext,
): Promise<Response> {
  assert(ctx.owner, 'only the owner mints invites')
  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use POST to create an invite.')
  }
  await body_discard(request)
  if (ctx.registry.find(session) === null) return lookup_error({ kind: 'not_found' })

  const { code, expires_ms } = guests_store().invite_create(session, ctx.now_ms)
  const page = board_draw_path(session)
  const base = ctx.handshake_origin
    ? pairing_secure(ctx.handshake_origin, page).url
    : pairing_board(ctx.pairing, page).url
  const invite_url = `${base}?guest=${code}`
  assert(invite_url.includes(`?guest=${code}`), 'invite link carries the 1-time code')
  return json_no_store({ code, url: invite_url, expires_ms })
}

async function admit_route(
  request: Request,
  session: string,
  ctx: MultiplayerContext,
): Promise<Response> {
  assert(ctx.owner, 'only the owner admits guests')
  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use POST to admit a guest.')
  }
  const body = await body_read(request, 1024)
  if (!body.ok) return body.response

  const knock_id = (body.value as { knock_id?: unknown } | null)?.knock_id
  const result = guests_store().admit(session, knock_id, ctx.now_ms)
  if (result === 'missing') return json_error(404, 'unknown_knock', 'No such guest is waiting.')
  if (result === 'full') return json_error(409, 'guests_full', 'Guest limit reached.')

  assert(result.board === session, 'admitted guest belongs to this board')
  return json_no_store({ status: 'admitted', guest: result })
}

async function deny_route(
  request: Request,
  session: string,
  ctx: MultiplayerContext,
): Promise<Response> {
  assert(ctx.owner, 'only the owner denies knocks')
  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use POST to deny a guest.')
  }
  const body = await body_read(request, 1024)
  if (!body.ok) return body.response

  const knock_id = (body.value as { knock_id?: unknown } | null)?.knock_id
  const ok = guests_store().deny(session, knock_id)
  if (!ok) return json_error(404, 'unknown_knock', 'No such guest is waiting.')
  assert(ok === true, 'knock was denied')
  return json_no_store({ status: 'denied' })
}

async function kick_route(
  request: Request,
  session: string,
  ctx: MultiplayerContext,
): Promise<Response> {
  assert(ctx.owner, 'only the owner kicks guests')
  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use POST to end a guest session.')
  }
  const body = await body_read(request, 1024)
  if (!body.ok) return body.response

  const { guest_id, all } = (body.value ?? {}) as { guest_id?: unknown; all?: unknown }
  if (all === true) {
    const removed = guests_store().end_board(session)
    assert(removed >= 0, 'room close count is non-negative')
    return json_no_store({ status: 'ended', removed })
  }
  if (!guests_store().kick(session, guest_id)) {
    return json_error(404, 'unknown_guest', 'No such guest is in this room.')
  }
  return json_no_store({ status: 'kicked', guest_id })
}

async function people_chat_route(
  request: Request,
  session: string,
  ctx: MultiplayerContext,
): Promise<Response> {
  assert(ctx.owner || ctx.guest !== null, 'people chat requires owner or guest')
  const lookup = ctx.registry.board(session)
  if (lookup.kind !== 'board') return lookup_error(lookup)
  const board = lookup.board

  if (request.method === 'GET') {
    const since = ctx.guest !== null ? ctx.guest.admitted_ms : 0
    const messages = board.multiplayer.list_messages(since)
    const drafts = board.multiplayer.list_drafts(ctx.guest?.id ?? null)
    const owner_name = profile_name_read(ctx.home) || 'Host'
    const guest_shapes_count = board.shapes().filter(shape_is_guest).length
    if (ctx.guest !== null) {
      return json_no_store({
        changes: board.multiplayer.changes,
        owner_name,
        messages,
        drafts,
        guest_shapes_count,
      })
    }
    return json_no_store({
      changes: board.multiplayer.changes,
      owner_name,
      messages,
      drafts,
      guests: guests_store().list(session, ctx.now_ms),
      knocks: guests_store().knocks_waiting(session, ctx.now_ms),
      invites: guests_store().invites_active(session, ctx.now_ms),
      guest_shapes_count,
    })
  }

  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use GET or POST.')
  }

  const body = await body_read(request, small_body_bytes_max)
  if (!body.ok) return body.response

  const text = (body.value as { text?: unknown } | null)?.text
  const kind = ctx.guest !== null ? 'guest' : 'owner'
  const author_id = ctx.guest?.id ?? null
  const author_name = ctx.guest?.name ?? (profile_name_read(ctx.home) || 'Owner')
  const text_raw = String(text ?? '')
  const posted = board.multiplayer.post_message(kind, author_id, author_name, text_raw, ctx.now_ms)
  if (posted === null) return json_error(400, 'invalid_text', 'Write a plain non-empty message.')

  assert(posted.author_kind === kind, 'posted message records real sender role')
  return json_no_store({ message: posted })
}

async function draft_create_route(
  request: Request,
  session: string,
  ctx: MultiplayerContext,
): Promise<Response> {
  assert(board_id_pattern.test(session), 'draft targets one board')
  if (request.method !== 'POST' || ctx.guest === null) {
    await body_discard(request)
    return json_error(ctx.guest === null ? 403 : 405, 'guest_draft_only', 'Guests POST drafts.')
  }
  const body = await body_read(request, small_body_bytes_max)
  if (!body.ok) return body.response

  const lookup = ctx.registry.board(session)
  if (lookup.kind !== 'board') return lookup_error(lookup)

  const { text, shape_ids, agent } = (body.value ?? {}) as {
    text?: unknown
    shape_ids?: unknown
    agent?: unknown
  }
  const ids = Array.isArray(shape_ids)
    ? shape_ids.filter((x): x is string => typeof x === 'string')
    : []
  if (ids.length > guest_draft_shapes_max) {
    return json_error(400, 'too_many_shapes', `Attach at most ${guest_draft_shapes_max} scribbles.`)
  }

  const by_id = new Map(lookup.board.shapes().map((s) => [s.id, s]))
  const shapes = ids.map((id) => by_id.get(id)).filter((s) => s !== undefined)
  if (shapes.length !== ids.length) {
    return json_error(409, 'missing_shape', 'Some attached scribbles are no longer on the board.')
  }

  const target_agent =
    typeof agent === 'string' && agent.trim() !== '' ? agent.trim().slice(0, 40) : null
  const created = lookup.board.multiplayer.draft_create({
    guest_id: ctx.guest.id,
    guest_name: ctx.guest.name,
    agent: target_agent,
    text: typeof text === 'string' ? text : '',
    shapes,
    now_ms: ctx.now_ms,
  })
  if (created === 'invalid') return json_error(400, 'invalid_draft', 'Check the draft words.')
  if (created === 'forbidden_shape') {
    return json_error(403, 'forbidden_shape', 'Guests may only attach their own scribbles.')
  }
  if (created === 'full') return json_error(409, 'drafts_full', 'Too many pending drafts.')

  const { shapes: _, ...view } = created
  assert(view.bundle_hash.length === 16, 'draft is frozen by hash')
  return json_no_store({ draft: view })
}

async function draft_cancel_route(
  request: Request,
  session: string,
  ctx: MultiplayerContext,
): Promise<Response> {
  assert(board_id_pattern.test(session), 'cancel targets one board')
  if (request.method !== 'POST' || ctx.guest === null) {
    await body_discard(request)
    return json_error(403, 'guest_only', 'Only the guest may withdraw their draft.')
  }
  const body = await body_read(request, 1024)
  if (!body.ok) return body.response

  const lookup = ctx.registry.board(session)
  if (lookup.kind !== 'board') return lookup_error(lookup)

  const draft_id = String((body.value as { draft_id?: unknown } | null)?.draft_id ?? '')
  if (!lookup.board.multiplayer.draft_cancel(draft_id, ctx.guest.id)) {
    return json_error(404, 'unknown_draft', 'No such pending draft.')
  }
  assert(draft_id.length > 0, 'cancelled draft was named')
  return json_no_store({ status: 'dismissed', draft_id })
}

async function draft_decide_route(
  request: Request,
  session: string,
  ctx: MultiplayerContext,
): Promise<Response> {
  assert(ctx.owner, 'only the owner accepts or dismisses guest drafts')
  if (request.method !== 'POST') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use POST to decide a draft.')
  }
  const body = await body_read(request, small_body_bytes_max)
  if (!body.ok) return body.response

  const lookup = ctx.registry.board(session)
  if (lookup.kind !== 'board') return lookup_error(lookup)

  const { draft_id, bundle_hash, action, edited_text } = (body.value ?? {}) as {
    draft_id?: unknown
    bundle_hash?: unknown
    action?: unknown
    edited_text?: unknown
  }
  if (
    typeof draft_id !== 'string' ||
    typeof bundle_hash !== 'string' ||
    (action !== 'accept' && action !== 'dismiss')
  ) {
    return json_error(400, 'invalid_decision', 'Provide draft_id, bundle_hash, and action.')
  }

  if (action === 'accept' && ctx.registry.members(session).length === 0) {
    return json_error(409, 'not_linked', 'No agent is linked to this board.')
  }

  const decided = lookup.board.multiplayer.draft_decide(draft_id, bundle_hash, action, edited_text)
  if (!decided.ok) {
    const status = decided.code === 'missing' ? 404 : decided.code === 'invalid_text' ? 400 : 409
    return json_error(status, decided.code, 'Could not apply decision to this draft.')
  }
  if (decided.state === 'dismissed') {
    return json_no_store({ status: 'dismissed', draft_id })
  }

  const { draft, text: approved } = decided.accepted
  return queue_accepted_draft(lookup.board, ctx.registry, draft, approved, ctx.now_ms)
}

function request_id_v7(now_ms: number): string {
  assert(Number.isFinite(now_ms) && now_ms >= 0, 'uuidv7 takes a finite timestamp')
  const bytes = randomBytes(16)
  let time = Math.floor(now_ms)
  for (let i = 5; i >= 0; i -= 1) {
    bytes[i] = time % 256
    time = Math.floor(time / 256)
  }
  bytes[6] = 0x70 | (bytes[6]! & 15)
  bytes[8] = 0x80 | (bytes[8]! & 63)
  const hex = bytes.toString('hex')
  const id =
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-` +
    `${hex.slice(16, 20)}-${hex.slice(20)}`
  assert(id.length === 36, 'uuidv7 is 36 characters')
  return id
}

type AcceptedShape = import('../shared/document_hash').DocumentRecord

type AcceptedDraftMeta = {
  readonly id: string
  readonly guest_name: string
  readonly agent: string | null
  readonly bundle_hash: string
  readonly shapes: readonly AcceptedShape[]
}

function queue_accepted_draft(
  board: Board,
  registry: BoardRegistry,
  draft: AcceptedDraftMeta,
  approved_text: string,
  now_ms: number,
): Response {
  assert(approved_text.length > 0, 'accepted prompt has text')
  const prefix = draft.agent ? `@${draft.agent} ` : ''
  const composed = `${prefix}${approved_text}`.slice(0, 4000)
  const request_id = request_id_v7(now_ms)
  const shared = registry.managed(board.session)
  const event = board.queue_accepted_guest_draft(
    {
      request_id,
      text: composed,
      guest_name: draft.guest_name,
      bundle_hash: draft.bundle_hash,
      shapes: draft.shapes,
    },
    shared,
  )
  if (typeof event === 'string') {
    board.multiplayer.draft_revert_pending(draft.id)
    return json_error(409, event, 'Could not enqueue the approved draft right now.')
  }
  if (event.unpolled) registry.requests_ready(board.session)
  assert(event.request_id === request_id, 'queued event matches request id')
  return json_no_store({ status: 'accepted', event_id: event.id, request_id })
}
