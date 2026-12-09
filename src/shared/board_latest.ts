// What the boards have answered lately, across all of them, for the screen a person starts
// from: each late answer with who gave it, its opening words, its board, the page it was asked
// from and when; and every board by when it was last touched. The answers are the ones the
// list of boards counts as news, named the same way, so a device marks one unread with what it
// already keeps. An answer is sent as one short line: its whole words stay on its board.

import { assert } from './assert'
import { answer_pinned } from './agent_marks'
import { member_label_valid } from './board_member'
import {
  answers_latest,
  news_answers_max,
  type AnswerAsked,
  type AnswerSaid,
  type Joined,
} from './board_news'
import { board_id_pattern } from './board_session'
import { board_sessions_count_max } from './constants'
import { page_name_clean } from './page_name'
import { page_id_pattern } from './take'

export const path_latest = '/api/latest'

// A screen shows a handful of answers; twenty is more than it shows without a scroll.
export const latest_entries_max = 20
export const latest_board_entries_max = news_answers_max
export const latest_text_length_max = 160

export type LatestEntry = {
  readonly board: string
  readonly seq: number
  readonly chat: string | null
  readonly who: string | null
  readonly text: string
  readonly page: string | null
  readonly page_name: string | null
  readonly at_ms: number
}
export type LatestBoard = { readonly id: string; readonly at_ms: number }

// A board with what it is about (board_about.ts), as a newer Mac sends it.
export type LatestBoardTold = LatestBoard & { readonly told?: unknown }
export type Latest = {
  readonly entries: readonly LatestEntry[]
  readonly boards: readonly LatestBoard[]
}

// A request as the journal keeps it, as far as an entry reads it. Older requests have no time
// of their answer, and are placed at the time they were sent.
export type LatestAsked = AnswerAsked & {
  readonly created_at_ms: number
  readonly answered_at_ms?: number
  readonly page?: string
  readonly page_name?: string
}
export type LatestSaid = AnswerSaid & { readonly text: string; readonly created_at_ms: number }

const marker_pattern = /^(?:#{1,6}\s+|[-*>]\s+)/u
const markers_max = 4

// A line without the marks that open it in markdown: a heading, a list item, a quotation,
// and bold, whose closing mark goes with its opening one. A line that is only marks is kept.
function line_plain(line: string): string {
  assert(!line.includes('\n'), 'one line is read')
  let plain = line

  for (let count = 0; count < markers_max; count += 1) {
    const bold = plain.startsWith('**')
    const next = bold ? plain.slice(2).replace('**', '') : plain.replace(marker_pattern, '')

    if (next === plain) break

    plain = next.trim()
  }

  assert(plain.length <= line.length, 'removing marks never adds words')
  return plain === '' ? line : plain
}

// A line cut to the length sent, between two words where it can be, with a mark that says
// there was more.
function line_cut(line: string): string {
  const points = Array.from(line)

  if (points.length <= latest_text_length_max) return line

  const head = points.slice(0, latest_text_length_max - 1).join('')
  const space = head.lastIndexOf(' ')
  const cut = `${(space >= head.length / 2 ? head.slice(0, space) : head).trimEnd()}…`
  assert(Array.from(cut).length <= latest_text_length_max, 'a cut line fits')
  assert(cut.length > 1, 'a cut line keeps words')
  return cut
}

// The opening words of an answer: its first line that says anything, plain, on one line. An
// answer that ends with comments pinned to shapes opens with the words before them, and one
// that is only such comments opens with the first of them.
export function latest_text(reply: string): string {
  assert(typeof reply === 'string', 'an answer is text')
  const pinned = answer_pinned(reply)
  const lead = pinned === null ? reply : pinned.lead
  const words = pinned !== null && lead.trim() === '' ? pinned.comments[0]!.text : lead
  const lines = words.split('\n').map((line) => line.replace(/[\s\x00-\x1f\x7f]+/gu, ' ').trim())
  const text = line_cut(line_plain(lines.find((line) => line !== '') ?? ''))
  assert(Array.from(text).length <= latest_text_length_max, 'the opening words are bounded')
  assert(!text.includes('\n') && text === text.trim(), 'the opening words are one line')
  return text
}

// The latest answers of one board, newest first by their place among its answers: the very
// answers `board_news` sends, each with its words' opening and where and when it was given.
// The requests are the person's: what one agent asked another is no news, here as there.
export function board_latest(
  board: string,
  events: readonly LatestAsked[],
  messages: readonly LatestSaid[],
  joined: Joined,
): readonly LatestEntry[] {
  assert(board_id_pattern.test(board), 'the answers are of a board')
  const entries = answers_latest(events, messages, joined).map(({ seq, chat, request, said }) => {
    assert((request === null) !== (said === null), 'an answer ends a request or is said unasked')
    return {
      board,
      seq,
      chat,
      who: (request?.claim ?? said?.author)?.label ?? null,
      text: latest_text(request?.message ?? said?.text ?? ''),
      page: request?.page ?? null,
      page_name: request?.page_name ?? null,
      at_ms: request ? (request.answered_at_ms ?? request.created_at_ms) : said!.created_at_ms,
    }
  })
  assert(entries.length <= latest_board_entries_max, 'one board sends only its latest answers')
  assert(entries.every(entry_valid), 'an entry made here is one a page accepts')
  return entries
}

// When a board was last touched: its newest answer, or the newest thing a person sent it, or
// else when it was made. The drawing keeps no time of its own, so ink alone does not count.
export function board_touched(
  created_at_ms: number,
  events: readonly { readonly created_at_ms: number }[],
  entries: readonly LatestEntry[],
): number {
  assert(Number.isFinite(created_at_ms) && created_at_ms >= 0, 'a board was made at a time')
  const times = [...events.map((event) => event.created_at_ms), ...entries.map((e) => e.at_ms)]
  const touched_ms = Math.trunc(times.reduce((latest, at) => Math.max(latest, at), created_at_ms))
  assert(time_valid(touched_ms), 'a board was touched at a time')
  return touched_ms
}

// The answers of every board together, newest first and only the latest, and the boards with
// the one touched last first. Answers given at the same time, and boards touched at the same
// time, stay in the order they came in.
export function latest_merge(
  entries: readonly LatestEntry[],
  boards: readonly LatestBoard[],
): Latest {
  assert(boards.length <= board_sessions_count_max, 'the boards are the listed ones')
  const latest = {
    entries: [...entries].sort((a, b) => b.at_ms - a.at_ms).slice(0, latest_entries_max),
    boards: [...boards].sort((a, b) => b.at_ms - a.at_ms),
  }
  assert(latest_valid(latest), 'what is sent is what a page accepts')
  return latest
}

const time_valid = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0

const entry_valid = (value: unknown): value is LatestEntry => {
  const entry = value as Partial<LatestEntry> | null
  return (
    !!entry &&
    typeof entry === 'object' &&
    typeof entry.board === 'string' &&
    board_id_pattern.test(entry.board) &&
    Number.isSafeInteger(entry.seq) &&
    entry.seq! > 0 &&
    (entry.chat === null || (typeof entry.chat === 'string' && entry.chat.length > 0)) &&
    (entry.who === null || member_label_valid(entry.who)) &&
    typeof entry.text === 'string' &&
    Array.from(entry.text).length <= latest_text_length_max &&
    !entry.text.includes('\n') &&
    (entry.page === null || (typeof entry.page === 'string' && page_id_pattern.test(entry.page))) &&
    (entry.page_name === null ||
      (entry.page !== null &&
        typeof entry.page_name === 'string' &&
        page_name_clean(entry.page_name) === entry.page_name)) &&
    time_valid(entry.at_ms)
  )
}

const board_valid = (value: unknown): value is LatestBoard => {
  const board = value as Partial<LatestBoard> | null
  return (
    !!board &&
    typeof board === 'object' &&
    typeof board.id === 'string' &&
    board_id_pattern.test(board.id) &&
    time_valid(board.at_ms)
  )
}

const newest_first = (times: readonly { readonly at_ms: number }[]): boolean =>
  times.every((one, index) => index === 0 || times[index - 1]!.at_ms >= one.at_ms)

// Read by the page from the network: checked whole before any of it is shown.
export function latest_valid(value: unknown): value is Latest {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false

  const { entries, boards } = value as Partial<Latest>

  if (!Array.isArray(entries) || entries.length > latest_entries_max) return false

  if (!Array.isArray(boards) || boards.length > board_sessions_count_max) return false

  if (!entries.every(entry_valid) || !boards.every(board_valid)) return false

  const answers = entries.map((entry) => `${entry.board} ${entry.seq}`)
  const ids = boards.map((board) => board.id)
  const crowded = ids.some(
    (id) => entries.filter((entry) => entry.board === id).length > latest_board_entries_max,
  )
  return (
    new Set(answers).size === answers.length &&
    new Set(ids).size === ids.length &&
    entries.every((entry) => ids.includes(entry.board)) &&
    !crowded &&
    newest_first(entries) &&
    newest_first(boards)
  )
}
