// The person's asks on Home, as a tracker of work: Now, what is at work and what waits on them,
// a card each; and a row for each project, a square for each ask of the week, so how far each
// has come is seen at a glance. Its pieces are those of a project's page and of an ask opened
// too: a card, a square, the agents' discs.

import { useState, type ReactElement } from 'react'
import type { AgentNow } from '../shared/board_agents_now'
import type { Ask, AskState } from '../shared/board_asks'
import { board_label, type BoardSession } from '../shared/board_session'
import {
  asks_now,
  asks_squares,
  asks_who,
  done_count,
  now_shown_max,
  quiet_words,
  state_words,
  type ProjectRow,
} from './home_asks'
import type { Place } from './home_place'
import { StepWords } from './chat_message'
import { goes, who_color } from './home_rows'
import { Fold } from './motion'
import { icon_done, icon_row_opens, icon_tick } from './icons'
import './home_work.css'

// An agent's disc: its first letter on its colour. A request nobody has taken has none.
export function Disc({ who, small }: { who: string | null; small?: boolean }) {
  if (who === null) return null

  return (
    <span
      className="home__disc"
      data-small={small || undefined}
      style={{ background: who_color(who) }}
      aria-hidden="true"
    >
      {who.slice(0, 1).toUpperCase()}
    </span>
  )
}

// The agents who worked here, their discs overlapping, a few at most. With none, the place they
// would take is kept, so the rows' columns stay in line.
export function Discs({ names }: { names: readonly string[] }) {
  if (names.length === 0) return <span className="work__discs" aria-hidden="true" />

  return (
    <span className="work__discs" aria-hidden="true">
      {names.slice(0, 3).map((name) => (
        <Disc key={name} who={name} />
      ))}
    </span>
  )
}

type CardProps = {
  ask: Ask

  // Where it was asked; null in a board's own lane, which names it.
  board: BoardSession | undefined | null
  onOpen: (ask: Ask) => void
  onTick: ((ask: Ask) => void) | null
}

// One ask, as a card: what it is and where. One to check has a round to tick it checked.
export function AskCard({ ask, board, onOpen, onTick }: CardProps) {
  return (
    <li className="work__card" data-state={ask.state}>
      <button type="button" className="work__open" onClick={() => onOpen(ask)}>
        <span className="work__title">{ask.title}</span>
        {board !== null && (
          <span className="work__where">
            <Disc who={ask.who} small />
            <span>{board === undefined ? 'A board' : board_label(board)}</span>
            {ask.state === 'attention' && <b>{state_words.attention}</b>}
          </span>
        )}
      </button>
      {onTick !== null && ask.state === 'check' && (
        <button
          type="button"
          className="work__tick"
          aria-label={`Checked: ${ask.title}`}
          title="Checked"
          onClick={() => onTick(ask)}
        >
          {icon_tick}
        </button>
      )}
    </li>
  )
}

type CardsProps = {
  asks: readonly Ask[]
  list: readonly BoardSession[]
  none: string
  onOpen: (ask: Ask) => void
  onTick: ((ask: Ask) => void) | null

  // In a board's lane: chips, a title each, as the lane names the board.
  chips?: boolean
}

// Cards, a few, and the rest folded into one line that opens them.
export function AskCards({ asks, list, none, onOpen, onTick, chips }: CardsProps) {
  const card = (ask: Ask) => (
    <AskCard
      key={`${ask.board} ${ask.id}`}
      ask={ask}
      board={chips ? null : list.find((one) => one.id === ask.board)}
      onOpen={onOpen}
      onTick={chips ? null : onTick}
    />
  )

  if (asks.length === 0) return <p className="home__none">{none}</p>

  return <Folded cards={asks.map(card)} chips={chips} />
}

type AgentProps = {
  agent: AgentNow

  // Where it works; null in its board's own lane, which names it.
  board: BoardSession | undefined | null
  onOpen: (agent: AgentNow) => void
}

// An agent at work, as a card: who it is and where, and what it says it is doing, a command
// as code. In a board's lane, a chip: its disc and what it is doing.
export function AgentCard({ agent, board, onOpen }: AgentProps) {
  const doing = <StepWords text={agent.text === '' ? 'Starting' : agent.text} />
  return (
    <li className="work__card" data-state="working">
      <button type="button" className="work__open" onClick={() => onOpen(agent)}>
        {board === null ? (
          <span className="work__title work__agent">
            <Disc who={agent.name} small />
            <span>{doing}</span>
          </span>
        ) : (
          <>
            <span className="work__title work__agent">
              <Disc who={agent.name} small />
              <span>{agent.name}</span>
              <span className="work__agent-where">
                {board === undefined ? 'A board' : board_label(board)}
              </span>
            </span>
            <span className="work__where work__doing">
              <span>{doing}</span>
            </span>
          </>
        )}
      </button>
    </li>
  )
}

type AgentsProps = {
  agents: readonly AgentNow[]
  list: readonly BoardSession[]
  none: string
  onOpen: (agent: AgentNow) => void
  chips?: boolean
}

// The agents at work, a card each, a few, and the rest folded, as asks are.
export function AgentCards({ agents, list, none, onOpen, chips }: AgentsProps) {
  const card = (agent: AgentNow) => (
    <AgentCard
      key={`${agent.board} ${agent.id}`}
      agent={agent}
      board={chips ? null : list.find((one) => one.id === agent.board)}
      onOpen={onOpen}
    />
  )

  if (agents.length === 0) return <p className="home__none">{none}</p>

  return <Folded cards={agents.map(card)} chips={chips} />
}

// A few cards, and the rest folded into one line that opens them.
function Folded({ cards, chips }: { cards: readonly ReactElement[]; chips?: boolean }) {
  const [open, open_set] = useState(false)
  const more = cards.length - now_shown_max
  const shown = (some: readonly ReactElement[]) => (
    <ul className="work__cards" data-chips={chips || undefined}>
      {some}
    </ul>
  )
  return (
    <>
      {shown(cards.slice(0, now_shown_max))}
      {more > 0 && (
        <>
          <Fold open={open}>{shown(cards.slice(now_shown_max))}</Fold>
          <button
            type="button"
            className="work__more"
            aria-expanded={open}
            onClick={() => open_set(!open)}
          >
            <span className="home__fold" data-open={open || undefined} aria-hidden="true">
              {icon_row_opens}
            </span>
            {open ? 'Fewer' : `${more} more`}
          </button>
        </>
      )}
    </>
  )
}

// The head of a column: a dot for work going on, a tick for work to check, and how many.
export function ColumnHead({ tone, count }: { tone: 'working' | 'check'; count: number | null }) {
  return (
    <h3 className="work__column-head" data-tone={tone}>
      {tone === 'working' ? <span className="work__dot" aria-hidden="true" /> : icon_done}
      {tone === 'working' ? state_words.working : state_words.check}
      {count !== null && count > 0 && <span className="work__count">{count}</span>}
    </h3>
  )
}

type NowProps = {
  asks: readonly Ask[]

  // The agents at work now, on boards listed.
  agents: readonly AgentNow[]
  list: readonly BoardSession[]
  onOpen: (ask: Ask) => void
  onAgent: (agent: AgentNow) => void
  onTick: (ask: Ask) => void
}

// What is going on now, across every board: which agents are at work and on what, and the
// asks that wait on the person, the ones that need their attention first.
export function NowPart({ asks, agents, list, onOpen, onAgent, onTick }: NowProps) {
  const now = asks_now(asks)
  return (
    <section className="home__part" aria-label="Now">
      <h2 className="home__head">Now</h2>
      <div className="work__now">
        <div className="work__column">
          <ColumnHead tone="working" count={agents.length} />
          <AgentCards agents={agents} list={list} none="Nobody at work" onOpen={onAgent} />
        </div>
        <div className="work__column">
          <ColumnHead tone="check" count={now.check.length} />
          <AskCards
            asks={now.check}
            list={list}
            none="Nothing to check"
            onOpen={onOpen}
            onTick={onTick}
          />
        </div>
      </div>
    </section>
  )
}

// A project's row holds a line of this many squares; a board's lane, fewer.
const project_squares_max = 24
export const lane_squares_max = 10

// A square for each ask, in the order a bar fills: done, to check, needs attention, working.
export function AskSquares({ asks, max }: { asks: readonly Ask[]; max: number }) {
  const squares = asks_squares(asks, max)
  const counts = (['done', 'check', 'attention', 'working'] as const)
    .map((state) => [state, asks.filter((ask) => ask.state === state).length] as const)
    .filter(([, count]) => count > 0)
  return (
    <span
      className="work__squares"
      role="img"
      aria-label={counts.map(([state, count]) => `${count} ${state_words[state]}`).join(', ')}
    >
      {squares.map((state, at) => (
        <span key={at} className="work__square" data-state={state} />
      ))}
    </span>
  )
}

// Two weeks of a board's asks, a bar a day, today last: a taller bar is a busier day, and a day
// with none a dash.
// Heights are shares of the bars' own height, which is less on a phone.
const bar_share_min = 22

export function DayBars({ days }: { days: readonly number[] }) {
  const most = Math.max(1, ...days)
  const total = days.reduce((sum, n) => sum + n, 0)
  const height = (n: number) => `${Math.max(bar_share_min, Math.round((n / most) * 100))}%`
  return (
    <span
      className="work__bars"
      role="img"
      aria-label={`${total} ${total === 1 ? 'ask' : 'asks'} in two weeks, ${days.at(-1)} today`}
    >
      {days.map((n, day) => (
        <span
          key={day}
          className="work__bar"
          data-today={day === days.length - 1 || undefined}
          data-none={n === 0 || undefined}
          style={n === 0 ? undefined : { height: height(n) }}
        />
      ))}
    </span>
  )
}

const legend: readonly AskState[] = ['done', 'check', 'attention', 'working']

// What the squares' colours say.
export function SquaresKey() {
  return (
    <p className="work__key" aria-hidden="true">
      {legend.map((state) => (
        <span key={state}>
          <span className="work__square" data-state={state} />
          {state_words[state]}
        </span>
      ))}
    </p>
  )
}

type ProjectsProps = {
  rows: readonly ProjectRow[]
  touched: ReadonlyMap<string, number>
  now_ms: number
  onGo: (to: Place) => void
}

// A row for each project: who works there, a square for each ask of the week, and how many are
// done. A project opens its own page.
export function ProjectsPart({ rows, touched, now_ms, onGo }: ProjectsProps) {
  if (rows.length === 0) return null

  return (
    <section className="home__part" aria-label="Projects">
      <h2 className="home__head">Projects</h2>
      <ul className="work__projects">
        {rows.map((row) => {
          const last = row.boards.map((one) => touched.get(one.id) ?? one.created_at_ms)
          const touched_ms = last.length === 0 ? null : Math.max(...last)
          const inner = (
            <>
              <span className="work__project-name">{row.project?.name ?? 'In no project'}</span>
              <Discs names={asks_who(row.asks)} />
              <AskSquares asks={row.asks} max={project_squares_max} />
              <span className="work__week">
                {row.asks.length > 0 ? (
                  <>
                    <b>{done_count(row.asks)}</b> done this week
                  </>
                ) : (
                  quiet_words(touched_ms, now_ms)
                )}
              </span>
              <span className="work__chevron" aria-hidden="true">
                {row.project !== null && icon_row_opens}
              </span>
            </>
          )
          return (
            <li key={row.project?.id ?? 'loose'}>
              {row.project === null ? (
                <div className="work__project">{inner}</div>
              ) : (
                <a className="work__project" {...goes(`project-${row.project.id}`, onGo)}>
                  {inner}
                </a>
              )}
            </li>
          )
        })}
      </ul>
      <SquaresKey />
    </section>
  )
}
