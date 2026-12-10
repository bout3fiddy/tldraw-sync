// Home: where the pen opens, on no board. The boards touched last, each with what it is about,
// to carry on with; then the latest answers of every board, newest first, the ones this device
// has not read marked. Beside the list of boards on a wide screen; on a narrow one the list
// follows under it, so Home and the boards are one page.

import { useContext } from 'react'
import { assert } from '../shared/assert'
import { about_words, pages_words, type BoardAbout } from '../shared/board_about'
import type { AgentNow } from '../shared/board_agents_now'
import type { LatestEntry } from '../shared/board_latest'
import { board_label, type BoardSession } from '../shared/board_session'
import type { SessionsState } from './board_sessions'
import {
  ago_words,
  agents_shown,
  agents_waiting,
  board_told,
  carry_on,
  entry_unread,
  latest_shown,
  place_words,
  use_latest,
  type AgentFinished,
} from './home_latest'
import { HomeAgents, HomeTabs, use_home_tab } from './home_agents'
import { RailSlotContext } from './home_place'
import { opens, who_color } from './home_rows'
import { icon_done, icon_settings } from './icons'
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
  const agents = agents_shown(latest?.agents ?? [], latest?.entries ?? [], list)
  const at_work = [...agents.attention, ...agents.working]
  const [tab, tab_set] = use_home_tab()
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
                told={board_told(latest!, board.id)}
                at_work={at_work.filter((agent) => agent.board === board.id)}
                finished={agents.finished.filter(({ agent }) => agent.board === board.id)}
                working={sessions.working.includes(board.id)}
                ago={ago_words(touched.get(board.id) ?? board.created_at_ms, now_ms)}
                onChoose={onChoose}
              />
            ))}
          </ul>
        </section>
      )}
      {latest !== null && (
        <section className="home__part" aria-label={tab === 'agents' ? 'Agents' : 'Latest'}>
          <HomeTabs tab={tab} waiting={agents_waiting(agents)} onTab={tab_set} />
          {tab === 'agents' && <HomeAgents shown={agents} list={list} onChoose={onChoose} />}
          {tab === 'latest' && (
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
          )}
        </section>
      )}
      <div className="home__boards" ref={slot} />
    </main>
  )
}

type CardProps = {
  board: BoardSession
  told: BoardAbout
  at_work: readonly AgentNow[]
  finished: readonly AgentFinished[]
  working: boolean
  ago: string
  onChoose: (id: string) => void
}

// Who is at work on a board, by name when it is one agent.
function work_words(at_work: readonly AgentNow[]): string {
  if (at_work.length === 0) return 'Working now'
  if (at_work.length > 1) return `${at_work.length} working`

  const [one] = at_work
  return one!.state === 'asks' ? `${one!.name} needs attention` : `${one!.name} is working`
}

// Who finished on a board and waits to be read, by name when it is one agent.
function finished_words(finished: readonly AgentFinished[]): string {
  assert(finished.length > 0, 'someone finished')
  const [one] = finished
  return finished.length === 1 ? `${one!.agent.name} finished` : `${finished.length} finished`
}

// One board to carry on with: its name and what it is about, in the words its agents keep,
// and no picture of its drawing, which small said nothing and looked busy. Beneath, who is at
// work on it now, or else who finished there, or else when it was last touched, and how many
// pages it has.
function BoardCard({ board, told, at_work, finished, working, ago, onChoose }: CardProps) {
  const busy = working || at_work.length > 0
  const done = !busy && finished.length > 0
  return (
    <li className="home__card">
      <a className="home__card-link" {...opens(board.id, onChoose)}>
        <span className="home__card-name">{board_label(board)}</span>
        <span className="home__card-about">{about_words(told)}</span>
        <span className="home__card-foot">
          <span
            className="home__card-meta"
            data-working={busy || undefined}
            data-finished={done || undefined}
          >
            {done && icon_done}
            {busy ? work_words(at_work) : done ? finished_words(finished) : ago}
          </span>
          <span className="home__card-pages">{pages_words(told.pages)}</span>
        </span>
      </a>
    </li>
  )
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
          <span className="home__place">{place_words(board, entry.page_name)}</span>
        </span>
        <span className="home__when">{ago}</span>
        <span className="home__unread" data-unread={unread || undefined}>
          {unread && <span className="visually-hidden">Not read</span>}
        </span>
      </a>
    </li>
  )
}
