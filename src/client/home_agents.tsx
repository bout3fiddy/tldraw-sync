// Who is doing what, on Home beside the latest answers: the person had to go from board to
// board and page to page to learn which agents were busy. Whoever asks them something comes
// first, then those at work, each with what it says it is doing, where, and for how long. The
// idle fold into one line. A row opens the agent's board.

import { useState } from 'react'
import type { AgentNow } from '../shared/board_agents_now'
import { board_label, type BoardSession } from '../shared/board_session'
import { ago_words, agents_count_words, idle_words } from './home_latest'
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

type TabsProps = { tab: HomeTab; busy: readonly AgentNow[]; onTab: (tab: HomeTab) => void }

// Two words, the one shown in ink; and how many agents are busy, whichever is shown.
export function HomeTabs({ tab, busy, onTab }: TabsProps) {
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
          </button>
        ))}
      </div>
      <span className="home__count">{agents_count_words(busy)}</span>
    </div>
  )
}

type AgentsProps = {
  busy: readonly AgentNow[]
  idle: readonly AgentNow[]
  list: readonly BoardSession[]
  onChoose: (id: string) => void
}

export function HomeAgents({ busy, idle, list, onChoose }: AgentsProps) {
  const [unfolded, unfolded_set] = useState(false)
  const now_ms = Date.now()
  const row = (agent: AgentNow) => (
    <AgentRow
      key={`${agent.board} ${agent.id}`}
      agent={agent}
      board={list.find((one) => one.id === agent.board)}
      now_ms={now_ms}
      onChoose={onChoose}
    />
  )

  if (busy.length + idle.length === 0) return <p className="home__none">No agent is here.</p>

  return (
    <ul className="home__latest">
      {busy.map(row)}
      {idle.length > 0 && (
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
      )}
      {unfolded && idle.map(row)}
    </ul>
  )
}

type RowProps = {
  agent: AgentNow
  board: BoardSession | undefined
  now_ms: number
  onChoose: (id: string) => void
}

// One agent: its name and what it is doing, then the board and page it is on. At the end, that
// it asks the person, or how long it has been at it; nothing for one that is idle.
function AgentRow({ agent, board, now_ms, onChoose }: RowProps) {
  const place = [board === undefined ? null : board_label(board), agent.page_name]
  const ago = agent.state === 'working' ? ago_words(agent.since_ms, now_ms) : ''
  return (
    <li className="home__row" data-state={agent.state}>
      <a className="home__row-link" {...opens(agent.board, onChoose)}>
        <span className="home__disc" style={{ background: who_color(agent.name) }} aria-hidden>
          {agent.name.slice(0, 1).toUpperCase()}
        </span>
        <span className="home__said">
          <span className="home__words">
            <b>{agent.name}</b> {agent.text}
          </span>
          <span className="home__place">{place.filter((part) => part !== null).join(' · ')}</span>
        </span>
        <span className="home__when">{agent.state === 'asks' ? 'Asks you' : ago}</span>
        <span className="home__unread" data-unread={agent.state !== 'idle' || undefined} />
      </a>
    </li>
  )
}
