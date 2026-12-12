// The comments a person has pinned to shapes and not yet sent, as this device holds them for
// one board. Pure: what adding, changing, removing and sending leave is decided here, and so
// is where each marker sits, so every rule can be checked without a canvas.

import { assert } from '../shared/assert'
import { selection_count_max } from '../shared/chat_selection'
import {
  comment_text_clean,
  comment_valid,
  comments_ids,
  comments_max,
  comments_text,
  type ShapeComment,
} from '../shared/shape_comments'
import { request_text_valid } from '../shared/whiteboard'

// A comment as this device keeps it: `key` names it for as long as it exists, whatever becomes
// of its shapes, so two comments that come to be about the same shapes stay two.
export type Pinned = ShapeComment & { readonly key: string }

export type Drafts = {
  readonly comments: readonly Pinned[]

  // The request some comments were handed to, until it is known to have been taken or not.
  readonly sending: { readonly request: string; readonly keys: readonly string[] } | null
}

export const drafts_empty: Drafts = { comments: [], sending: null }

// More comments than one message holds may wait here, while some are about shapes out of sight.
export const pinned_max = 4 * comments_max
const key_pattern = /^[\w-]{1,40}$/

// Written for the person commenting: each says what to do next.
export const refusal_shapes = `Select at most ${selection_count_max} shapes.`
export const refusal_full = 'One message is full. Send these comments first.'

export type Written =
  { readonly ok: true; readonly drafts: Drafts } | { readonly ok: false; readonly message: string }

const same_shapes = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index])

// The first comment on exactly these shapes, if there is one.
export function comment_index(comments: readonly ShapeComment[], ids: readonly string[]): number {
  const sorted = [...new Set(ids)].sort()
  return comments.findIndex((comment) => same_shapes([...comment.ids].sort(), sorted))
}

// Writes the comment named `key`: a new one on `ids`, a changed one, or with no words left,
// none. A comment already made keeps the shapes it was made on.
export function comment_write(
  drafts: Drafts,
  key: string,
  ids: readonly string[],
  raw: string,
  ordered = false,
): Written {
  assert(drafts.sending === null, 'comments being sent are not changed')
  assert(key_pattern.test(key), 'a comment has a plain key')
  const text = comment_text_clean(raw)
  const index = drafts.comments.findIndex((comment) => comment.key === key)

  if (text === '') {
    const comments = drafts.comments.filter((_, at) => at !== index)
    return { ok: true, drafts: { ...drafts, comments } }
  }

  const old = drafts.comments[index]
  const keep_order = old === undefined ? ordered : old.ordered === true
  const unique = old === undefined ? [...new Set(ids)] : old.ids
  const kept = keep_order && unique.length >= 2 ? unique : [...unique].sort()

  if (kept.length === 0 || kept.length > selection_count_max) {
    return { ok: false, message: refusal_shapes }
  }

  const comment: Pinned =
    keep_order && kept.length >= 2
      ? { key, ids: kept, text, ordered: true }
      : { key, ids: kept, text }
  assert(comment_valid(comment), 'a written comment is valid')
  const comments =
    old === undefined
      ? [...drafts.comments, comment]
      : drafts.comments.map((item, at) => (at === index ? comment : item))

  if (comments.length > pinned_max) return { ok: false, message: refusal_full }

  return { ok: true, drafts: { ...drafts, comments } }
}

// One message: sixteen comments, sixteen shapes among them, and words within a note's length.
export function comments_fit(comments: readonly ShapeComment[]): boolean {
  if (comments.length > comments_max) return false

  if (comments.length === 0) return true

  if (comments_ids(comments).length > selection_count_max) return false

  return request_text_valid(comments_text(comments))
}

// The comments whose shapes are on the board and in sight, each about those that are. A
// comment none of whose shapes are is left out, and kept: it returns when a shape does.
export function comments_live(drafts: Drafts, present: (id: string) => boolean): readonly Pinned[] {
  const live: Pinned[] = []

  for (const comment of drafts.comments) {
    const ids = comment.ids.filter(present)

    if (ids.length === 0) continue

    if (ids.length === comment.ids.length) {
      live.push(comment)
      continue
    }

    const base = { key: comment.key, ids, text: comment.text }
    live.push(comment.ordered === true && ids.length >= 2 ? { ...base, ordered: true } : base)
  }

  assert(live.length <= drafts.comments.length, 'no comment appears from nothing')
  return live
}

// After a reload, or once a send has settled: comments whose request the board or this device
// holds were sent, and are let go. A request neither holds was never taken, and they stay.
export function drafts_reconciled(
  drafts: Drafts,
  pending: string | null,
  held: readonly string[] | null,
): Drafts {
  const { sending } = drafts

  if (sending === null) return drafts

  if (pending === sending.request || held?.includes(sending.request)) return drafts_sent(drafts)

  // Until the board's chat has been read, nobody knows.
  return held === null ? drafts : { ...drafts, sending: null }
}

// What is left once the comments being sent have gone.
export function drafts_sent(drafts: Drafts): Drafts {
  const keys = drafts.sending?.keys ?? []
  const comments = drafts.comments.filter((comment) => !keys.includes(comment.key))
  return { comments, sending: null }
}

const stored_length_max = 256 * 1024

export function drafts_parse(raw: string | null): Drafts {
  if (raw === null || raw.length > stored_length_max) return drafts_empty

  let value: Partial<Drafts> | null

  try {
    value = JSON.parse(raw)
  } catch {
    return drafts_empty
  }

  const comments = value?.comments
  const sending = value?.sending ?? null
  const keyed = (key: unknown) => typeof key === 'string' && key_pattern.test(key)

  if (!Array.isArray(comments) || comments.length > pinned_max) return drafts_empty

  if (!comments.every((comment) => comment_valid(comment) && keyed((comment as Pinned).key))) {
    return drafts_empty
  }

  const pinned = comments as Pinned[]

  if (new Set(pinned.map((comment) => comment.key)).size !== pinned.length) return drafts_empty

  if (sending === null) return { comments: pinned, sending: null }

  const sound =
    typeof sending === 'object' &&
    typeof sending.request === 'string' &&
    sending.request.length <= 64 &&
    Array.isArray(sending.keys) &&
    sending.keys.length <= comments_max &&
    sending.keys.every(keyed)
  return sound ? { comments: pinned, sending } : drafts_empty
}

export type Point = { readonly x: number; readonly y: number }
export type Size = { readonly w: number; readonly h: number }

// Where markers sit, given the corner each belongs at, in the order given. A marker is kept
// whole inside the pane, and one that would lie on an earlier marker steps down past it, so
// every marker can be read and pressed. Null for a corner too far outside the pane to show.
export function markers_place(
  corners: readonly (Point | null)[],
  marker_px: number,
  pane: Size,
  gap_px = 4,
): (Point | null)[] {
  assert(marker_px > 0 && gap_px >= 0, 'a marker has a size')
  const placed: (Point | null)[] = []
  const reach = marker_px * 2

  for (const corner of corners) {
    const inside =
      corner !== null &&
      corner.x > -reach &&
      corner.y > -reach &&
      corner.x < pane.w + reach &&
      corner.y < pane.h + reach

    if (!inside || pane.w < marker_px || pane.h < marker_px) {
      placed.push(null)
      continue
    }

    const x = Math.round(Math.min(Math.max(corner.x, 0), pane.w - marker_px))
    let y = Math.round(Math.min(Math.max(corner.y, 0), pane.h - marker_px))
    const over = (other: Point | null) =>
      other !== null && Math.abs(other.x - x) < marker_px && Math.abs(other.y - y) < marker_px

    // Each step clears one earlier marker, so the walk ends within their number.
    for (let step = 0; step < placed.length && placed.some(over); step++) {
      y = Math.max(...placed.filter(over).map((other) => other!.y)) + marker_px + gap_px
    }

    placed.push({ x, y })
  }

  assert(placed.length === corners.length, 'each corner has an answer')
  return placed
}
