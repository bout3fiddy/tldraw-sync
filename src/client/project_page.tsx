// A project's page of work, laid out as Home is: what waits on the person across the project
// and who is at work there, side by side; then a line for each of its boards, with the boards of
// the projects inside it: its latest ask, its two weeks in bars and how many it had done this
// week. The busiest boards come first; the quiet fold into one line at the foot. On a phone the
// columns stand one under the other and a line leaves out its latest ask. Any ask opens as on
// Home.

import { useState } from 'react'
import type { AgentNow } from '../shared/board_agents_now'
import type { Ask } from '../shared/board_asks'
import { projects_within, type BoardProject } from '../shared/board_project'
import { board_label, type BoardSession } from '../shared/board_session'
import { AskSheet } from './ask_sheet'
import type { SessionsState } from './board_sessions'
import {
  agent_ask,
  ask_latest,
  asks_listed,
  asks_now,
  asks_who,
  boards_asks,
  boards_in,
  use_ticks,
  type BoardAsks,
} from './home_asks'
import { agents_shown, use_latest } from './home_latest'
import { opens } from './home_rows'
import { AgentCards, AskCards, ColumnHead, DayBars, Discs } from './home_work'
import { Fold } from './motion'
import { icon_back, icon_row_opens } from './icons'
import './home_page.css'
import { Button } from './button'
import { use_features } from './features_data'
import { TodoSheets } from './todo_sheet'
import { todos_for_project, TodoTabs, TodoView, use_todo_page } from './todo_view'

type Props = {
  // The project, or null when it is not listed, as when it was deleted.
  project: BoardProject | null
  sessions: SessionsState
  onChoose: (id: string) => void
  onHome: () => void
}

function ProjectBody(props: {
  project: BoardProject
  sessions: SessionsState
  latest: ReturnType<typeof use_latest>
  list: readonly BoardSession[]
  boards: readonly BoardSession[]
  asks: readonly Ask[]
  agents: readonly AgentNow[]
  todo: ReturnType<typeof use_todo_page>
  onOpen: (ask: Ask) => void
  onTick: (ask: Ask) => void
  onChoose: (id: string) => void
}) {
  const { project, sessions, latest, list, boards, asks, agents, todo } = props
  const { busy, quiet } = boards_asks(boards, asks, Date.now())
  const { check } = asks_now(asks)
  const days = new Map((latest?.days ?? []).map((one) => [one.board, one.days]))
  const onAgent = (agent: AgentNow) => {
    const ask = agent_ask(agent, asks)
    return ask === null ? props.onChoose(agent.board) : props.onOpen(ask)
  }
  return (
    <>
      <p className="work__sub">
        {boards.length === 1 ? '1 board' : `${boards.length} boards`}
        {agents.length > 0 &&
          `, ${agents.length} ${agents.length === 1 ? 'agent' : 'agents'} working`}
      </p>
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
          state={todo.snapshot.state}
          loaded={todo.snapshot.loaded}
          offline={todo.snapshot.offline}
          onRetry={todo.snapshot.retry}
          items={todo.items}
          show_project={false}
          empty_place={project.name}
          projects={sessions.projects}
          boards={list}
          selected_id={todo.selected?.id ?? null}
          onOpen={todo.open_item}
        />
      ) : (
        <>
          {latest !== null && (
            <ProjectNow
              {...{ check, agents, list, onAgent }}
              onOpen={props.onOpen}
              onTick={props.onTick}
            />
          )}
          {latest !== null && busy.length > 0 && (
            <Lines busy={busy} asks={asks} days={days} onChoose={props.onChoose} />
          )}
          {quiet.length > 0 && <Quiet boards={quiet} onChoose={props.onChoose} />}
        </>
      )}
    </>
  )
}

export function ProjectPage({ project, sessions, onChoose, onHome }: Props) {
  const latest = use_latest()
  const list = sessions.list ?? []
  const { tick, ticked, untickable } = use_ticks()
  const [open, open_set] = useState<Ask | null>(null)
  const boards = project === null ? [] : boards_in(project, list, sessions.projects)
  const ids = new Set(boards.map((one) => one.id))
  const project_ids =
    project === null ? new Set<string>() : projects_within(sessions.projects, project.id)
  const todo = use_todo_page(
    use_features()?.todos === true,
    (items) => todos_for_project(items, project_ids, ids),
    () => open_set(null),
  )
  const asks = ticked(asks_listed(latest?.asks ?? [], list)).filter((ask) => ids.has(ask.board))
  const agents = agents_shown(latest?.agents ?? [], latest?.entries ?? [], list).working.filter(
    (agent) => ids.has(agent.board),
  )
  return (
    <>
      <main className="home" aria-label={project?.name ?? 'Project'}>
        <header className="home__top">
          <Button
            kind="disc"
            className="settings__back"
            aria-label="Home"
            title="Home"
            onClick={onHome}
          >
            {icon_back}
          </Button>
          <h1 className="home__title">{project?.name ?? 'Project'}</h1>
        </header>
        {project === null ? (
          sessions.list !== null && <p className="home__none">This project is gone.</p>
        ) : (
          <ProjectBody
            {...{ project, sessions, latest, list, boards, asks, agents, todo, onChoose }}
            onOpen={open_set}
            onTick={(ask) => tick(ask, true)}
          />
        )}
      </main>
      <AskSheet
        {...{ ask: open, asks, list, untickable, onOpen: open_set, onTick: tick, onChoose }}
      />
      <TodoSheets
        enabled={todo.enabled && project !== null}
        selected={todo.selected}
        adding={todo.adding}
        default_project={project?.id ?? null}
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

type NowProps = {
  check: readonly Ask[]
  agents: readonly AgentNow[]
  list: readonly BoardSession[]
  onOpen: (ask: Ask) => void
  onAgent: (agent: AgentNow) => void
  onTick: (ask: Ask) => void
}

// What waits on the person across the project, each with its tick, and who is at work there,
// side by side as on Home; one under the other on a phone.
function ProjectNow({ check, agents, list, onOpen, onAgent, onTick }: NowProps) {
  return (
    <div className="work__now">
      <section className="work__column" aria-label="To check">
        <ColumnHead tone="check" count={check.length} />
        <AskCards
          asks={check}
          list={list}
          none="Nothing to check"
          onOpen={onOpen}
          onTick={onTick}
        />
      </section>
      <section className="work__column" aria-label="Working">
        <ColumnHead tone="working" count={agents.length} />
        <AgentCards agents={agents} list={list} none="Nobody at work" onOpen={onAgent} />
      </section>
    </div>
  )
}

type LinesProps = {
  busy: readonly BoardAsks[]
  asks: readonly Ask[]
  days: ReadonlyMap<string, readonly number[]>
  onChoose: (id: string) => void
}

// The busy boards, a line each under heads.
function Lines({ busy, asks, days, onChoose }: LinesProps) {
  return (
    <section className="work__boards" aria-label="Boards">
      <div className="work__line work__line-heads">
        <h3 className="work__column-head">Boards</h3>
        <span className="work__line-latest" aria-hidden="true">
          Latest ask
        </span>
        <span aria-hidden="true">Two weeks</span>
        <span aria-hidden="true">Done</span>
      </div>
      <ul className="work__lines">
        {busy.map((row) => (
          <li key={row.board.id}>
            <Line
              row={row}
              latest={ask_latest(asks, row.board.id)}
              days={days.get(row.board.id)}
              onChoose={onChoose}
            />
          </li>
        ))}
      </ul>
    </section>
  )
}

type LineProps = {
  row: BoardAsks
  latest: Ask | null

  // Its asks on each of the last two weeks' days, when the computer tells them.
  days: readonly number[] | undefined
  onChoose: (id: string) => void
}

// One board: who worked there and its name, which opens it; its latest ask, left out on a
// phone; its two weeks in bars; how many it had done this week.
function Line({ row, latest, days, onChoose }: LineProps) {
  const { board, working, check, done } = row
  return (
    <a className="work__line" {...opens(board.id, onChoose)}>
      <span className="work__board-name">
        <Discs names={asks_who([...working, ...check, ...done]).slice(0, 2)} />
        <span>{board_label(board)}</span>
      </span>
      <span className="work__line-latest">{latest?.title}</span>
      <span>{days !== undefined && <DayBars days={days} />}</span>
      <span className="work__line-done">
        {done.length}
        <span className="visually-hidden"> done this week</span>
      </span>
    </a>
  )
}

// The boards with nothing open and nothing done this week, folded into one line.
type QuietProps = { boards: readonly BoardSession[]; onChoose: (id: string) => void }

function Quiet({ boards, onChoose }: QuietProps) {
  const [open, open_set] = useState(false)
  return (
    <div className="work__quiet">
      <Button
        kind="quiet"
        className="work__more"
        aria-expanded={open}
        onClick={() => open_set(!open)}
      >
        <span className="home__fold" data-open={open || undefined} aria-hidden="true">
          {icon_row_opens}
        </span>
        {boards.length === 1 ? '1 quiet board' : `${boards.length} quiet boards`}
      </Button>
      <Fold open={open}>
        <ul className="work__projects">
          {boards.map((board) => (
            <li key={board.id}>
              <a className="work__project" {...opens(board.id, onChoose)}>
                <span className="work__project-name">{board_label(board)}</span>
                <span className="work__chevron" aria-hidden="true">
                  {icon_row_opens}
                </span>
              </a>
            </li>
          ))}
        </ul>
      </Fold>
    </div>
  )
}
