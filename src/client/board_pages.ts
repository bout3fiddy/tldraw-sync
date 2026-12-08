// A board is a pad of pages. One is drawn on at a time; the rest wait underneath, as they were.
// Turning the page puts a blank one on top, and nothing is erased. Which page is in front is
// each device's own: the iPad can turn to a new page while the phone stays where it was. The
// pages themselves, and what is on them, are the board's, and every screen sees them change.
//
// Here is only what a list of pages is, as plain data: their order, their numbers, the day
// each was started, and where a device opens. The page record is tldraw's own.

import { assert } from '../shared/assert'

export type PageLike = {
  readonly id: string
  readonly index: string
  readonly meta?: Readonly<Record<string, unknown>>
}

export type PageListed = {
  readonly id: string
  readonly number: number
  readonly started_ms: number | null
}

// tldraw's own limit: a board holds no more pages than its editor will make.
export const pages_max = 40

export const page_key = (session: string) => `tldraw-sync.page.${session}`

// Oldest first, as the pages were put on the pad. Numbered from one in that order.
export function pages_listed(pages: readonly PageLike[], board_started_ms: number | null) {
  const sorted = [...pages].sort((a, b) =>
    a.index < b.index ? -1 : a.index > b.index ? 1 : a.id < b.id ? -1 : 1,
  )
  return sorted.map((page, n): PageListed => {
    const started = page.meta?.['started_ms']
    const own = typeof started === 'number' && Number.isFinite(started) ? started : null
    // The board's first page was there when the board was made, before pages had a day.
    return {
      id: page.id,
      number: n + 1,
      started_ms: own ?? (n === 0 ? board_started_ms : null),
    }
  })
}

// Where a device opens a board: the page it was last on, or, never having been here, the
// newest. A page kept here that has since gone is as if none was kept.
export function page_opening(listed: readonly PageListed[], kept: string | null): string {
  assert(listed.length > 0, 'a board always has a page')
  return listed.some((page) => page.id === kept) ? kept! : listed.at(-1)!.id
}

const day_ms = 24 * 60 * 60 * 1000

function day_start(ms: number) {
  const day = new Date(ms)
  day.setHours(0, 0, 0, 0)
  return day.getTime()
}

// The day a page was started, as a person says it: today, yesterday, a weekday this week, or
// a date. `long` adds the weekday to a date, where a row has room for it.
export function page_day(started_ms: number | null, now_ms: number, long = false): string | null {
  if (started_ms === null) return null

  const days = Math.round((day_start(now_ms) - day_start(started_ms)) / day_ms)

  if (days === 0) return 'Today'

  if (days === 1) return 'Yesterday'

  const date = new Date(started_ms)

  if (days > 1 && days < 7) return date.toLocaleDateString(undefined, { weekday: 'long' })

  const year = new Date(now_ms).getFullYear() === date.getFullYear() ? undefined : 'numeric'
  return date.toLocaleDateString(undefined, {
    weekday: long ? 'long' : undefined,
    day: 'numeric',
    month: 'short',
    year,
  })
}
