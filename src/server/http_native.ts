// The routes of a native board's shared scene. The host, with its binding, reads the scene with
// the hash of every record and edits it; a page on the board reverts one revision, which is how
// the iPad's Undo and Redo reach the agent's work. Bodies are untrusted, bounded and fully checked
// before the board sees them; the board decides every write against the room as it is.

import { record_packed, record_plain } from '../shared/ink_points'
import { shape_is_guest } from '../shared/multiplayer'
import type { BoardMember } from '../shared/board_member'
import { assert } from '../shared/assert'
import { picture_shape_problem } from '../shared/board_picture'
import { board_id_pattern } from '../shared/board_session'
import {
  native_edit_bytes_max,
  native_request_id_pattern,
  native_revert_bytes_max,
  sequence_valid,
} from '../shared/native_scene'
import { whiteboard_protocol } from '../shared/whiteboard'
import { toRichText } from '@tldraw/tlschema'
import type { Board } from './board'
import type { BoardRegistry } from './board_registry'
import { body_read, json_error, lookup_error } from './http_body'
import { json_no_store } from './http_sessions'
import { scene_request_parse } from './native_scene_request'
import { edit_defaults_load } from './native_edit_fill'
import { pages_max } from '../shared/page_name'
import type { RevisionConflict } from './native_edit_revision'
import type { NativeOutcome } from './native_scene'

const edit_fields = [
  'request_id',
  'base_sequence',
  'adds',
  'updates',
  'deletes',
  'view_controls',
  'dry_run',
]

export function native_scene_route(board: Board): Response {
  const scene = board.native.scene_read()
  assert(scene.base_sequence === board.native.revision + 1, 'hashes and base describe one read')
  // Unapproved guest shapes stay invisible to agents reading the native scene.
  const visible = scene.records.filter((record) => !shape_is_guest(record))
  const hashes = Object.fromEntries(
    visible
      .filter((record) => record.id in scene.hashes)
      .map((record) => [record.id, scene.hashes[record.id]!]),
  )
  return json_no_store({
    protocol: whiteboard_protocol,
    session: board.session,
    native: true,
    base_sequence: scene.base_sequence,
    hashes,
    view_controls: scene.view_controls,

    // Hashes are of the records as kept; strokes are shown with their points written out.
    records: visible.map(record_plain),
  })
}

export async function native_edit_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  current: () => boolean,
  author?: BoardMember,
): Promise<Response> {
  const body = await body_read(request, native_edit_bytes_max)

  if (!body.ok) return body.response

  if (!registry.find(session)) return lookup_error({ kind: 'not_found' })

  if (!current()) return json_error(403, 'not_authorized', 'The host assignment changed.')

  const value = body.value as Record<string, unknown> | null

  if (typeof value !== 'object' || value === null || Array.isArray(value)) return edit_invalid([])

  const unknown = Object.keys(value).filter((key) => !edit_fields.includes(key))
  const { request_id, base_sequence } = value

  if (unknown.length > 0) return edit_invalid([`unknown fields: ${unknown.join(', ')}`])

  if (typeof request_id !== 'string' || !native_request_id_pattern.test(request_id)) {
    return edit_invalid(['request_id must be 8 to 64 letters, digits, - or _'])
  }

  if (!sequence_valid(base_sequence)) {
    return edit_invalid(['base_sequence must be the base_sequence the scene was read at'])
  }

  const { dry_run, ...fields } = value

  if (dry_run !== undefined && typeof dry_run !== 'boolean') {
    return edit_invalid(['dry_run is true or false'])
  }

  const parsed = scene_request_parse(edit_packed(fields))

  if (!parsed.ok) return edit_invalid(parsed.errors)

  const dry = dry_run === true
  const defaults = await edit_defaults_load()
  const edit = { request_id, base_sequence, request: parsed.request, author, dry, defaults }

  // Resolve the authorized identity after the await, never write to a deleted or evicted room.
  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  assert(lookup.board.session === session, 'the edit targets the authenticated room')
  const { board } = lookup
  const kept = (hash: string) => board.picture_kept(hash)
  const shown = (hash: string) => board.video_shown(hash) !== null
  const problem = (record: object, partial: boolean) =>
    picture_shape_problem(record, kept, partial, shown) ?? []
  const foreign = [
    ...parsed.request.adds.flatMap((shape) => problem(shape, false)),
    ...parsed.request.updates.flatMap((u) => problem(u.record, true)),
  ]

  if (foreign.length > 0) return edit_invalid(foreign.slice(0, 8))

  return outcome_response(session, await board.native.edit(edit, current))
}

// Words an agent wrote plainly as props.text, kept as the rich text the canvas draws. A shape
// that says richText itself is left as written, and the schema judges both.
function record_worded(record: unknown): unknown {
  const shape = record as { id?: unknown; typeName?: unknown; props?: Record<string, unknown> }

  if (typeof shape !== 'object' || shape === null) return record

  // A shape may leave its typeName out, for its id names it.
  const named = shape.typeName ?? (String(shape.id).startsWith('shape:') ? 'shape' : undefined)

  if (named !== 'shape') return record

  const props = shape.props

  if (typeof props !== 'object' || props === null || typeof props.text !== 'string') return record

  if (props.richText !== undefined) return record

  const { text, ...rest } = props
  assert(typeof text === 'string', 'plain words are a string')
  assert(Buffer.byteLength(text) <= native_edit_bytes_max, 'and came in a bounded edit')
  return { ...shape, props: { ...rest, richText: toRichText(text) } }
}

// What an agent may write plainly, put as the board keeps it: a stroke's points packed, and a
// shape's words as rich text. An update that names no record is left as it came, for the
// parse to refuse.
function edit_packed(value: Record<string, unknown>): Record<string, unknown> {
  assert(typeof value === 'object' && value !== null, 'an edit is an object')
  const { adds, updates } = value
  const kept = (record: unknown) => record_packed(record_worded(record))
  return {
    ...value,
    ...(Array.isArray(adds) && { adds: adds.map(kept) }),
    ...(Array.isArray(updates) && {
      updates: updates.map((update: unknown) => {
        const u = update as { record?: unknown } | null
        const named = u !== null && typeof u === 'object' && u.record !== undefined
        return named ? { ...u, record: kept(u.record) } : update
      }),
    }),
  }
}

export async function native_revert_route(
  request: Request,
  registry: BoardRegistry,
  session: string,
  current: () => boolean,
): Promise<Response> {
  const body = await body_read(request, native_revert_bytes_max)

  if (!body.ok) return body.response

  const value = body.value as Record<string, unknown> | null
  const sequence = value?.sequence
  const seen = value?.seen

  if (
    !value ||
    !sequence_valid(sequence) ||
    Object.keys(value).some((k) => k !== 'sequence' && k !== 'seen')
  ) {
    return json_error(400, 'invalid_request', 'Name the revision to take back.')
  }

  if (seen !== undefined && (!sequence_valid(seen) || seen < sequence)) {
    return json_error(400, 'invalid_request', 'Name the last revision seen on this page.')
  }

  const lookup = registry.board(session)

  if (lookup.kind !== 'board') return lookup_error(lookup)

  if (!registry.members(session).length || !current()) {
    return json_error(403, 'not_linked', 'No agent is linked to this board.')
  }

  assert(lookup.board.session === session, 'a pad reverts on its own board only')
  return outcome_response(session, await lookup.board.native.revert(sequence, seen, current))
}

function edit_invalid(errors: readonly string[]): Response {
  assert(errors.length <= 16, 'reported errors are bounded')
  return json_error(400, 'invalid_request', 'Check the edit against `whiteboard-edit --help`.', {
    errors,
  })
}

// What the board says of an outcome, before it is a response: the same words reach a page over
// HTTP and the simulated pad directly, so neither can drift from the other.
export type NativeReply =
  | { readonly ok: true; readonly body: Record<string, unknown> }
  | {
      readonly ok: false
      readonly status: number
      readonly code: string
      readonly message: string
      readonly extra: Record<string, unknown>
    }

function refusal(status: number, code: string, message: string, extra = {}): NativeReply {
  assert(status >= 400 && status < 600, 'a refusal has an error status')
  assert(/^[a-z_]+$/.test(code), 'a refusal has a code')
  assert(message.endsWith('.'), 'a refusal says why in a sentence')
  return { ok: false, status, code, message, extra }
}

function outcome_response(session: string, outcome: NativeOutcome): Response {
  const reply = native_outcome_reply(session, outcome)
  const decided = ['written', 'replayed', 'unchanged', 'checked'].includes(outcome.kind)
  assert(reply.ok === decided, 'only a decided edit is answered as one')

  if (reply.ok) return json_no_store(reply.body)

  return json_error(reply.status, reply.code, reply.message, reply.extra)
}

// The status and JSON body a reply is sent as.
export function native_reply_json(reply: NativeReply): { status: number; body: unknown } {
  if (reply.ok) {
    assert(typeof reply.body.result === 'string', 'a decided edit names its result')
    return { status: 200, body: reply.body }
  }

  const { status, code, message, extra } = reply
  assert(!('code' in extra) && !('message' in extra), 'details never replace the reason')
  return { status, body: { ...extra, code, message } }
}

export function native_outcome_reply(session: string, outcome: NativeOutcome): NativeReply {
  assert(board_id_pattern.test(session), 'a reply names its board')

  switch (outcome.kind) {
    case 'written':
    case 'replayed': {
      const { kind, sequence, reverts, minted, hashes, base_sequence } = outcome
      assert(sequence >= 1, 'a revision has a sequence')
      assert(base_sequence > sequence, 'the next base is past this revision')
      const body = { session, result: kind, sequence, reverts, minted, hashes, base_sequence }
      return { ok: true, body }
    }
    case 'unchanged':
    case 'checked': {
      const { kind, base_sequence } = outcome
      const decided = { sequence: null, reverts: null, minted: [], hashes: {}, base_sequence }
      return { ok: true, body: { session, result: kind, ...decided } }
    }
    case 'refused': {
      const { conflicts, conflicts_count, missing, missing_count } = outcome
      const extra = { conflicts, conflicts_count, missing, missing_count }
      return refusal(409, 'conflict', refused_message(conflicts), extra)
    }
    case 'rejected':
      return refusal(400, 'invalid_records', 'A record does not fit the tldraw schema.', {
        reason: outcome.reason,
      })
    case 'already_reverted':
      return refusal(409, 'already_reverted', 'That revision was already taken back.', {
        sequence: outcome.sequence,
      })
    case 'stale_history':
      return refusal(409, 'stale_history', 'A newer revision arrived. Check the drawing.')
    case 'expired':
      return refusal(409, 'revision_expired', 'That revision is too old to take back.')
    case 'unknown':
      return refusal(404, 'unknown_revision', 'No revision has that sequence.')
    case 'replay_expired':
      return refusal(
        409,
        'replay_expired',
        'This request may have run already and is too old to check. Read the scene again.',
      )
    default:
      return outcome_refusal(outcome.kind, 'reason' in outcome ? outcome.reason : null)
  }
}

// What a refusal says first, of the reasons its conflicts give: a delete that leaves records
// behind names them in missing, and a shape with no page to go on needs its parentId.
function refused_message(conflicts: readonly RevisionConflict[]): string {
  assert(conflicts.length >= 1, 'a refusal has a conflict')
  const reasons = new Set(conflicts.map((conflict) => conflict.reason))
  assert(reasons.size <= conflicts.length, 'each reason is a conflict')

  if (reasons.has('invalid_view')) {
    return 'A shape view is invalid under the proposed controls. Nothing was written.'
  }

  if (reasons.has('dependent_kept')) {
    return 'A delete leaves records behind: delete those in missing too. Nothing was written.'
  }

  if (reasons.has('pages_full')) {
    return `A board holds ${pages_max} pages, and this one is full. Nothing was written.`
  }

  if (reasons.has('parent_required')) {
    return 'The scene has no single page: give added shapes a parentId. Nothing was written.'
  }

  return 'Records changed since they were read. Nothing was written.'
}

type Unwritten = Exclude<
  NativeOutcome['kind'],
  | 'written'
  | 'replayed'
  | 'unchanged'
  | 'checked'
  | 'refused'
  | 'rejected'
  | 'already_reverted'
  | 'stale_history'
  | 'expired'
  | 'unknown'
  | 'replay_expired'
>

function outcome_refusal(kind: Unwritten, reason: string | null): NativeReply {
  assert((reason !== null) === (kind === 'unavailable'), 'only an unavailable scene says why')

  switch (kind) {
    case 'base_unknown':
      return refusal(400, 'invalid_base', 'base_sequence is newer than the scene.')
    case 'not_authorized':
      return refusal(403, 'not_authorized', 'The host assignment changed.')
    case 'request_id_reused':
      return refusal(409, 'request_id_reused', 'That request id was used for another edit.')
    case 'too_large':
      return refusal(413, 'revision_too_large', 'Split the edit into smaller ones.')
    case 'diverged':
      return refusal(409, 'diverged', 'The scene changed while writing. Nothing was written.')
    case 'unavailable':
      return refusal(503, 'native_unavailable', 'The scene cannot be written right now.', {
        reason,
      })
  }
}
