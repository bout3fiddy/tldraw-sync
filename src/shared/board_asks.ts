// What the person asked of each board, as Home tracks it: every request of theirs is an ask,
// named in a few words, that moves from Working to To check to Done. Nothing here is stored:
// an ask is read from the request as the board keeps it, so the tracker and the chat never
// disagree. The person's own ticks are the one thing added (`BoardEvent.checked_at_ms`).

import { assert } from './assert'
import { title_length_max, title_valid } from './agent_marks'
import { member_label_valid } from './board_member'
import { answers_latest, type Joined } from './board_news'
import { board_id_pattern } from './board_session'
import { page_name_clean } from './page_name'
import { page_id_pattern } from './take'
import { carried_message, event_state_terminal, type BoardEvent } from './whiteboard'

// Working: an agent has it. Attention: the agent asks the person something on it. Check: it is
// answered and waits for the person to look. Done: looked at, stopped, or carried on by the
// next ask.
export const ask_states = ['working', 'attention', 'check', 'done'] as const
export type AskState = (typeof ask_states)[number]

export type Ask = {
  readonly board: string
  readonly id: string
  readonly title: string
  readonly state: AskState
  readonly who: string | null
  readonly page: string | null
  readonly page_name: string | null
  readonly at_ms: number
  readonly ended_ms: number | null

  // Its answer's place among the board's latest answers and the chat it is in, as a device
  // keeps what it has read (board_news.ts): a tick marks it read there too. Null when older.
  readonly seq: number | null
  readonly chat: string | null
}

// A week of asks is what Home counts; one still open, or waiting to be checked, stays however
// old it is.
export const asks_week_ms = 7 * 24 * 60 * 60_000

// Home is sent this many asks at most, the newest: a screenful of cards and a week of squares.
export const asks_max = 160

// Answers given before asks could be ticked count as checked: nobody could tick them.
export const asks_tracked_from_ms = Date.UTC(2026, 11, 10, 14)

const sketch_marker = /^Talked while sketching: take /u
const title_words_max = 8

// The few words an ask goes by: the agent's title, else the opening of what the person said.
export function ask_title(event: Pick<BoardEvent, 'title' | 'heard' | 'text'>): string {
  assert(event.title === undefined || title_valid(event.title), 'a kept title is a title')

  if (event.title !== undefined) return event.title

  const said = event.heard ?? (sketch_marker.test(event.text ?? '') ? undefined : event.text)
  const words = (said ?? '').replace(/[\s\x00-\x1f\x7f]+/gu, ' ').trim().split(' ').filter(Boolean)

  if (words.length === 0) return 'A drawing'

  let title = words.slice(0, title_words_max).join(' ')

  if (Array.from(title).length > title_length_max - 1) {
    title = Array.from(title).slice(0, title_length_max - 1).join('').trimEnd()
  }

  const cut = words.length > title_words_max || title.length < words.join(' ').length
  const named = cut ? `${title.replace(/[,.;:!?]+$/u, '')}…` : title
  assert(title_valid(named), 'an ask is named in a short line')
  return named
}

export function ask_state(event: BoardEvent, tracked_from_ms = asks_tracked_from_ms): AskState {
  assert(event.asked === undefined, 'only the person asks')

  if (!event_state_terminal(event.state)) {
    return event.question === undefined ? 'working' : 'attention'
  }

  const ended_ms = event.answered_at_ms ?? event.created_at_ms
  const closed =
    event.checked_at_ms !== undefined ||
    event.stopped === true ||
    event.interrupted === true ||
    event.message === carried_message ||
    ended_ms < tracked_from_ms
  assert(event.question === undefined || closed, 'a question is asked only while it is open')
  return closed ? 'done' : 'check'
}

// One board's asks Home is told of: those open or waiting to be checked, and the rest of the
// week's, newest first.
export function board_asks(
  board: string,
  events: readonly BoardEvent[],
  joined: Joined,
  now_ms: number,
  tracked_from_ms = asks_tracked_from_ms,
): readonly Ask[] {
  assert(board_id_pattern.test(board), 'asks are of a board')
  const persons = events.filter((event) => event.asked === undefined)
  const answers = new Map(answers_latest(persons, [], joined).map((one) => [one.request!.id, one]))
  const asks = persons
    .map((event): Ask => ({
      board,
      id: event.id,
      title: ask_title(event),
      state: ask_state(event, tracked_from_ms),
      who: event.claim?.label ?? null,
      page: event.page ?? null,
      page_name: event.page_name ?? null,
      at_ms: event.created_at_ms,
      ended_ms: event_state_terminal(event.state)
        ? (event.answered_at_ms ?? event.created_at_ms)
        : null,
      seq: answers.get(event.id)?.seq ?? null,
      chat: answers.get(event.id)?.chat ?? null,
    }))
    .filter((ask) => ask.state !== 'done' || now_ms - (ask.ended_ms ?? ask.at_ms) <= asks_week_ms)
    .sort((a, b) => b.at_ms - a.at_ms)
  assert(asks.length <= events.length, 'every ask is a request')
  assert(asks.every(ask_valid), 'an ask made here is one a page accepts')
  return asks
}

// Every board's asks together, newest first, as many as are sent: every one open or to check
// before any that is done, so none that waits on the person is left out.
export function asks_merge(asks: readonly Ask[]): readonly Ask[] {
  const newest = [...asks].sort((a, b) => b.at_ms - a.at_ms)
  const waiting = newest.filter((ask) => ask.state !== 'done')
  const done = newest.filter((ask) => ask.state === 'done')
  const kept = new Set([...waiting, ...done].slice(0, asks_max))
  const merged = newest.filter((ask) => kept.has(ask))
  assert(merged.length <= asks.length, 'no ask is made up')
  assert(asks_valid(merged), 'what is sent is what a page accepts')
  return merged
}

const count_valid = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0
const time_valid = count_valid

export const ask_valid = (value: unknown): value is Ask => {
  const ask = value as Partial<Ask> | null
  return (
    !!ask &&
    typeof ask === 'object' &&
    typeof ask.board === 'string' &&
    board_id_pattern.test(ask.board) &&
    typeof ask.id === 'string' &&
    /^[0-9a-f-]{36}$/u.test(ask.id) &&
    title_valid(ask.title) &&
    ask_states.includes(ask.state as AskState) &&
    (ask.who === null || member_label_valid(ask.who)) &&
    (ask.page === null || (typeof ask.page === 'string' && page_id_pattern.test(ask.page))) &&
    (ask.page_name === null ||
      (ask.page !== null &&
        typeof ask.page_name === 'string' &&
        page_name_clean(ask.page_name) === ask.page_name)) &&
    time_valid(ask.at_ms) &&
    (ask.ended_ms === null || time_valid(ask.ended_ms)) &&
    (ask.ended_ms === null) === (ask.state === 'working' || ask.state === 'attention') &&
    (ask.seq === null || (count_valid(ask.seq) && ask.seq > 0 && ask.ended_ms !== null)) &&
    (ask.chat === null || (typeof ask.chat === 'string' && ask.chat.length > 0 && ask.seq !== null))
  )
}

// Read by the page from the network: checked whole before any of it is shown.
export function asks_valid(value: unknown): value is readonly Ask[] {
  if (!Array.isArray(value) || value.length > asks_max || !value.every(ask_valid)) return false

  const keys = value.map((ask: Ask) => `${ask.board} ${ask.id}`)
  return new Set(keys).size === keys.length
}
