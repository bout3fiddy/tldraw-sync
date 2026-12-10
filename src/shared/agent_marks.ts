// What an agent says about particular shapes, carried in the words it already sends, so no
// request, journal or host changes meaning.
//
// An answer may end with comments pinned to shapes, in the format a person's comments are
// sent in (`shape_comments.ts`), alone or after other words and one empty line. The board
// pins them to those shapes on the canvas.
//
//   Two things to fix.
//
//   Comments on shapes:
//   1. [shape:a shape:b] These overlap
//
// A status line while working may end with the shapes the agent is working on, in brackets.
// The board marks them on the canvas until the request ends.
//
//   Redrawing the header [shape:a shape:b]
//
// An answer may begin with what was asked, in a few words, on a line of its own. The board
// keeps it as the request's title, which Home tracks the request by, and shows the rest.
//
//   Title: Home with less clutter
//
//   Four ideas are on the page.

import { assert } from './assert'
import { selection_count_max } from './chat_selection'
import { comments_header, comments_parse, type ShapeComment } from './shape_comments'
import { message_length_max } from './whiteboard'

export type Pinned = { readonly lead: string; readonly comments: readonly ShapeComment[] }
export type Focus = { readonly text: string; readonly ids: readonly string[] }

const block_start = `\n\n${comments_header}\n`
const focus_pattern = /^(.*?)\s*\[(shape:[\w.-]{1,128}(?: shape:[\w.-]{1,128})*)\]$/su

// The comments an answer pins and the words before them, or null for an answer with none.
export function answer_pinned(text: string): Pinned | null {
  assert(typeof text === 'string', 'an answer is text')
  const at = text.lastIndexOf(block_start)
  const lead = at < 0 ? '' : text.slice(0, at)
  const comments = comments_parse(at < 0 ? text : text.slice(at + 2))

  if (comments === null || (at >= 0 && lead.trim() === '')) return null

  assert(comments.length > 0, 'a pinned answer holds a comment')
  return { lead, comments }
}

// A status line's words, and the shapes it says the agent is working on.
export function status_focus(status: string): Focus {
  assert(typeof status === 'string', 'a status line is text')
  const match = focus_pattern.exec(status)
  const ids = match === null ? [] : match[2]!.split(' ')

  if (match === null || ids.length > selection_count_max || new Set(ids).size !== ids.length) {
    return { text: status, ids: [] }
  }

  assert(ids.length > 0, 'a focus names a shape')
  return { text: match[1]!, ids }
}

// The status line that says these words about these shapes, or null when it would not fit.
export function status_focused(text: string, ids: readonly string[]): string | null {
  assert(typeof text === 'string', 'a status line is text')
  assert(ids.length > 0, 'a focus names a shape')
  const status = `${text.trim()} [${ids.join(' ')}]`.trim()
  const read = status_focus(status)
  const same = read.ids.length === ids.length && read.ids.every((id, n) => id === ids[n])
  return same && read.text === text.trim() && status.length <= message_length_max ? status : null
}

// A title is one short line: a few words, never a paragraph.
export const title_length_max = 60
const title_pattern = /^Title:[ \t]*(\S[^\n]*?)[ \t]*(?:\n+|$)/u

export type Titled = { readonly title: string | null; readonly body: string }

// The title an answer begins with, and the words after it. An answer that begins with none,
// with one too long to be a title, or with nothing after it, is all body.
export function answer_titled(text: string): Titled {
  assert(typeof text === 'string', 'an answer is text')
  const match = title_pattern.exec(text.trimStart())
  const title = match?.[1] ?? null
  const body = match === null ? text : text.trimStart().slice(match[0].length)

  if (title === null || Array.from(title).length > title_length_max || body.trim() === '') {
    return { title: null, body: text }
  }

  assert(title_valid(title), 'a title read is a title kept')
  return { title, body }
}

export const title_valid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value === value.trim() &&
  value.length > 0 &&
  Array.from(value).length <= title_length_max &&
  !/[\x00-\x1f\x7f]/u.test(value)

const title_mark = 'Title:'

// An answer as it is being written, as it will read once whole: without its title line, which
// may not have ended yet. A first line that is no title is kept.
export function draft_untitled(draft: string): string {
  const head = draft.trimStart()

  if (!head.startsWith(title_mark)) return draft

  const end = head.indexOf('\n')
  const title = head.slice(title_mark.length, end === -1 ? undefined : end).trim()
  const titling = end === -1 && Array.from(title).length <= title_length_max

  if (titling) return ''

  const untitled = title_valid(title) ? head.slice(end + 1).trimStart() : draft
  assert(untitled.length <= draft.length, 'a title only takes words away')
  return untitled
}
