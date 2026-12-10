// What Home shows of every board at once: the latest answers anywhere, and the boards touched
// last. The Mac is asked on an interval, one request at a time, as the list of boards is; a
// hidden page does not ask. Which answers are unread stays this device's own knowledge, read
// from the marks its chats keep.

import { useEffect, useState } from 'react'
import { assert } from '../shared/assert'
import { agents_now_valid, type AgentNow } from '../shared/board_agents_now'
import { initial_member } from '../shared/board_member'
import {
  latest_valid,
  path_latest,
  type Latest,
  type LatestEntry,
} from '../shared/board_latest'
import { board_label, type BoardSession } from '../shared/board_session'
import { board_sessions_poll_interval_ms } from '../shared/constants'
import { about_none, about_valid, type BoardAbout } from '../shared/board_about'
import { news_unread } from './chat_lanes'
import { reads_stored } from './chat_state'

export const carry_on_max = 3
export const latest_shown_max = 8
const request_timeout_ms = 5000
const minute_ms = 60_000
const hour_ms = 60 * minute_ms
const day_ms = 24 * hour_ms

// Null until the first answer; after that, the last one that came whole.
export function use_latest(): HomeNews | null {
  const [latest, latest_set] = useState<HomeNews | null>(null)
  useEffect(() => {
    let stopped = false
    let timer = 0
    let shown = ''

    const poll = async (): Promise<void> => {
      const text = window.document.hidden && shown !== '' ? null : await latest_get()

      if (!stopped && text !== null && text !== shown) {
        const read = latest_parse(text)

        if (read !== null) {
          shown = text
          latest_set(read)
        }
      }

      if (!stopped) timer = window.setTimeout(() => void poll(), board_sessions_poll_interval_ms)
    }
    void poll()
    return () => {
      stopped = true
      window.clearTimeout(timer)
    }
  }, [])
  return latest
}

async function latest_get(): Promise<string | null> {
  try {
    const signal = AbortSignal.timeout(request_timeout_ms)
    const response = await fetch(path_latest, { cache: 'no-store', signal })
    return response.ok ? await response.text() : null
  } catch {
    return null
  }
}

// The latest answers, and with them what each agent is doing now. A Mac that tells of no
// agents, an older one, has none to show.
export type HomeNews = Latest & { readonly agents: readonly AgentNow[] }

export function latest_parse(text: string): HomeNews | null {
  try {
    const value: unknown = JSON.parse(text)

    if (!latest_valid(value)) return null

    const { agents } = value as { agents?: unknown }
    return { ...value, agents: agents_now_valid(agents) ? agents : [] }
  } catch {
    return null
  }
}

// The boards to carry on with: those touched last that are still listed, a few.
export function carry_on(latest: Latest, list: readonly BoardSession[]): BoardSession[] {
  const boards = latest.boards.flatMap(({ id }) => list.filter((one) => one.id === id))
  assert(boards.length <= list.length, 'only listed boards are carried on with')
  return boards.slice(0, carry_on_max)
}

// What a board is about, as the Mac told it with the board; nothing from an older Mac.
export function board_told(latest: Latest, id: string): BoardAbout {
  const { told } = (latest.boards.find((one) => one.id === id) ?? {}) as { told?: unknown }
  return about_valid(told) ? told : about_none
}

// The answers Home lists: the newest, of boards still listed.
export function latest_shown(latest: Latest, list: readonly BoardSession[]): LatestEntry[] {
  const listed = new Set(list.map((one) => one.id))
  const entries = latest.entries.filter((entry) => listed.has(entry.board))
  assert(entries.length <= latest.entries.length, 'no answer is made up')
  return entries.slice(0, latest_shown_max)
}

// Whether this device has yet to see an answer, by the marks its chats keep: the same rule
// the list of boards counts by.
export function entry_unread(entry: LatestEntry): boolean {
  return news_unread([[entry.seq, entry.chat]], reads_stored(entry.board)) > 0
}

// How long ago, in as few words as say it: minutes, hours, then the day.
export function ago_words(at_ms: number, now_ms: number): string {
  assert(Number.isFinite(at_ms) && Number.isFinite(now_ms), 'times are numbers')
  const passed = Math.max(0, now_ms - at_ms)

  if (passed < minute_ms) return 'now'
  if (passed < hour_ms) return `${Math.floor(passed / minute_ms)} min`
  if (passed < day_ms) return `${Math.floor(passed / hour_ms)} h`
  if (passed < 2 * day_ms) return 'yesterday'

  return new Date(at_ms).toLocaleDateString([], { day: 'numeric', month: 'short' })
}

// An agent that has finished: idle, with an answer of its that this device has not opened.
export type AgentFinished = { readonly agent: AgentNow; readonly answer: LatestEntry }

// The agents of boards still listed, as Home shows them: those that need the person's
// attention, those that finished, those at work, and the idle apart.
export type AgentsShown = {
  readonly attention: readonly AgentNow[]
  readonly finished: readonly AgentFinished[]
  readonly working: readonly AgentNow[]
  readonly idle: readonly AgentNow[]
}

// Whose an answer is: the agent it names, or, when it names none, the board's first agent's, as
// a request nobody claimed is read for what each agent is doing (board_agents_now.ts).
const answered_by = (entry: LatestEntry, agent: AgentNow) =>
  entry.who === null ? agent.id === initial_member.id : entry.who === agent.name

export function agents_shown(
  agents: readonly AgentNow[],
  entries: readonly LatestEntry[],
  list: readonly BoardSession[],
  unread: (entry: LatestEntry) => boolean = entry_unread,
): AgentsShown {
  const listed = new Set(list.map((one) => one.id))
  const here = agents.filter((agent) => listed.has(agent.board))
  const rest = here.filter((agent) => agent.state === 'idle')

  // The entries come newest first, so each agent's answer is its newest not yet opened.
  const answer = (agent: AgentNow) =>
    entries.find(
      (entry) => entry.board === agent.board && answered_by(entry, agent) && unread(entry),
    )
  const finished = rest
    .map((agent) => ({ agent, answer: answer(agent) }))
    .filter((one): one is AgentFinished => one.answer !== undefined)
    .sort((a, b) => b.answer.at_ms - a.answer.at_ms)
  const shown = {
    attention: here.filter((agent) => agent.state === 'asks'),
    finished,
    working: here.filter((agent) => agent.state === 'working'),
    idle: rest.filter((agent) => !finished.some((one) => one.agent === agent)),
  }
  const count = shown.attention.length + finished.length + shown.working.length
  assert(count + shown.idle.length === here.length, 'each agent is shown once')
  return shown
}

// How many wait on the person: those that need their attention, and those that finished.
export function agents_waiting(shown: AgentsShown): number {
  return shown.attention.length + shown.finished.length
}

// Where a row is: its board, and the page when one is named.
export function place_words(board: BoardSession | undefined, page_name: string | null): string {
  const parts = [board === undefined ? null : board_label(board), page_name]
  return parts.filter((part) => part !== null).join(', ')
}

// The idle in one line: the first two by name, and how many more.
export function idle_words(idle: readonly AgentNow[]): string {
  assert(idle.length > 0, 'someone is idle')
  const names = idle.slice(0, 2).map((agent) => agent.name)
  const more = idle.length - names.length

  if (more > 0) return `${names.join(', ')} and ${more} more are idle`

  return idle.length === 1 ? `${names[0]} is idle` : `${names.join(' and ')} are idle`
}
