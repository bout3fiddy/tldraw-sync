// Shared rules for board-scoped multiplayer: names, guest provenance on canvas shapes, frozen
// draft bundles, and the deny-by-default route allowlist a guest may ever reach.

import { assert } from './assert'
import { script_key } from './board_script'
import { board_id_pattern, board_name_clean, board_page_parse } from './board_session'
import { path_sync } from './constants'
import { path_picture } from './board_picture'
import { whiteboard_path } from './whiteboard'

export const path_multiplayer = '/api/multiplayer'
export const guest_cookie_secure = '__Host-tldraw-sync-guest'
export const guest_cookie_plain = 'tldraw-sync-guest'
export const guest_header = 'x-board-guest'
export const guest_meta_key = 'guest'

export const person_name_length_max = 24
export const invite_ttl_ms = 10 * 60_000
export const guest_ttl_ms = 4 * 60 * 60_000
export const guest_shapes_max = 500
export const guest_chat_messages_max = 200
export const guest_drafts_max = 24
export const guest_draft_shapes_max = 64
export const guest_message_length_max = 4000

const reserved_names = new Set([
  'owner',
  'host',
  'you',
  'agent',
  'system',
  'admin',
  'everyone',
  'all',
])

const unplain_pattern =
  /[\0-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}\p{Cs}]/u

export type GuestStamp = { readonly id: string; readonly name: string }

export type GuestListed = {
  readonly id: string
  readonly name: string
  readonly admitted_ms: number
  readonly expires_ms: number
}

export type KnockListed = {
  readonly id: string
  readonly name: string
  readonly knocked_ms: number
}

export type PeopleMessage = {
  readonly id: string
  readonly author_kind: 'owner' | 'guest'
  readonly author_id: string | null
  readonly author_name: string
  readonly text: string
  readonly created_at_ms: number
}

export type GuestDraftView = {
  readonly id: string
  readonly guest_id: string
  readonly guest_name: string
  readonly agent: string | null
  readonly text: string
  readonly shape_ids: readonly string[]
  readonly shape_count: number
  readonly extracted_texts: readonly string[]
  readonly bundle_hash: string
  readonly created_at_ms: number
  readonly state: 'pending' | 'accepted' | 'dismissed'
}

// A display name for the owner (in Settings) or a guest (at the Knock screen): one plain line,
// bounded length, never holding control or bidi override marks.
export function person_name_clean(value: unknown): string | null {
  assert(person_name_length_max > 0, 'a person name has a positive cap')
  if (typeof value !== 'string' || unplain_pattern.test(value)) return null
  const cleaned = board_name_clean(value, person_name_length_max)
  assert(cleaned === null || cleaned.length <= person_name_length_max, 'cleaned name is bounded')
  return cleaned
}

// A guest name may not impersonate the owner, a system role, or any agent currently on the board.
export function guest_name_clean(
  value: unknown,
  agent_names: readonly string[] = [],
  owner_name: string | null = null,
): string | null {
  assert(Array.isArray(agent_names), 'agent names come as a list')
  const cleaned = person_name_clean(value)
  if (cleaned === null) return null

  const lower = cleaned.toLowerCase()
  if (reserved_names.has(lower)) return null
  if (owner_name !== null && lower === owner_name.trim().toLowerCase()) return null
  if (agent_names.some((name) => name.trim().toLowerCase() === lower)) return null

  assert(cleaned.length >= 1 && cleaned.length <= person_name_length_max, 'guest name is valid')
  return cleaned
}

// Whether a shape record carries a server-stamped guest provenance marker.
export function shape_guest_stamp(record: unknown): GuestStamp | null {
  assert(guest_meta_key.length > 0, 'the guest provenance key is named')
  if (record === null || typeof record !== 'object') return null
  const meta = (record as { meta?: unknown }).meta
  if (meta === null || typeof meta !== 'object') return null
  const stamp = (meta as Record<string, unknown>)[guest_meta_key]
  if (stamp === null || typeof stamp !== 'object') return null
  const { id, name } = stamp as { id?: unknown; name?: unknown }
  if (typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id)) return null
  if (typeof name !== 'string' || name.length === 0 || name.length > person_name_length_max) {
    return null
  }
  assert(id.length === 16, 'a guest id is 64 bits of hex')
  return { id, name }
}

export function shape_is_guest(record: unknown): boolean {
  assert(guest_meta_key === 'guest', 'guest provenance uses one key')
  const stamp = shape_guest_stamp(record)
  assert(stamp === null || stamp.id.length === 16, 'a stamped guest has an id')
  return stamp !== null
}

// Server-side stamping on a guest shape write: removes any executable script key and forces the
// authenticated guest's own provenance stamp so a guest cannot forge owner authorship.
export function shape_as_guest<T extends { readonly meta?: Record<string, unknown> }>(
  record: T,
  guest: GuestStamp,
): T {
  assert(/^[0-9a-f]{16}$/.test(guest.id), 'guest stamp carries a valid id')
  assert(guest.name.length > 0 && guest.name.length <= person_name_length_max, 'guest has a name')
  const prior = record.meta && typeof record.meta === 'object' ? { ...record.meta } : {}
  delete prior[script_key]
  prior[guest_meta_key] = { id: guest.id, name: guest.name }
  return { ...record, meta: prior }
}

// Every human-readable string inside a shape record (props.text, props.richText, frame name):
// surfaced verbatim in the owner's Draft & Approve preview so hidden text cannot ride along.
export function shape_texts_extract(record: unknown): string[] {
  assert(guest_draft_shapes_max > 0, 'attached shapes are bounded')
  if (record === null || typeof record !== 'object') return []
  const props = (record as { props?: Record<string, unknown> }).props
  if (props === null || typeof props !== 'object') return []

  const found: string[] = []
  if (typeof props.text === 'string' && props.text.trim() !== '') found.push(props.text.trim())
  if (typeof props.name === 'string' && props.name.trim() !== '') found.push(props.name.trim())

  const rich = rich_text_collect(props.richText)
  if (rich !== '') found.push(rich)

  assert(found.every((line) => line.length > 0), 'extracted text lines are non-empty')
  return found
}

function rich_text_collect(value: unknown): string {
  assert(guest_message_length_max > 0, 'message size is bounded')
  const parts: string[] = []
  const stack: unknown[] = [value]

  for (let steps = 0; stack.length > 0 && steps < 2048; steps += 1) {
    const node = stack.shift() as { type?: unknown; text?: unknown; content?: unknown } | null
    if (node === null || typeof node !== 'object') continue
    if (node.type === 'text' && typeof node.text === 'string') parts.push(node.text)
    if (node.type === 'paragraph' && parts.length > 0) parts.push(' ')
    if (Array.isArray(node.content)) stack.unshift(...node.content)
  }

  const joined = parts.join('').replace(/\s+/gu, ' ').trim()
  assert(typeof joined === 'string', 'rich text flattens to plain text')
  return joined
}

const guest_take_actions = new Set(['take/piece', 'take/stop', 'take/view', 'take/now'])
const guest_mp_actions = new Set(['/me', '/chat', '/draft', '/draft/cancel'])

// Deny-by-default allowlist for an authenticated guest token bound to ONE board.
// Every route not explicitly named here returns 403 before reaching any handler.
export function guest_route_allowed(method: string, url: URL, board_id: string): boolean {
  assert(board_id_pattern.test(board_id), 'a guest is bound to one valid board id')
  assert(url.pathname.startsWith('/'), 'a request path is absolute')

  const { pathname, searchParams } = url
  const session = searchParams.get('session')

  if (pathname === '/api/features' && method === 'GET') return true
  if (pathname === '/api/direct' || pathname === '/api/direct/more') return method === 'POST'

  if (pathname === `${path_multiplayer}/me` && method === 'GET') return true

  if (pathname.startsWith(`${path_multiplayer}/`)) {
    const sub = pathname.slice(path_multiplayer.length)
    return guest_mp_actions.has(sub) && session === board_id
  }

  if (pathname === path_sync && method === 'GET') {
    return session === board_id && searchParams.get('role') === 'draw'
  }

  if (pathname === path_picture && method === 'GET') return session === board_id

  if (pathname.startsWith(whiteboard_path)) {
    const action = pathname.slice(whiteboard_path.length)
    return guest_take_actions.has(action) && session === board_id
  }

  if (pathname.startsWith('/api/') || pathname.startsWith('/.')) return false

  if (method !== 'GET' && method !== 'HEAD') return false

  const parsed = board_page_parse(pathname)
  if (parsed !== null) return parsed.role === 'draw' && parsed.id === board_id

  return pathname !== '/index.html'
}
