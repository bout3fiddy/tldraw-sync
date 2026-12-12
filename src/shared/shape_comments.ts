// Comments a person pins to shapes of the drawing, sent together as one message. The message
// is ordinary chat text with the commented shapes as its selection, so every agent that reads
// a note with a selection reads comments too: each line names the shapes it is about by the
// ids the selection delivers. The format is exact, so the chat can show the same message as a
// numbered list, and words that only resemble it stay words.
//
//   Comments on shapes:
//   1. [shape:a shape:b] Make this bolder
//   2. [shape:c] Remove this
//
// A comment is also a place: the chat shows it as something to press, and the press brings
// the view to its shapes. A comment about one block of text may name a line of the file the
// block shows, after the shape, and the view then comes to that line:
//
//   3. [shape:d @144] Where a request finds its agent

import { assert } from './assert'
import { selection_count_max } from './chat_selection'
import { request_text_valid } from './whiteboard'

export type ShapeComment = {
  readonly ids: readonly string[]
  readonly text: string
  // The line of its file, counted as the block's label counts, that the comment is about.
  readonly line?: number
  // True when ids keep the order a stroke touched them, written [shape:a -> shape:b].
  readonly ordered?: true
}

// One message selects at most sixteen shapes, so it holds at most as many comments.
export const comments_max = selection_count_max
export const comment_length_max = 400
export const comments_header = 'Comments on shapes:'

const id_pattern = /^shape:[\w.-]{1,128}$/
const line_pattern = /^(\d{1,2})\. \[([^\]]+)\] (.+)$/u
const at_line_pattern = /^@([1-9]\d{0,6})$/
const ordered_sep = ' -> '
export const comment_line_max = 9_999_999

// A comment is one line: whatever was typed or pasted, with its breaks and runs of space made
// single spaces and anything a message may not hold removed.
export function comment_text_clean(raw: string): string {
  assert(typeof raw === 'string', 'a comment is text')
  const plain = raw.replace(/[\u0000-\u001f\u007f\ud800-\udfff]+/gu, ' ').replace(/\s+/gu, ' ')
  const cut = [...plain.trim()].slice(0, comment_length_max).join('').trim()
  assert(request_text_valid(cut), 'a cleaned comment may be sent')
  return cut
}

function ids_valid(ids: readonly string[], ordered: boolean): boolean {
  assert(Array.isArray(ids), 'a comment names its shapes in a list')
  assert(typeof ordered === 'boolean', 'order flag is a boolean')

  if (ids.length === 0 || ids.length > selection_count_max) return false

  if (ordered) {
    return (
      ids.length >= 2 &&
      ids.every((id) => id_pattern.test(id)) &&
      new Set(ids).size === ids.length
    )
  }

  return ids.every((id, index) => id_pattern.test(id) && (index === 0 || ids[index - 1]! < id))
}

// A line is named for one shape alone: only a block of text has lines.
function line_valid(line: unknown, ids: readonly string[]): boolean {
  assert(ids.length > 0, 'a line is of a named shape')
  assert(String(comment_line_max).length === 7, 'a line is written in at most seven digits')
  const whole = Number.isSafeInteger(line) && Number(line) >= 1 && Number(line) <= comment_line_max
  return whole && ids.length === 1
}

// Its shapes are named once each, sorted unless ordered, and its words are already clean.
export function comment_valid(value: unknown): value is ShapeComment {
  const comment = value as Partial<ShapeComment> | null
  assert(value !== undefined, 'a comment to check is given')

  if (comment === null || typeof comment !== 'object') return false

  if (comment.ordered !== undefined && comment.ordered !== true) return false

  if (!Array.isArray(comment.ids) || typeof comment.text !== 'string') return false

  const ordered = comment.ordered === true

  if (!comment.ids.every((id) => typeof id === 'string') || !ids_valid(comment.ids, ordered)) {
    return false
  }

  if (comment.line !== undefined && !line_valid(comment.line, comment.ids)) return false

  return comment.text !== '' && comment_text_clean(comment.text) === comment.text
}

// Every shape the comments are about, once, in the order a selection keeps.
export function comments_ids(comments: readonly ShapeComment[]): string[] {
  assert(comments.length <= comments_max, 'comments are bounded')
  const ids = [...new Set(comments.flatMap((comment) => comment.ids))].sort()
  assert(ids.length <= comments_max * selection_count_max, 'named shapes are bounded')
  return ids
}

export function comments_text(comments: readonly ShapeComment[]): string {
  assert(comments.length > 0 && comments.length <= comments_max, 'one to sixteen comments')
  assert(comments.every(comment_valid), 'only valid comments are written')
  const lines = comments.map((comment, index) => {
    if (comment.ordered === true) {
      return `${index + 1}. [${comment.ids.join(ordered_sep)}] ${comment.text}`
    }

    const at = comment.line === undefined ? '' : ` @${comment.line}`
    return `${index + 1}. [${comment.ids.join(' ')}${at}] ${comment.text}`
  })
  return [comments_header, ...lines].join('\n')
}

function comment_from_line(named_raw: string, text: string): ShapeComment {
  assert(named_raw.length > 0, 'brackets hold named shapes')
  assert(text.length > 0, 'a comment line has words')

  if (named_raw.includes(ordered_sep)) {
    return { ids: named_raw.split(ordered_sep), text, ordered: true }
  }

  const named = named_raw.split(' ')
  const at = named.length > 1 ? at_line_pattern.exec(named[named.length - 1]!) : null
  const ids = at === null ? named : named.slice(0, -1)
  assert(ids.length >= 1 && ids.length <= named.length, 'a comment names what it is about')
  return at === null ? { ids, text } : { ids, text, line: Number(at[1]) }
}

// The comments a message holds, or null for any other words. Exact: what is read back is
// written again as the same message, character for character.
export function comments_parse(text: string): ShapeComment[] | null {
  assert(typeof text === 'string', 'a message is text')
  const [header, ...lines] = text.split('\n')

  if (header !== comments_header || lines.length === 0 || lines.length > comments_max) return null

  const comments: ShapeComment[] = []

  for (const [index, line] of lines.entries()) {
    const match = line_pattern.exec(line)

    if (match === null || match[1] !== String(index + 1)) return null

    const comment = comment_from_line(match[2]!, match[3]!)

    if (!comment_valid(comment)) return null

    comments.push(comment)
  }

  assert(comments_text(comments) === text, 'a parsed message is written back the same')
  return comments
}
