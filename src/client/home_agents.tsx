// Who is doing what, on Home beside the latest answers: the person had to go from board to
// board and page to page to learn which agents were busy, and an agent that had finished what
// it was asked showed as idle, with nothing to say its answer waited to be read. Those that
// need the person's attention come first, then those that finished, then those at work, each
// with its words, where, and how long ago. The idle fold into one line. A row opens the
// agent's board.

import { useState, type ReactNode } from 'react'
import type { AgentNow } from '../shared/board_agents_now'
import type { LatestEntry } from '../shared/board_latest'
import type { BoardSession } from '../shared/board_session'
import { ago_words, idle_words, place_words, type AgentsShown } from './home_latest'
import { opens, who_color } from './home_rows'
import { icon_row_opens } from './icons'

export type HomeTab = 'latest' | 'agents'
const tab_key = 'tldraw-sync.home-tab'
const tab_names: Readonly<Record<HomeTab, string>> = { latest: 'Latest', agents: 'Agents' }

// The part of Home last looked at is the one it opens on, on this device.
export function use_home_tab(): [HomeTab, (tab: HomeTab) => void] {
  const [tab, tab_shown] = useState<HomeTab>(() => {
    try {
      return window.localStorage.getItem(tab_key) === 'agents' ? 'agents' : 'latest'
    } catch {
      return 'latest'
    }
  })
  const tab_set = (to: HomeTab) => {
    tab_shown(to)

    try {
      window.localStorage.setItem(tab_key, to)
    } catch {
      // Nothing is kept: Home opens on the latest answers next time.
    }
  }
  return [tab, tab_set]
}

type TabsProps = { tab: HomeTab; waiting: number; onTab: (tab: HomeTab) => void }

// Two words, the one shown in ink; beside Agents, whichever is shown, how many agents wait on
// the person: those that need their attention and those that finished.
export function HomeTabs({ tab, waiting, onTab }: TabsProps) {
  return (
    <div className="home__tabs">
      <div role="tablist" aria-label="Home shows" className="home__tablist">
        {(['latest', 'agents'] as const).map((one) => (
          <button
            key={one}
            type="button"
            role="tab"
            aria-selected={tab === one}
            className="home__tab"
            onClick={() => onTab(one)}
          >
            {tab_names[one]}
            {one === 'agents' && waiting > 0 && (
              <span className="home__tally">
                <span className="visually-hidden">, </span>
                {waiting}
                <span className="visually-hidden"> waiting</span>
              </span>
            )}
          </button>
        ))}
      </div>
    </div>
  )
}

type AgentsProps = {
  shown: AgentsShown
  list: readonly BoardSession[]
  onChoose: (id: string) => void
}

type Tone = 'attention' | 'finished' | 'working'
const tone_names: Readonly<Record<Tone, string>> = {
  attention: 'Needs attention',
  finished: 'Finished',
  working: 'Working',
}

// Every board's agents in groups, each under a heading that says what it is: those that need
// the person's attention, those that finished and wait to be read, those at work. The idle fold
// into one line.
export function HomeAgents({ shown, list, onChoose }: AgentsProps) {
  const [unfolded, unfolded_set] = useState(false)
  const now_ms = Date.now()
  const { attention, finished, working, idle } = shown
  const row = (agent: AgentNow, answer?: LatestEntry) => (
    <AgentRow
      key={`${agent.board} ${agent.id}`}
      agent={agent}
      answer={answer}
      board={list.find((one) => one.id === agent.board)}
      now_ms={now_ms}
      onChoose={onChoose}
    />
  )
  const group = (tone: Tone, rows: readonly ReactNode[]) =>
    rows.length > 0 && (
      <section className="home__group" aria-label={tone_names[tone]} data-tone={tone}>
        <h3 className="home__group-head">{tone_names[tone]}</h3>
        <ul className="home__latest home__group-rows">{rows}</ul>
      </section>
    )

  if (attention.length + finished.length + working.length + idle.length === 0) {
    return <p className="home__none">No agent is here.</p>
  }

  return (
    <div className="home__agents">
      {group('attention', attention.map((agent) => row(agent)))}
      {group('finished', finished.map(({ agent, answer }) => row(agent, answer)))}
      {group('working', working.map((agent) => row(agent)))}
      {idle.length > 0 && (
        <ul className="home__latest">
          <li className="home__row">
            <button
              type="button"
              className="home__row-link home__idle"
              aria-expanded={unfolded}
              onClick={() => unfolded_set(!unfolded)}
            >
              <span className="home__idle-discs" aria-hidden />
              <span className="home__said">{idle_words(idle)}</span>
              <span className="home__fold" data-open={unfolded || undefined}>
                {icon_row_opens}
              </span>
            </button>
          </li>
          {unfolded && idle.map((agent) => row(agent))}
        </ul>
      )}
    </div>
  )
}

type RowProps = {
  agent: AgentNow
  answer: LatestEntry | undefined
  board: BoardSession | undefined
  now_ms: number
  onChoose: (id: string) => void
}

// One agent: its name and what it is doing, or how the answer it finished begins; then the
// board and page that is on, and how long ago. Nothing at the end for one that is idle.
function AgentRow({ agent, answer, board, now_ms, onChoose }: RowProps) {
  const words = answer?.text ?? agent.text
  const page_name = answer === undefined ? agent.page_name : answer.page_name
  const at_ms = answer?.at_ms ?? agent.since_ms
  const ago = answer !== undefined || agent.state !== 'idle' ? ago_words(at_ms, now_ms) : ''
  return (
    <li className="home__row" data-state={answer === undefined ? agent.state : 'finished'}>
      <a className="home__row-link" {...opens(agent.board, onChoose)}>
        <span className="home__disc" style={{ background: who_color(agent.name) }} aria-hidden>
          {agent.name.slice(0, 1).toUpperCase()}
        </span>
        <span className="home__said">
          <span className="home__words">
            <b>{agent.name}</b> {words}
          </span>
          <span className="home__place">{place_words(board, page_name)}</span>
        </span>
        <span className="home__when">{ago}</span>
      </a>
    </li>
  )
}
