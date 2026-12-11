// What the person asked of each board, as Home tracks it: every request of theirs is an ask,
// named in a few words, that moves from Working to To check to Done. An ask is read from the
// request as the board keeps it, so the tracker and the chat never disagree. The person's own
// ticks are the one thing added (`BoardEvent.checked_at_ms`). A board keeps only its last 64
// requests, so each ask that ends is also kept as an `AskKept`, a line with no words or answer,
// and Home counts weeks past them (asks.state, board_asks_kept.ts).

import { assert } from './assert'
import { title_length_max, title_valid } from './agent_marks'
import { member_label_valid } from './board_member'
import { answers_latest, type Joined } from './board_news'
import { board_id_pattern } from './board_session'
import { board_sessions_count_max } from './constants'
import { page_name_clean } from './page_name'
import { page_id_pattern, take_words, takes_named } from './take'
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

const title_words_max = 8

// The few words an ask goes by: the agent's title, else the opening of what the person said:
// what was heard of it, else their words, never a take's line.
export function ask_title(event: Pick<BoardEvent, 'title' | 'heard' | 'text'>): string {
  assert(event.title === undefined || title_valid(event.title), 'a kept title is a title')

  if (event.title !== undefined) return event.title

  const text = event.text ?? ''
  const said = event.heard ?? (takes_named(text).length > 0 ? take_words(text) : text)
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

  const state = kept_state(ask_kept(event), tracked_from_ms)
  assert(event.question === undefined || state === 'done', 'a question is asked while open')
  return state
}

// An ask that has ended, as a board keeps it past its last 64 requests: its name, who had it,
// where and when, and whether it is done without a tick (stopped, or carried on by the next).
export type AskKept = {
  readonly id: string
  readonly title: string
  readonly who: string | null
  readonly page: string | null
  readonly page_name: string | null
  readonly at_ms: number
  readonly ended_ms: number
  readonly closed: boolean
  readonly checked_at_ms: number | null
}

// A board keeps this many asks, the newest: years of a busy board's asks, in under 2 MiB.
export const asks_kept_max = 4096

export function ask_kept(event: BoardEvent): AskKept {
  assert(event.asked === undefined, 'only the person asks')
  assert(event_state_terminal(event.state), 'an ask is kept once it has ended')
  const kept: AskKept = {
    ...ask_named(event),
    ended_ms: event.answered_at_ms ?? event.created_at_ms,
    closed:
      event.stopped === true || event.interrupted === true || event.message === carried_message,
    checked_at_ms: event.checked_at_ms ?? null,
  }
  assert(ask_kept_valid(kept), 'what is kept is read back')
  return kept
}

// An ask's name, who has it, where and since when, open or ended.
const ask_named = (event: BoardEvent) => ({
  id: event.id,
  title: ask_title(event),
  who: event.claim?.label ?? null,
  page: event.page ?? null,
  page_name: event.page === undefined ? null : (event.page_name ?? null),
  at_ms: event.created_at_ms,
})

const kept_state = (kept: AskKept, tracked_from_ms: number): AskState =>
  kept.closed || kept.checked_at_ms !== null || kept.ended_ms < tracked_from_ms ? 'done' : 'check'

function kept_ask(board: string, kept: AskKept, tracked_from_ms: number): Ask {
  assert(board_id_pattern.test(board), 'asks are of a board')
  assert(ask_kept_valid(kept), 'a kept ask was checked when read')
  const { closed: _, checked_at_ms: __, ...rest } = kept
  return { board, ...rest, state: kept_state(kept, tracked_from_ms), seq: null, chat: null }
}

// One board's asks Home is told of: those open or waiting to be checked, and the rest of the
// week's, newest first. A request the board still holds is read from it, and one it has let go
// from what it kept.
export function board_asks(
  board: string,
  events: readonly BoardEvent[],
  kept: readonly AskKept[],
  joined: Joined,
  now_ms: number,
  tracked_from_ms = asks_tracked_from_ms,
): readonly Ask[] {
  assert(board_id_pattern.test(board), 'asks are of a board')
  assert(kept.length <= asks_kept_max, 'a board keeps a bounded history')
  const persons = events.filter((event) => event.asked === undefined)
  const held = new Set(persons.map((event) => event.id))
  const answers = new Map(answers_latest(persons, [], joined).map((one) => [one.request!.id, one]))
  const live = persons.map((event): Ask => {
    const answer = answers.get(event.id)
    const read = { seq: answer?.seq ?? null, chat: answer?.chat ?? null }

    if (event_state_terminal(event.state)) {
      return { ...kept_ask(board, ask_kept(event), tracked_from_ms), ...read }
    }

    const state = ask_state(event, tracked_from_ms)
    return { board, ...ask_named(event), state, ended_ms: null, ...read }
  })
  const past = kept
    .filter((one) => !held.has(one.id))
    .map((one) => kept_ask(board, one, tracked_from_ms))
  const asks = gone_on_from([...live, ...past])
    .filter((ask) => ask_shown(ask, now_ms))
    .sort((a, b) => b.at_ms - a.at_ms)
  assert(asks.length <= events.length + kept.length, 'every ask is a request')
  assert(asks.every(ask_valid), 'an ask made here is one a page accepts')
  return asks
}

// Whether Home still tells of an ask: one open or waiting to be checked however old, and one
// done for a week after it ended. Only the clock moves an ask out of this, never back in.
export function ask_shown(ask: Ask, now_ms: number): boolean {
  assert(Number.isSafeInteger(now_ms), 'an ask is looked at at a time')
  assert(ask.ended_ms === null || ask.ended_ms >= 0, 'an ask ended at a time or not yet')
  return ask.state !== 'done' || now_ms - (ask.ended_ms ?? ask.at_ms) <= asks_week_ms
}

// An answer the person has gone on from, by asking the same agent again after it came, has
// been read: nothing is left to check, ticked or not. Only the last answer of each agent waits.
function gone_on_from(asks: readonly Ask[]): readonly Ask[] {
  const last = new Map<string | null, number>()

  for (const ask of asks) last.set(ask.who, Math.max(last.get(ask.who) ?? 0, ask.at_ms))

  const read = asks.map((ask): Ask =>
    ask.state === 'check' && ask.ended_ms! < last.get(ask.who)! ? { ...ask, state: 'done' } : ask,
  )
  assert(read.length === asks.length, 'every ask stays')
  assert(read.every((ask, i) => ask.state === asks[i]!.state || ask.state === 'done'), 'only done')
  return read
}

// How many asks a board was given on each of the last two weeks' days, oldest first: Home draws
// a bar for each. `starts_ms` are the days' starts as the person's clock has them, and the
// next day's, ascending.
export const ask_days_count = 14

export function asks_by_day(
  events: readonly BoardEvent[],
  kept: readonly AskKept[],
  starts_ms: readonly number[],
): number[] {
  return asks_by_day_of(ask_times(events, kept), starts_ms)
}

// When each of the person's asks was sent: those the board holds, and those it has let go of.
export function ask_times(events: readonly BoardEvent[], kept: readonly AskKept[]): number[] {
  assert(kept.length <= asks_kept_max, 'a board keeps a bounded history')
  const persons = events.filter((event) => event.asked === undefined)
  const held = new Set(persons.map((event) => event.id))
  const times = [
    ...persons.map((event) => event.created_at_ms),
    ...kept.filter((one) => !held.has(one.id)).map((one) => one.at_ms),
  ]
  assert(times.length <= events.length + kept.length, 'each ask is timed once')
  return times
}

// The asks sent at these times, counted by the day they were sent on.
export function asks_by_day_of(times: readonly number[], starts_ms: readonly number[]): number[] {
  assert(starts_ms.length === ask_days_count + 1, 'each day has its start and end')
  assert(starts_ms.every((at, i) => i === 0 || at > starts_ms[i - 1]!), 'days follow each other')
  const days = new Array<number>(ask_days_count).fill(0)

  for (const at_ms of times) {
    const day = starts_ms.findIndex((start, i) => i > 0 && at_ms < start) - 1

    if (at_ms >= starts_ms[0]! && day >= 0) days[day]! += 1
  }

  assert(days.reduce((sum, n) => sum + n, 0) <= times.length, 'each ask is counted once')
  return days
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

export const ask_kept_valid = (value: unknown): value is AskKept => {
  const kept = value as Partial<AskKept> | null
  return (
    !!kept &&
    typeof kept === 'object' &&
    Object.keys(kept).length === 9 &&
    ask_valid({
      ...kept,
      board: 'default',
      state: 'check',
      seq: null,
      chat: null,
      closed: undefined,
      checked_at_ms: undefined,
    }) &&
    time_valid(kept.ended_ms) &&
    typeof kept.closed === 'boolean' &&
    (kept.checked_at_ms === null || time_valid(kept.checked_at_ms))
  )
}

// A board's asks of the last two weeks, a count for each day, sent for boards asked anything.
export type AskDays = { readonly board: string; readonly days: readonly number[] }

export function ask_days_valid(value: unknown): value is readonly AskDays[] {
  if (!Array.isArray(value) || value.length > board_sessions_count_max) return false

  const sound = value.every(
    (one: Partial<AskDays> | null) =>
      !!one &&
      typeof one.board === 'string' &&
      board_id_pattern.test(one.board) &&
      Array.isArray(one.days) &&
      one.days.length === ask_days_count &&
      one.days.every(count_valid),
  )
  return sound && new Set(value.map((one: AskDays) => one.board)).size === value.length
}

// Read by the page from the network: checked whole before any of it is shown.
export function asks_valid(value: unknown): value is readonly Ask[] {
  if (!Array.isArray(value) || value.length > asks_max || !value.every(ask_valid)) return false

  const keys = value.map((ask: Ask) => `${ask.board} ${ask.id}`)
  return new Set(keys).size === keys.length
}
