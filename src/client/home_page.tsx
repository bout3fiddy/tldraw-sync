// Home: where the pen opens, on no board. Now, what is at work and what waits on the person
// across every board; then the boards touched last, each with what it is about, to carry on
// with; then each project, its week drawn as squares to scale. Any ask opens to where it stands.
// Beside the list of boards on a wide screen; on a narrow one the list follows under it, so Home
// and the boards are one page.

import { useContext, useState } from 'react'
import { assert } from '../shared/assert'
import { about_words, pages_words, type BoardAbout } from '../shared/board_about'
import type { AgentNow } from '../shared/board_agents_now'
import type { Ask } from '../shared/board_asks'
import { board_label, type BoardSession } from '../shared/board_session'
import { AskSheet } from './ask_sheet'
import type { SessionsState } from './board_sessions'
import { agent_ask, asks_listed, project_rows, use_ticks } from './home_asks'
import {
  ago_words,
  agents_shown,
  board_told,
  carry_on,
  use_latest,
  type AgentFinished,
} from './home_latest'
import { RailSlotContext, type Place } from './home_place'
import { opens } from './home_rows'
import { NowPart, ProjectsPart } from './home_work'
import { icon_done, icon_packs, icon_settings } from './icons'
import './home_page.css'
import { use_features } from './features_data'
import { use_follow_reads_tick } from './follow_client'
import { use_update_waiting } from './update_data'
import { Button } from './button'
import { TodoSheets } from './todo_sheet'
import { TodoTabs, TodoView, use_todo_page } from './todo_view'

type Props = {
  sessions: SessionsState
  onChoose: (id: string) => void
  onGo: (to: Place) => void
}

function HomeOverview(props: {
  latest: ReturnType<typeof use_latest>
  list: readonly BoardSession[]
  boards: readonly BoardSession[]
  agents: ReturnType<typeof agents_shown>
  asks: readonly Ask[]
  rows: ReturnType<typeof project_rows>
  touched: Map<string, number>
  working: readonly string[]
  onOpen: (ask: Ask) => void
  onTick: (ask: Ask) => void
  onChoose: (id: string) => void
  onGo: (to: Place) => void
}) {
  const { latest, list, boards, agents, asks, rows, touched, working } = props
  const at_work = [...agents.attention, ...agents.working]
  const now_ms = Date.now()
  return (
    <>
      {latest !== null && (
        <NowPart
          asks={asks}
          agents={agents.working}
          list={list}
          onOpen={props.onOpen}
          onAgent={(agent) => {
            const ask = agent_ask(agent, asks)
            return ask === null ? props.onChoose(agent.board) : props.onOpen(ask)
          }}
          onTick={props.onTick}
        />
      )}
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
                working={working.includes(board.id)}
                ago={ago_words(touched.get(board.id) ?? board.created_at_ms, now_ms)}
                onChoose={props.onChoose}
              />
            ))}
          </ul>
        </section>
      )}
      {latest !== null && (
        <ProjectsPart rows={rows} touched={touched} now_ms={now_ms} onGo={props.onGo} />
      )}
    </>
  )
}

export function HomePage({ sessions, onChoose, onGo }: Props) {
  const latest = use_latest()
  use_follow_reads_tick()
  const slot = useContext(RailSlotContext)
  const list = sessions.list ?? []
  const boards = latest === null ? [] : carry_on(latest, list)
  const agents = agents_shown(latest?.agents ?? [], latest?.entries ?? [], list)
  const { tick, ticked, untickable } = use_ticks()
  const asks = ticked(asks_listed(latest?.asks ?? [], list))
  const [open, open_set] = useState<Ask | null>(null)
  const todo = use_todo_page(use_features()?.todos === true, (items) => items, () => open_set(null))
  const rows = project_rows(asks, list, sessions.projects, sessions.arranged)
  const touched = new Map(latest?.boards.map(({ id, at_ms }) => [id, at_ms]))
  const overview = { latest, list, boards, agents, asks, rows, touched, working: sessions.working }
  return (
    <>
      <main className="home" aria-label="Home">
        <HomeTop onGo={onGo} />
        {todo.enabled && (
          <TodoTabs
            tab={todo.tab}
            count={todo.open_count}
            onTab={todo.set_tab}
            onNew={todo.open_new}
          />
        )}
        {todo.tab === 'todo' ? (
          <TodoView
            {...todo.snapshot}
            onRetry={todo.snapshot.retry}
            items={todo.items}
            show_project={true}
            empty_place={null}
            projects={sessions.projects}
            boards={list}
            selected_id={todo.selected?.id ?? null}
            onOpen={todo.open_item}
          />
        ) : (
          <HomeOverview
            {...overview}
            onOpen={open_set}
            onTick={(ask) => tick(ask, true)}
            onChoose={onChoose}
            onGo={onGo}
          />
        )}
        <div className="home__boards" ref={slot} />
      </main>
      <AskSheet
        {...{ ask: open, asks, list, untickable, onOpen: open_set, onTick: tick, onChoose }}
      />
      <TodoSheets
        enabled={todo.enabled}
        selected={todo.selected}
        adding={todo.adding}
        default_project={null}
        projects={sessions.projects}
        boards={list}
        muted_boards={todo.snapshot.state?.muted_boards ?? []}
        onCloseDetail={todo.close_detail}
        onCloseNew={todo.close_new}
        onChooseBoard={onChoose}
      />
    </>
  )
}

function HomeTop({ onGo }: { onGo: (to: Place) => void }) {
  const waits = use_update_waiting()
  const flags = use_features()
  return (
    <header className="home__top">
      <h1 className="home__title">Home</h1>
      {flags?.packs === true && (
        <Button
          kind="disc"
          className="home__settings"
          aria-label="Packs"
          title="Packs"
          onClick={() => onGo('packs')}
        >
          {icon_packs}
        </Button>
      )}
      <Button
        kind="disc"
        className="home__settings"
        aria-label={waits ? 'Settings, an update is out' : 'Settings'}
        title="Settings"
        onClick={() => onGo('settings')}
      >
        {icon_settings}
        {waits && <span className="update-dot" aria-hidden="true" />}
      </Button>
    </header>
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
            <span>{busy ? work_words(at_work) : done ? finished_words(finished) : ago}</span>
          </span>
          <span className="home__card-pages">{pages_words(told.pages)}</span>
        </span>
      </a>
    </li>
  )
}
