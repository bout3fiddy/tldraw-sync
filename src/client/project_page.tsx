// A project's page of work: a row for each of its boards, with the boards of the projects
// inside it, and each board's asks by where they stand: at work, to check, and a square for
// each done this week. The busiest boards come first; the quiet fold into one line at the foot.
// Any ask opens to how it went, as on Home.

import { useState } from 'react'
import type { Ask } from '../shared/board_asks'
import type { BoardProject } from '../shared/board_project'
import { board_label, type BoardSession } from '../shared/board_session'
import { AskSheet } from './ask_sheet'
import type { SessionsState } from './board_sessions'
import {
  asks_listed,
  asks_who,
  boards_asks,
  boards_in,
  use_ticks,
  type BoardAsks,
} from './home_asks'
import { use_latest } from './home_latest'
import { opens } from './home_rows'
import { AskCards, AskSquares, ColumnHead, DayBars, Discs, lane_squares_max } from './home_work'
import { Fold } from './motion'
import { icon_back, icon_row_opens } from './icons'
import './home_page.css'

type Props = {
  // The project, or null when it is not listed, as when it was deleted.
  project: BoardProject | null
  sessions: SessionsState
  onChoose: (id: string) => void
  onHome: () => void
}

export function ProjectPage({ project, sessions, onChoose, onHome }: Props) {
  const latest = use_latest()
  const list = sessions.list ?? []
  const { tick, ticked, untickable } = use_ticks()
  const [open, open_set] = useState<Ask | null>(null)
  const boards = project === null ? [] : boards_in(project, list, sessions.projects)
  const ids = new Set(boards.map((one) => one.id))
  const asks = ticked(asks_listed(latest?.asks ?? [], list)).filter((ask) => ids.has(ask.board))
  const { busy, quiet } = boards_asks(boards, asks, Date.now())
  const working = asks_who(asks.filter((ask) => ask.state === 'working')).length
  const days = new Map((latest?.days ?? []).map((one) => [one.board, one.days]))
  const rows = { list, onOpen: open_set, onTick: (ask: Ask) => tick(ask, true), onChoose }
  return (
    <>
      <main className="home" aria-label={project?.name ?? 'Project'}>
        <header className="home__top">
          <button
            type="button"
            className="settings__back"
            aria-label="Home"
            title="Home"
            onClick={onHome}
          >
            {icon_back}
          </button>
          <h1 className="home__title">{project?.name ?? 'Project'}</h1>
        </header>
        {project === null ? (
          sessions.list !== null && <p className="home__none">This project is gone.</p>
        ) : (
          <>
            <p className="work__sub">
              {boards.length === 1 ? '1 board' : `${boards.length} boards`}
              {working > 0 && `, ${working} ${working === 1 ? 'agent' : 'agents'} working`}
            </p>
            {latest !== null && busy.length > 0 && (
              <div className="work__lanes" role="table" aria-label="Boards and their asks">
                <div className="work__lane work__lane-heads" role="row">
                  <span role="columnheader" />
                  <span role="columnheader">
                    <ColumnHead tone="working" count={null} />
                  </span>
                  <span role="columnheader">
                    <ColumnHead tone="check" count={null} />
                  </span>
                  <span role="columnheader" className="work__column-head">
                    Done this week
                  </span>
                </div>
                {busy.map((row) => (
                  <Lane key={row.board.id} row={row} days={days.get(row.board.id)} {...rows} />
                ))}
              </div>
            )}
            {quiet.length > 0 && <Quiet boards={quiet} onChoose={onChoose} />}
          </>
        )}
      </main>
      <AskSheet
        ask={open}
        asks={asks}
        list={list}
        untickable={untickable}
        onOpen={open_set}
        onTick={tick}
        onChoose={onChoose}
      />
    </>
  )
}

type LaneProps = {
  row: BoardAsks

  // Its asks on each of the last two weeks' days, when the computer tells them.
  days: readonly number[] | undefined
  list: readonly BoardSession[]
  onOpen: (ask: Ask) => void
  onTick: (ask: Ask) => void
  onChoose: (id: string) => void
}

// One board: who works there and its name, which opens it, and its two weeks in bars; its asks
// at work and to check; a square for each done this week, and how many.
function Lane({ row, days, list, onOpen, onTick, onChoose }: LaneProps) {
  const { board, working, check, done } = row
  return (
    <div className="work__lane" role="row">
      <a className="work__board" role="rowheader" {...opens(board.id, onChoose)}>
        <span className="work__board-name">
          <Discs names={asks_who([...working, ...check, ...done]).slice(0, 2)} />
          <span>{board_label(board)}</span>
        </span>
        {days !== undefined && <DayBars days={days} />}
      </a>
      <div role="cell" data-label="Working">
        {working.length > 0 && (
          <AskCards asks={working} list={list} none="" onOpen={onOpen} onTick={null} />
        )}
      </div>
      <div role="cell" data-label="To check">
        {check.length > 0 && (
          <AskCards asks={check} list={list} none="" onOpen={onOpen} onTick={onTick} />
        )}
      </div>
      <div role="cell" className="work__done">
        {done.length > 0 && (
          <>
            <AskSquares asks={done} max={lane_squares_max} />
            <span>{done.length}</span>
          </>
        )}
      </div>
    </div>
  )
}

// The boards with nothing open and nothing done this week, folded into one line.
type QuietProps = { boards: readonly BoardSession[]; onChoose: (id: string) => void }

function Quiet({ boards, onChoose }: QuietProps) {
  const [open, open_set] = useState(false)
  return (
    <div className="work__quiet">
      <button
        type="button"
        className="work__more"
        aria-expanded={open}
        onClick={() => open_set(!open)}
      >
        <span className="home__fold" data-open={open || undefined} aria-hidden="true">
          {icon_row_opens}
        </span>
        {boards.length === 1 ? '1 quiet board' : `${boards.length} quiet boards`}
      </button>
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
