// Home: where the pen opens, on no board. The boards touched last, each as it was left, to
// carry on with; then the latest answers of every board, newest first, the ones this device
// has not read marked. Beside the list of boards on a wide screen; on a narrow one the list
// follows under it, so Home and the boards are one page.

import { useContext, useEffect, useState } from 'react'
import type { LatestEntry } from '../shared/board_latest'
import {
  board_draw_path,
  board_label,
  board_query,
  type BoardSession,
} from '../shared/board_session'
import { path_stage_preview } from '../shared/constants'
import { agent_colors } from './agent_color'
import type { SessionsState } from './board_sessions'
import { ago_words, carry_on, entry_unread, latest_shown, use_latest } from './home_latest'
import { RailSlotContext } from './home_place'
import { icon_settings } from './icons'
import { page_write } from './page_generation'
import './home_page.css'

type Props = {
  sessions: SessionsState
  onChoose: (id: string) => void
  onSettings: (to: 'settings') => void
}

export function HomePage({ sessions, onChoose, onSettings }: Props) {
  const latest = use_latest()
  const slot = useContext(RailSlotContext)
  const list = sessions.list ?? []
  const boards = latest === null ? [] : carry_on(latest, list)
  const entries = latest === null ? [] : latest_shown(latest, list)
  const touched = new Map(latest?.boards.map(({ id, at_ms }) => [id, at_ms]))
  const now_ms = Date.now()
  return (
    <main className="home" aria-label="Home">
      <header className="home__top">
        <h1 className="home__title">Home</h1>
        <button
          type="button"
          className="home__settings"
          aria-label="Settings"
          title="Settings"
          onClick={() => onSettings('settings')}
        >
          {icon_settings}
        </button>
      </header>
      {boards.length > 0 && (
        <section className="home__part" aria-label="Carry on">
          <h2 className="home__head">Carry on</h2>
          <ul className="home__cards">
            {boards.map((board) => (
              <BoardCard
                key={board.id}
                board={board}
                working={sessions.working.includes(board.id)}
                ago={ago_words(touched.get(board.id) ?? board.created_at_ms, now_ms)}
                onChoose={onChoose}
              />
            ))}
          </ul>
        </section>
      )}
      {entries.length > 0 && (
        <section className="home__part" aria-label="Latest">
          <h2 className="home__head">Latest</h2>
          <ul className="home__latest">
            {entries.map((entry) => (
              <LatestRow
                key={`${entry.board} ${entry.seq}`}
                entry={entry}
                board={list.find((one) => one.id === entry.board)}
                ago={ago_words(entry.at_ms, now_ms)}
                onChoose={onChoose}
              />
            ))}
          </ul>
        </section>
      )}
      <div className="home__boards" ref={slot} />
    </main>
  )
}

// A plain click opens the board here; a modifier click, in a tab of its own, as in the list.
function opens(id: string, onChoose: (id: string) => void) {
  return {
    href: board_draw_path(id),
    draggable: false,
    onClick: (event: React.MouseEvent) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return

      if (event.altKey) return

      event.preventDefault()
      onChoose(id)
    },
  }
}

type CardProps = {
  board: BoardSession
  working: boolean
  ago: string
  onChoose: (id: string) => void
}

// One board to carry on with: its drawing as it was left, its name, and whether an agent is
// at work on it now, or else when it was last touched.
function BoardCard({ board, working, ago, onChoose }: CardProps) {
  const shot = use_board_shot(board.id)
  return (
    <li className="home__card">
      <a className="home__card-link" {...opens(board.id, onChoose)}>
        <span className="home__shot" data-blank={shot === null || undefined}>
          {shot !== null && <img src={shot} alt="" draggable={false} />}
        </span>
        <span className="home__card-name">{board_label(board)}</span>
        {working ? (
          <span className="home__card-meta" data-working="true">
            Working now
          </span>
        ) : (
          <span className="home__card-meta">{ago}</span>
        )}
      </a>
    </li>
  )
}

// The board's picture at rest, the same one its page shows while it opens; none for a board
// with nothing drawn, or while the Mac does not give one.
function use_board_shot(session: string): string | null {
  const [url, url_set] = useState<string | null>(null)
  useEffect(() => {
    const abort = new AbortController()
    let made = ''
    const read = async () => {
      const address = `${path_stage_preview}?${board_query(session)}`
      const response = await page_write(address, { cache: 'no-store', signal: abort.signal })

      if (!response.ok || response.status === 204) return

      const image = await response.blob()

      if (abort.signal.aborted || image.type !== 'image/png') return

      made = URL.createObjectURL(image)
      url_set(made)
    }
    void read().catch(() => {
      // No picture is no fault: the card shows the board's name on blank paper.
    })
    return () => {
      abort.abort()

      if (made !== '') URL.revokeObjectURL(made)
    }
  }, [session])
  return url
}

type RowProps = {
  entry: LatestEntry
  board: BoardSession | undefined
  ago: string
  onChoose: (id: string) => void
}

// One answer: who gave it and how it begins, then the board and page it is on, when, and a
// dot while this device has not read it.
function LatestRow({ entry, board, ago, onChoose }: RowProps) {
  const unread = entry_unread(entry)
  const place = [board === undefined ? null : board_label(board), entry.page_name]
  return (
    <li className="home__row">
      <a className="home__row-link" {...opens(entry.board, onChoose)}>
        <span className="home__disc" style={{ background: who_color(entry.who) }} aria-hidden>
          {(entry.who ?? '·').slice(0, 1).toUpperCase()}
        </span>
        <span className="home__said">
          <span className="home__words">
            {entry.who !== null && <b>{entry.who}</b>} {entry.text}
          </span>
          <span className="home__place">{place.filter((part) => part !== null).join(' · ')}</span>
        </span>
        <span className="home__when">{ago}</span>
        <span className="home__unread" data-unread={unread || undefined}>
          {unread && <span className="visually-hidden">Not read</span>}
        </span>
      </a>
    </li>
  )
}

// An agent's colour here, where boards meet: by its name alone, since on each board its colour
// goes by the order its agents joined, which no two boards share.
function who_color(who: string | null): string {
  let sum = 0

  for (const letter of who ?? '') sum = (sum * 31 + letter.charCodeAt(0)) % 997

  return agent_colors[sum % agent_colors.length]!
}
