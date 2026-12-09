// What Home shows of every board at once: the latest answers anywhere, and the boards touched
// last. The Mac is asked on an interval, one request at a time, as the list of boards is; a
// hidden page does not ask. Which answers are unread stays this device's own knowledge, read
// from the marks its chats keep.

import { useEffect, useState } from 'react'
import { assert } from '../shared/assert'
import { agents_now_valid, type AgentNow } from '../shared/board_agents_now'
import {
  latest_valid,
  path_latest,
  type Latest,
  type LatestEntry,
} from '../shared/board_latest'
import type { BoardSession } from '../shared/board_session'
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

// The agents of boards still listed, as Home shows them: the busy, and the idle apart.
export function agents_shown(agents: readonly AgentNow[], list: readonly BoardSession[]) {
  const listed = new Set(list.map((one) => one.id))
  const here = agents.filter((agent) => listed.has(agent.board))
  const busy = here.filter((agent) => agent.state !== 'idle')
  const idle = here.filter((agent) => agent.state === 'idle')
  assert(busy.length + idle.length === here.length, 'an agent is busy or idle')
  return { busy, idle }
}

// How many are at work and how many ask, in as few words as say it.
export function agents_count_words(busy: readonly AgentNow[]): string {
  const asking = busy.filter((agent) => agent.state === 'asks').length
  const working = busy.length - asking
  const parts = [working > 0 ? `${working} working` : '', asking > 0 ? `${asking} asks you` : '']
  return parts.filter((part) => part !== '').join(' · ')
}

// The idle in one line: the first two by name, and how many more.
export function idle_words(idle: readonly AgentNow[]): string {
  assert(idle.length > 0, 'someone is idle')
  const names = idle.slice(0, 2).map((agent) => agent.name)
  const more = idle.length - names.length

  if (more > 0) return `${names.join(', ')} and ${more} more are idle`

  return idle.length === 1 ? `${names[0]} is idle` : `${names.join(' and ')} are idle`
}
