// One agent asking another, in the asker's conversation, or, asked by an agent with none on
// this board, in the conversation of the agent asked: one line on moss, like the line of
// what an agent is doing. While the other agent has the question, the line holds the question
// and says it waits. Once answered it folds to who asked whom; touched, it opens in place into
// the question and the answer, each with its time, and a touch anywhere on it closes it. The
// answer is set as an agent's answers are, in a short window of its own that scrolls, so a long
// one is read a little at a time and never runs down the whole chat.

import { useCallback, useState, type KeyboardEvent, type MouseEvent, type UIEvent } from 'react'
import { assert } from '../shared/assert'
import { agent_tint } from './agent_color'
import { AgentDisc } from './agent_disc'
import { AnswerText } from './chat_message'
import type { Asked } from './chat_thread'
import { icon_fold } from './icons'
import { Fold } from './motion'
import { Button } from './button'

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
  const asker = asked.from === undefined ? asked.by : `${asked.by} of ${asked.from}`
  const who = `${asker} asked ${asked.to}`
  const pair = <Pair by={asked.by} to={asked.to} agents={agents} />

  if (asked.answered_ms === null) {
    return (
      <li className="chat__asked" data-state="waiting">
        <div className="chat__asked-head chat__asked-still">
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
      <Button
        kind="quiet"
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
      </Button>
      <Fold open={open}>
        <ol className="chat__asked-said" onClick={close_on_touch(() => open_set(false))}>
          <li>
            <time>{time_of(asked.at_ms)}</time>
            <span>
              <b>{asked.by}</b> {asked.text}
            </span>
          </li>
          <li>
            <time>{time_of(asked.answered_ms)}</time>
            <Answer name={asked.failed ? null : asked.to} reply={asked.reply} />
          </li>
        </ol>
      </Fold>
    </li>
  )
}

// A touch on the open line closes it, unless it follows a link or ends choosing words to copy.
function close_on_touch(close: () => void) {
  return (event: MouseEvent<HTMLElement>) => {
    const target = event.target as Element

    if (target.closest('a, button, pre') || !(window.getSelection()?.isCollapsed ?? true)) return

    close()
  }
}

// The answer as an agent's answers are set, in a window a few lines tall that scrolls; it
// fades at its foot while there is more below.
function Answer({ name, reply }: { name: string | null; reply: string | null }) {
  const [more, more_set] = useState(true)
  const scrolled = (event: UIEvent<HTMLDivElement>) => {
    const { scrollTop, scrollHeight, clientHeight } = event.currentTarget
    more_set(scrollTop + clientHeight < scrollHeight - 2)
  }
  // Measured once, as it opens: after that only scrolling changes what is below.
  const measured = useCallback((element: HTMLDivElement | null) => {
    if (element) more_set(element.scrollHeight > element.clientHeight + 2)
  }, [])
  return (
    <div className="chat__asked-reply">
      {name !== null && <b>{name}</b>}
      {reply === null ? (
        <span>No answer came.</span>
      ) : (
        <div
          className="chat__asked-answer"
          ref={measured}
          data-more={more}
          tabIndex={0}
          role="region"
          aria-label={name === null ? 'Answer' : `${name}’s answer`}
          onScroll={scrolled}
        >
          <AnswerText text={reply} />
        </div>
      )}
    </div>
  )
}
