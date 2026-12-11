// Per-board multiplayer state: a people-only chat lane (strictly separate from BoardEvents and
// brief.md) and frozen Guest Drafts awaiting the owner's Accept or Dismiss.

import { createHash, randomUUID } from 'node:crypto'
import { assert } from '../shared/assert'
import { script_key } from '../shared/board_script'
import {
  guest_chat_messages_max,
  guest_draft_shapes_max,
  guest_drafts_max,
  guest_message_length_max,
  shape_guest_stamp,
  shape_texts_extract,
  type GuestDraftView,
  type PeopleMessage,
} from '../shared/multiplayer'
import type { DocumentRecord } from '../shared/document_hash'

const unplain_pattern =
  /[\0-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}\p{Cs}]/u

export type FrozenDraft = GuestDraftView & {
  readonly shapes: readonly DocumentRecord[]
}

export type DraftCreateInput = {
  readonly guest_id: string
  readonly guest_name: string
  readonly agent: string | null
  readonly text: string
  readonly shapes: readonly DocumentRecord[]
  readonly now_ms: number
}

export type DraftAccepted = {
  readonly draft: FrozenDraft
  readonly text: string
}

export type DraftDecision =
  | { readonly ok: true; readonly state: 'dismissed'; readonly draft: FrozenDraft }
  | { readonly ok: true; readonly state: 'accepted'; readonly accepted: DraftAccepted }
  | { readonly ok: false; readonly code: 'missing' | 'settled' | 'stale_hash' | 'invalid_text' }

export function plain_words_valid(value: unknown): value is string {
  assert(guest_message_length_max > 0, 'words length is bounded')
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (trimmed.length === 0 || Array.from(trimmed).length > guest_message_length_max) return false
  const plain = !unplain_pattern.test(value)
  assert(!plain || trimmed.length > 0, 'valid words are non-empty')
  return plain
}

// Deterministic SHA-256 digest of a frozen guest draft so the owner's Accept tap proves they
// approved the exact transcript and shape snapshot (no bait-and-switch).
export function draft_bundle_hash(
  text: string,
  agent: string | null,
  shapes: readonly DocumentRecord[],
): string {
  assert(text.length > 0, 'a frozen draft has words')
  assert(shapes.length <= guest_draft_shapes_max, 'attached shapes are bounded')
  const canonical = JSON.stringify({ text, agent, shapes })
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16)
}

function shape_sanitized(record: DocumentRecord): DocumentRecord {
  assert(record.typeName === 'shape', 'only shapes attach to a guest draft')
  const raw = record as DocumentRecord & { meta?: Record<string, unknown> }
  if (!raw.meta || typeof raw.meta !== 'object' || !(script_key in raw.meta)) {
    assert(typeof record.id === 'string', 'a shape has an id')
    return structuredClone(record)
  }
  const copy = structuredClone(raw)
  delete copy.meta![script_key]
  return copy
}

export class BoardMultiplayer {
  private readonly messages: PeopleMessage[] = []
  private readonly drafts: FrozenDraft[] = []
  private changes_count = 0

  get changes(): number {
    return this.changes_count
  }

  post_message(
    author_kind: 'owner' | 'guest',
    author_id: string | null,
    author_name: string,
    text: string,
    now_ms: number,
  ): PeopleMessage | null {
    assert(Number.isFinite(now_ms) && now_ms >= 0, 'message carries a timestamp')
    if (!plain_words_valid(text)) return null

    const message: PeopleMessage = {
      id: randomUUID(),
      author_kind,
      author_id,
      author_name,
      text: text.trim(),
      created_at_ms: Math.floor(now_ms),
    }
    this.messages.push(message)
    if (this.messages.length > guest_chat_messages_max) this.messages.shift()
    this.changes_count += 1
    assert(this.messages.length <= guest_chat_messages_max, 'people chat stays bounded')
    return message
  }

  // Guests pass since_ms = guest.admitted_ms so earlier messages stay completely hidden.
  list_messages(since_ms = 0): PeopleMessage[] {
    assert(Number.isFinite(since_ms) && since_ms >= 0, 'since_ms is non-negative')
    const shown = this.messages.filter((m) => m.created_at_ms >= since_ms)
    assert(shown.length <= guest_chat_messages_max, 'listed messages stay bounded')
    return shown
  }

  // Freeze a guest's prompt + their attached shapes under a SHA-256 hash. Every string inside
  // any attached shape is extracted verbatim so hidden text cannot sneak past review.
  draft_create(input: DraftCreateInput): FrozenDraft | 'invalid' | 'forbidden_shape' | 'full' {
    assert(Number.isFinite(input.now_ms) && input.now_ms >= 0, 'draft has a timestamp')
    if (!plain_words_valid(input.text)) return 'invalid'
    if (input.shapes.length > guest_draft_shapes_max) return 'invalid'

    const pending_count = this.drafts.filter((d) => d.state === 'pending').length
    if (pending_count >= guest_drafts_max) return 'full'

    const frozen_shapes: DocumentRecord[] = []
    const extracted: string[] = []
    for (const shape of input.shapes) {
      const stamp = shape_guest_stamp(shape)
      if (stamp === null || stamp.id !== input.guest_id) return 'forbidden_shape'
      const clean = shape_sanitized(shape)
      frozen_shapes.push(clean)
      extracted.push(...shape_texts_extract(clean))
    }

    const text = input.text.trim()
    const bundle_hash = draft_bundle_hash(text, input.agent, frozen_shapes)
    const draft: FrozenDraft = {
      id: randomUUID(),
      guest_id: input.guest_id,
      guest_name: input.guest_name,
      agent: input.agent,
      text,
      shape_ids: frozen_shapes.map((s) => s.id),
      shape_count: frozen_shapes.length,
      extracted_texts: extracted,
      bundle_hash,
      created_at_ms: Math.floor(input.now_ms),
      state: 'pending',
      shapes: frozen_shapes,
    }
    this.drafts.push(draft)
    if (this.drafts.length > guest_drafts_max * 2) this.drafts.shift()
    this.changes_count += 1
    assert(draft.shapes.length === draft.shape_count, 'frozen shape count matches')
    return draft
  }

  draft_cancel(draft_id: string, guest_id: string): boolean {
    assert(draft_id.length > 0 && guest_id.length > 0, 'cancel names draft and guest')
    const at = this.drafts.findIndex(
      (d) => d.id === draft_id && d.guest_id === guest_id && d.state === 'pending',
    )
    if (at < 0) return false
    const updated: FrozenDraft = { ...this.drafts[at]!, state: 'dismissed' }
    this.drafts[at] = updated
    this.changes_count += 1
    assert(this.drafts[at]!.state === 'dismissed', 'cancelled draft is dismissed')
    return true
  }

  draft_decide(
    draft_id: string,
    bundle_hash: string,
    action: 'accept' | 'dismiss',
    edited_text?: unknown,
  ): DraftDecision {
    assert(action === 'accept' || action === 'dismiss', 'decision is accept or dismiss')
    const at = this.drafts.findIndex((d) => d.id === draft_id)
    if (at < 0) return { ok: false, code: 'missing' }

    const found = this.drafts[at]!
    if (found.state !== 'pending') return { ok: false, code: 'settled' }
    if (found.bundle_hash !== bundle_hash) return { ok: false, code: 'stale_hash' }

    if (action === 'dismiss') {
      const next: FrozenDraft = { ...found, state: 'dismissed' }
      this.drafts[at] = next
      this.changes_count += 1
      assert(next.state === 'dismissed', 'dismissed draft stays dismissed')
      return { ok: true, state: 'dismissed', draft: next }
    }

    const final_text = edited_text === undefined ? found.text : edited_text
    if (!plain_words_valid(final_text)) return { ok: false, code: 'invalid_text' }

    const next: FrozenDraft = { ...found, state: 'accepted' }
    this.drafts[at] = next
    this.changes_count += 1
    assert(next.state === 'accepted', 'accepted draft transitions once')
    return { ok: true, state: 'accepted', accepted: { draft: next, text: final_text.trim() } }
  }

  // Revert an accepted draft back to pending if enqueueing onto the board fails.
  draft_revert_pending(draft_id: string): void {
    assert(draft_id.length > 0, 'revert names a draft')
    const at = this.drafts.findIndex((d) => d.id === draft_id && d.state === 'accepted')
    if (at < 0) return
    this.drafts[at] = { ...this.drafts[at]!, state: 'pending' }
    this.changes_count += 1
    assert(this.drafts[at]!.state === 'pending', 'reverted draft is pending again')
  }

  list_drafts(guest_id: string | null = null): GuestDraftView[] {
    assert(guest_id === null || guest_id.length > 0, 'optional guest filter is non-empty')
    const matching =
      guest_id === null ? this.drafts : this.drafts.filter((d) => d.guest_id === guest_id)
    const views = matching.map(({ shapes: _, ...view }) => view)
    assert(views.length <= guest_drafts_max * 2, 'listed drafts stay bounded')
    return views
  }
}
