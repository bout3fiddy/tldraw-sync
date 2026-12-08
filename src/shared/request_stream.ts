import { board_id_pattern } from './board_session'
import { member_label_valid } from './board_member'
import { selection_bytes_max, selection_delivery_valid } from './chat_selection'
import { assert } from './assert'
import { document_hash_pattern } from './constants'
import {
  delivery_text,
  event_carried_here,
  event_request_complete,
  event_state_terminal,
  request_id_pattern,
  request_size_bytes_max,
  request_text_valid,
  type Binding,
  type BoardEvent,
  whiteboard_path,
  whiteboard_protocol,
} from './whiteboard'

export const stream_path = `${whiteboard_path}listen`

// One bounded Unicode note, JSON escapes, scope and identifiers. Optional selected records only.
export const stream_frame_bytes_max = 32 * 1024
assert(
  request_size_bytes_max + selection_bytes_max + 1024 < stream_frame_bytes_max,
  'request, selected records and delivery envelope fit one frame',
)
export const stream_detached = 4403
export const stream_busy = 4409

export function request_frame(session: string, owner: string, event: BoardEvent): string {
  const { id, kind, created_at_ms, state, request_id, include_sketch } = event
  assert(kind === 'sketch_notify', 'retired kinds never wake a listener')
  assert(!event.unpolled, 'persist exposure before writing to the socket')
  assert(!event_state_terminal(state), 'answers never enter the request stream')
  assert(event_request_complete(event), 'words alone must carry the request text')
  assert(!event.selection || event.selection.session === session, 'stream only this board’s shapes')
  assert(!event.crop || event.crop.session === session, 'stream only this board’s crop reference')
  assert(!event.voice || event.voice.session === session, 'stream only this board’s recording')
  assert(!event.video || event.video.session === session, 'stream only this board’s video')
  const sketch_hash = include_sketch === false ? undefined : event.sketch_hash
  const frame = JSON.stringify({
    protocol: whiteboard_protocol,
    session,
    owner,
    id,
    kind,
    created_at_ms,
    state,
    request_id,
    text: delivery_text(event),
    page: event.page,
    page_name: event.page_name,
    include_sketch,
    sketch_hash,
    crop: event.crop,
    crops: event.crops,
    voice: event.voice,
    video: event.video,
    selection: event.selection,
    selected_shapes: event.selected_shapes,

    // Asked by another agent, by its name: the answer goes back to it. One of another board of
    // the project names that board, so it can be asked back there.
    asked_by: event.asked?.by.label,
    asked_from: event.asked?.board,
  })
  assert(Buffer.byteLength(frame) <= stream_frame_bytes_max, 'one journal request fits a frame')
  return frame
}

// What this listener knows of each thing a request carries. A board newer than the listener
// may say more of them: the listener keeps what it knows and drops the rest, so it reads the
// request still, where it had refused the whole frame and stopped listening.
const carried_keys = {
  crop: ['session', 'width', 'height', 'bytes', 'sha256'],
  video: ['session', 'type', 'bytes', 'sha256', 'seconds'],
  voice: ['session', 'type', 'seconds', 'bytes', 'sha256', 'peaks', 'early'],
} as const

function known(carried: unknown, keys: readonly string[]): unknown {
  if (!carried || typeof carried !== 'object' || Array.isArray(carried)) return carried

  const said = carried as Record<string, unknown>
  const kept = Object.fromEntries(keys.filter((key) => key in said).map((key) => [key, said[key]]))
  assert(Object.keys(kept).length <= keys.length, 'only what is known is kept')
  return kept
}

function carried_known<T extends Record<string, unknown>>(value: T): T {
  const { crop, crops, video, voice } = value
  const pictures = Array.isArray(crops)
    ? crops.map((picture) => known(picture, carried_keys.crop))
    : crops
  return {
    ...value,
    crop: known(crop, carried_keys.crop),
    crops: pictures,
    video: known(video, carried_keys.video),
    voice: known(voice, carried_keys.voice),
  } as T
}

// Whitelist the output fields, even from a local peer. In particular, never forward an answer,
// credential or scene metadata from a frame received on a words-only request.
export function request_line(frame: unknown, binding: Binding): string | null {
  const parsed = frame_object(frame)

  if (parsed === null) return null

  const value = carried_known(parsed)
  const { protocol, session, owner, id, kind, created_at_ms, state, request_id, text } = value
  const { include_sketch, sketch_hash, selection, selected_shapes, asked_by, asked_from } = value
  const { page, page_name } = value

  if (!selection_delivery_valid(selection, selected_shapes, include_sketch, binding.session)) {
    return null
  }

  if (
    protocol !== whiteboard_protocol ||
    session !== binding.session ||
    owner !== binding.owner ||
    kind !== 'sketch_notify' ||
    typeof id !== 'string' ||
    !/^[0-9a-f-]{36}$/.test(id) ||
    !Number.isSafeInteger(created_at_ms) ||
    created_at_ms < 0 ||
    !['queued', 'received', 'working'].includes(state) ||
    (request_id !== undefined &&
      (typeof request_id !== 'string' || !request_id_pattern.test(request_id))) ||
    (text !== undefined && !request_text_valid(text)) ||
    (include_sketch !== undefined && typeof include_sketch !== 'boolean') ||
    !event_request_complete(value) ||
    !event_carried_here(value, session) ||
    !asker_valid(asked_by, asked_from)
  )
    return null

  if (
    include_sketch === false
      ? sketch_hash !== undefined
      : typeof sketch_hash !== 'string' || !document_hash_pattern.test(sketch_hash)
  )
    return null

  return `${JSON.stringify({
    protocol,
    session,
    owner,
    id,
    kind,
    created_at_ms,
    state,
    request_id,
    text,
    page,
    page_name,
    include_sketch,
    sketch_hash,
    crop: value.crop,
    crops: value.crops,
    pictures_count: value.crops ? 1 + value.crops.length : undefined,
    voice: value.voice,
    video: value.video,
    selection,
    selected_shapes,
    asked_by,
    asked_from,
  })}\n`
}

// A frame as an object, or null for one too long, or not JSON, or not an object.
function frame_object(frame: unknown): Record<string, any> | null {
  if (typeof frame !== 'string' || Buffer.byteLength(frame) > stream_frame_bytes_max) return null

  try {
    const value = JSON.parse(frame)
    return value && typeof value === 'object' ? value : null
  } catch {
    return null
  }
}

// Who asked, as a request says it: none, or another agent by its name, with its board when that
// is another board of the project, named by its id.
export function asker_valid(by: unknown, from: unknown): boolean {
  if (by === undefined) return from === undefined

  return member_label_valid(by) && (from === undefined || asked_board_valid(from))
}

const asked_board_valid = (value: unknown) =>
  typeof value === 'string' && board_id_pattern.test(value)
