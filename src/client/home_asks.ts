// What Home makes of the person's asks (board_asks.ts): what is going on now, how far each
// project has come this week, and each board of a project by where its asks stand. A tick is
// shown at once, ahead of the Mac's next word, and marks the answer read in its chat too.

import { useCallback, useState } from 'react'
import { assert } from '../shared/assert'
import type { AgentNow } from '../shared/board_agents_now'
import { asks_week_ms, type Ask, type AskState } from '../shared/board_asks'
import {
  boards_loose,
  boards_within,
  project_boards,
  projects_in,
  type BoardProject,
} from '../shared/board_project'
import type { BoardSession } from '../shared/board_session'
import type { ChatItem, ChatResponse } from '../shared/board_chat'
import { event_check } from './chat_delivery'
import { answer_seen } from './chat_state'

// A column of Now shows this many cards before the rest fold into one line.
export const now_shown_max = 5

const day_ms = 24 * 60 * 60_000

export const state_words: Readonly<Record<AskState, string>> = {
  working: 'Working',
  attention: 'Needs attention',
  check: 'To check',
  done: 'Done',
}

export const ask_key = (ask: Pick<Ask, 'board' | 'id'>) => `${ask.board} ${ask.id}`

// The asks of boards still listed, newest first, as the Mac sent them.
export function asks_listed(asks: readonly Ask[], list: readonly BoardSession[]): Ask[] {
  const listed = new Set(list.map((one) => one.id))
  return asks.filter((ask) => listed.has(ask.board))
}

export type Now = { readonly working: readonly Ask[]; readonly check: readonly Ask[] }

// What is going on now: the asks at work, and those that wait on the person, the ones that need
// their attention first. Newest first in each.
export function asks_now(asks: readonly Ask[]): Now {
  const now = {
    working: asks.filter((ask) => ask.state === 'working'),
    check: [
      ...asks.filter((ask) => ask.state === 'attention'),
      ...asks.filter((ask) => ask.state === 'check'),
    ],
  }
  assert(now.working.length + now.check.length <= asks.length, 'each ask is shown once')
  return now
}

// The order of an ask's square: those done first, as a bar fills, and those at work last.
const square_order: Readonly<Record<AskState, number>> = {
  done: 0,
  check: 1,
  attention: 2,
  working: 3,
}

// A square for each ask, in the order a bar fills: those done first, those at work last. More
// than one line holds are drawn to scale, each state its share of the line, and a state with
// any asks keeps a square. How many in all is said beside them.
export function asks_squares(asks: readonly Ask[], max: number): AskState[] {
  assert(Number.isSafeInteger(max) && max >= squares_states.length, 'a line holds every state')
  const counts = squares_states.map((state) => asks.filter((ask) => ask.state === state).length)
  const shares = squares_scaled(counts, max)
  const squares = squares_states.flatMap((state, at) => Array<AskState>(shares[at]!).fill(state))
  assert(squares.length === Math.min(asks.length, max), 'a line holds as many as it can')
  return squares
}

const squares_states = (Object.keys(square_order) as AskState[]).sort(
  (a, b) => square_order[a] - square_order[b],
)

// Counts drawn to scale on a line of max squares, when they are more than it holds: each its
// share, the line made up by the largest remainders, and a count of any at least one square.
export function squares_scaled(counts: readonly number[], max: number): number[] {
  const total = counts.reduce((sum, n) => sum + n, 0)

  if (total <= max) return [...counts]

  const quotas = counts.map((n) => (n / total) * max)
  const shares = quotas.map((quota, at) => (counts[at]! > 0 ? Math.max(1, Math.floor(quota)) : 0))
  const sum = () => shares.reduce((all, n) => all + n, 0)
  const most = (pick: (at: number) => number, can: (at: number) => boolean) =>
    shares.reduce((best, _, at) => (can(at) && (best < 0 || pick(at) > pick(best)) ? at : best), -1)

  // Each count kept at one square may run the line over: the share furthest past its due
  // gives one back. Each floor lost under one square: the share furthest short takes one.
  for (let step = 0; step < counts.length && sum() > max; step++) {
    shares[most((at) => shares[at]! - quotas[at]!, (at) => shares[at]! > 1)]! -= 1
  }

  for (let step = 0; step < counts.length && sum() < max; step++) {
    shares[most((at) => quotas[at]! - shares[at]!, (at) => counts[at]! > 0)]! += 1
  }

  assert(sum() === max, 'the line is full')
  assert(shares.every((n, at) => (n > 0) === (counts[at]! > 0)), 'every state there is shown')
  return shares
}

// Who worked on these asks, by name, the one who worked latest first.
export function asks_who(asks: readonly Ask[]): string[] {
  const names = asks.flatMap((ask) => (ask.who === null ? [] : [ask.who]))
  return [...new Set(names)]
}

export const done_count = (asks: readonly Ask[]) =>
  asks.filter((ask) => ask.state === 'done').length

export type ProjectRow = {
  // The project, or null for the boards in no project.
  readonly project: BoardProject | null
  readonly boards: readonly BoardSession[]
  readonly asks: readonly Ask[]
}

// A row for each project at the top, with the boards of the projects inside it, and one for the
// boards in no project when there are any.
export function project_rows(
  asks: readonly Ask[],
  list: readonly BoardSession[],
  projects: readonly BoardProject[],
  arranged: readonly string[],
): ProjectRow[] {
  const of = (boards: readonly BoardSession[]) => {
    const ids = new Set(boards.map((one) => one.id))
    return asks.filter((ask) => ids.has(ask.board))
  }
  const rows: ProjectRow[] = projects_in(projects, null).map((project) => {
    const boards = boards_in(project, list, projects)
    return { project, boards, asks: of(boards) }
  })
  const loose = boards_loose(projects, list, arranged)

  if (loose.length > 0) rows.push({ project: null, boards: loose, asks: of(loose) })

  assert(rows.length <= projects.length + 1, 'a row for each project at the top, and the rest')
  return rows
}

// The boards of a project and of every project inside it, as a page lists them.
export function boards_in(
  project: BoardProject,
  list: readonly BoardSession[],
  projects: readonly BoardProject[],
): BoardSession[] {
  const ids = boards_within(projects, project.id)
  const boards = ids.flatMap((id) => list.filter((one) => one.id === id))
  assert(boards.length <= ids.length, 'only listed boards')
  assert(project_boards(project, list).every((one) => boards.includes(one)), 'its own are in')
  return boards
}

// Since when a place has been quiet, when nothing was asked there this week.
export function quiet_words(touched_ms: number | null, now_ms: number): string {
  return touched_ms === null ? 'Quiet' : `Quiet since ${day_words(touched_ms, now_ms)}`
}

const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long' })
const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })

// A day as a person says it: today, yesterday, a weekday this week, else the date.
export function day_words(at_ms: number, now_ms: number): string {
  assert(Number.isFinite(at_ms) && Number.isFinite(now_ms), 'times are numbers')
  const midnight = new Date(now_ms).setHours(0, 0, 0, 0)

  if (at_ms >= midnight) return 'today'
  if (at_ms >= midnight - day_ms) return 'yesterday'
  if (at_ms >= midnight - 6 * day_ms) return weekday.format(at_ms)

  return date.format(at_ms)
}

// How long an ask took, in as few words as say it.
export function took_words(from_ms: number, to_ms: number): string {
  const minutes = Math.max(0, Math.floor((to_ms - from_ms) / 60_000))

  if (minutes < 1) return 'in under a minute'
  if (minutes < 60) return `in ${minutes} min`
  if (minutes < 24 * 60) return `in ${Math.round(minutes / 60)} h`

  return `in ${Math.round(minutes / (24 * 60))} days`
}

export type BoardAsks = {
  readonly board: BoardSession
  readonly working: readonly Ask[]
  readonly check: readonly Ask[]
  readonly done: readonly Ask[]
}

// A project's boards by where their asks stand, the busiest first; those with nothing open and
// nothing done this week are quiet, apart.
export function boards_asks(
  boards: readonly BoardSession[],
  asks: readonly Ask[],
  now_ms: number,
): { readonly busy: readonly BoardAsks[]; readonly quiet: readonly BoardSession[] } {
  const rows = boards.map((board) => {
    const mine = asks.filter((ask) => ask.board === board.id)
    const { working, check } = asks_now(mine)
    const week = (ask: Ask) => now_ms - (ask.ended_ms ?? ask.at_ms) <= asks_week_ms
    const done = mine.filter((ask) => ask.state === 'done' && week(ask))
    return { board, working, check, done }
  })
  const open = (row: BoardAsks) => row.working.length + row.check.length
  const busy = rows
    .filter((row) => open(row) + row.done.length > 0)
    .sort((a, b) => open(b) - open(a) || b.done.length - a.done.length)
  const quiet = rows.filter((row) => !busy.includes(row)).map((row) => row.board)
  assert(busy.length + quiet.length === boards.length, 'each board is shown once')
  return { busy, quiet }
}

// The newest ask on a board, if any.
export function ask_latest(asks: readonly Ask[], board: string): Ask | null {
  const newer = (newest: Ask | null, ask: Ask) =>
    ask.board === board && (newest === null || ask.at_ms > newest.at_ms) ? ask : newest
  const latest = asks.reduce<Ask | null>(newer, null)
  assert(latest === null || latest.board === board, 'the newest ask is on the board')
  return latest
}

// The person's ticks, shown at once: each ask ticked here stands as ticked until the Mac says
// the same. A tick the Mac refused is taken back.
export function use_ticks() {
  const [ticks, ticks_set] = useState<ReadonlyMap<string, boolean>>(new Map())
  const tick = useCallback((ask: Ask, checked: boolean) => {
    assert(ask.ended_ms !== null, 'only an ended ask is ticked')
    const key = ask_key(ask)
    ticks_set((now) => new Map(now).set(key, checked))

    if (checked && ask.seq !== null) answer_seen(ask.board, ask.seq, ask.chat)

    void event_check(ask.board, ask.id, checked)
      .catch(() => false)
      .then((done) => {
        if (done) return

        ticks_set((now) => {
          const next = new Map(now)
          next.delete(key)
          return next
        })
      })
  }, [])

  // The asks as the person ticked them here. Whether one may be unticked: only a tick of this
  // page's, so a slip of the finger is undone; what the Mac counts done for another reason stays.
  const ticked = useCallback(
    (asks: readonly Ask[]): Ask[] =>
      asks.map((ask) => {
        const checked = ticks.get(ask_key(ask))

        if (checked === undefined || ask.state === 'working' || ask.state === 'attention') {
          return ask
        }

        const state: AskState = checked ? 'done' : 'check'
        return state === ask.state ? ask : { ...ask, state }
      }),
    [ticks],
  )
  const untickable = useCallback((ask: Ask) => ticks.get(ask_key(ask)) === true, [ticks])
  return { tick, ticked, untickable }
}

// The ask an agent at work has in hand: the one sent when it says, on its board (a request
// read before requests named who took them has nobody's name), else its newest still open.
export function agent_ask(agent: AgentNow, asks: readonly Ask[]): Ask | null {
  const open = asks.filter((ask) => ask.board === agent.board && ask.ended_ms === null)
  const held = open.find((ask) => ask.at_ms === agent.since_ms)
  return held ?? open.find((ask) => ask.who === agent.name) ?? null
}

// An ask's request in its board's chat, as a sheet reads it while open: undefined when the
// board answered a held question with nothing new (items null), which keeps what is shown;
// null when the request is not there. Taking nothing new for gone blanked the open sheet.
export function ask_item_read(chat: ChatResponse, id: string): ChatItem | null | undefined {
  if (chat.items === null) return undefined

  return chat.items.find((one) => one.id === id) ?? null
}
