// One agent asking another, in the asker's conversation: one line on moss, like the line of
// what an agent is doing. While the other agent has the question, the line holds the question
// and says it waits. Once answered it folds to who asked whom; touched, it opens in place into
// the question and the answer, each with its time, and touched again it closes.

import { useState, type KeyboardEvent } from 'react'
import { assert } from '../shared/assert'
import { agent_tint } from './agent_color'
import { AgentDisc } from './agent_disc'
import type { Asked } from './chat_thread'
import { icon_fold } from './icons'

type Props = { asked: Asked; agents: readonly string[]; time_of: (ms: number) => string }

// The asker's disc, and the asked agent's over its edge.
function Pair({ by, to, agents }: { by: string; to: string; agents: readonly string[] }) {
  return (
    <span className="chat__asked-pair" aria-hidden="true">
      <span style={agent_tint(by, agents)}>
        <AgentDisc name={by} agents={agents} />
      </span>
      <span style={agent_tint(to, agents)}>
        <AgentDisc name={to} agents={agents} />
      </span>
    </span>
  )
}

export function AskedLine({ asked, agents, time_of }: Props) {
  const [open, open_set] = useState(false)
  const who = `${asked.by} asked ${asked.to}`
  const pair = <Pair by={asked.by} to={asked.to} agents={agents} />

  if (asked.answered_ms === null) {
    return (
      <li className="chat__asked" data-state="waiting">
        <div className="chat__asked-head">
          {pair}
          <span className="chat__asked-who">{who}</span>
          <span className="chat__asked-state" style={agent_tint(asked.to, agents)}>
            <span className="chat__asked-dot" aria-hidden="true" />
            waiting
          </span>
        </div>
        <p className="chat__asked-text">{asked.text}</p>
      </li>
    )
  }

  const ended = asked.failed ? 'no answer' : 'answered'
  const keep = (event: KeyboardEvent<HTMLButtonElement>) => event.stopPropagation()
  assert(asked.reply !== null || asked.failed, 'an answered question has its answer')
  return (
    <li className="chat__asked" data-state={asked.failed ? 'failed' : 'answered'} data-open={open}>
      <button
        type="button"
        className="chat__asked-head"
        aria-expanded={open}
        onClick={() => open_set(!open)}
        onKeyDown={keep}
      >
        {pair}
        <span className="chat__asked-who">{who}</span>
        <span className="chat__asked-state">
          {!open && ended}
          <span className="chat__asked-caret">{icon_fold}</span>
        </span>
      </button>
      {open && (
        <ol className="chat__asked-said">
          <li>
            <time>{time_of(asked.at_ms)}</time>
            <span>
              <b>{asked.by}</b> {asked.text}
            </span>
          </li>
          <li>
            <time>{time_of(asked.answered_ms)}</time>
            <span>
              {!asked.failed && <b>{asked.to}</b>} {asked.reply ?? 'No answer came.'}
            </span>
          </li>
        </ol>
      )}
    </li>
  )
}
