// The person's say over the board's agents, in the chat: start one where none is, end one, and
// answer what one asks before it acts. Each is a plain press in the chat; an end is confirmed
// first, since the agent stops and leaves. A device that is not paired with the Mac is told so
// where it pressed.

import { useState, type ReactNode } from 'react'
import { assert } from '../shared/assert'
import type { Question } from '../shared/whiteboard'
import { AgentDisc } from './agent_disc'
import { agent_tint } from './agent_color'
import type { AgentActions, AgentOutcome } from './chat_state'
import { icon_close_small, icon_plus } from './icons'
import './chat_agents.css'

export const unpaired_text = 'Pair this iPad first: run tldraw-sync pair on the Mac.'
const refused_text = 'The Mac did not do that. Try again.'

const outcome_text = (outcome: AgentOutcome | null) =>
  outcome === 'unpaired' ? unpaired_text : outcome === 'refused' ? refused_text : null

type StartProps = {
  startable: readonly string[]
  starting: string | null
  actions: AgentActions
  // At the head of a chat with history, in one line; on an empty chat, in its middle.
  compact?: boolean
}

// Where no agent is: the agents set up on the Mac, each to start with a press. While one
// starts, its place says so until it joins.
export function AgentsStart({ startable, starting, actions, compact }: StartProps) {
  const place = compact ? 'chat__start chat__start--head' : 'chat__start'
  const [outcome, outcome_set] = useState<AgentOutcome | null>(null)
  const [pressed, pressed_set] = useState<string | null>(null)
  const joining = starting ?? (outcome === 'done' ? pressed : null)
  assert(startable.length > 0 || joining !== null, 'a start offers an agent')

  if (joining !== null) {
    return (
      <div className={place} role="status">
        <span className="chat__agent chat__agent--joining" data-working="true">
          <AgentDisc name={joining} agents={[joining]} />
          {joining}
        </span>
        <p className="chat__start-note">Joining. It names itself as it does.</p>
      </div>
    )
  }

  return (
    <div className={place}>
      {compact ? (
        <p className="chat__standing" data-present="false">
          No agent here now
        </p>
      ) : (
        <p className="chat__empty-title">No agent here yet.</p>
      )}
      <div className="chat__start-list">
        {startable.map((name) => (
          <button
            key={name}
            type="button"
            className="chat__start-button"
            disabled={pressed !== null && outcome === null}
            onClick={async () => {
              pressed_set(name)
              outcome_set(null)
              outcome_set(await actions.start(name))
            }}
          >
            <AgentDisc name={name} agents={[name]} />
            Start {name}
          </button>
        ))}
      </div>
      {outcome_text(outcome) && <p className="chat__start-note">{outcome_text(outcome)}</p>}
    </div>
  )
}

type CrewProps = {
  // Who is here, as the head shows it: the crew's buttons stand at its end.
  children: ReactNode
  // The agent of the conversation on screen, which the cross ends.
  agent: string
  agents: readonly string[]
  startable: readonly string[]
  starting: string | null
  actions: AgentActions
}

// Beside the agents at the head of the chat: a cross that ends the one on screen, after asking,
// and a plus that starts another of those set up on the Mac. One sheet is open at a time.
export function AgentsCrew(props: CrewProps) {
  const { agent, agents, startable, starting, actions } = props
  const [open, open_set] = useState<'end' | 'start' | null>(null)
  const [outcome, outcome_set] = useState<AgentOutcome | null>(null)
  const told = outcome_text(outcome)
  const toggle = (sheet: 'end' | 'start') => {
    open_set(open === sheet ? null : sheet)
    outcome_set(null)
  }
  const done = async (sent: Promise<AgentOutcome>) => {
    const outcome = await sent
    outcome_set(outcome)

    if (outcome === 'done') open_set(null)
  }

  return (
    <>
      <div className="chat__head-row">
        <div className="chat__head-who">{props.children}</div>
        <div className="chat__crew">
          {starting !== null && (
            <span className="chat__agent chat__agent--joining" data-working="true" role="status">
              <AgentDisc name={starting} agents={[...agents, starting]} />
              {starting}
            </span>
          )}
          <CrewButton label={`End ${agent}`} open={open === 'end'} press={() => toggle('end')}>
            {icon_close_small}
          </CrewButton>
          {startable.length > 0 && starting === null && (
            <CrewButton
              label="Start an agent"
              open={open === 'start'}
              press={() => toggle('start')}
            >
              {icon_plus}
            </CrewButton>
          )}
        </div>
      </div>
      {open === 'end' && (
        <EndSheet
          agent={agent}
          agents={agents}
          keep={() => open_set(null)}
          end={() => done(actions.end(agent))}
        />
      )}
      {open === 'start' && (
        <div className="chat__sheet" role="group" aria-label="Start an agent">
          {startable.map((name) => (
            <button
              key={name}
              type="button"
              className="chat__start-button"
              onClick={() => done(actions.start(name))}
            >
              Start {name}
            </button>
          ))}
        </div>
      )}
      {told && <p className="chat__start-note">{told}</p>}
    </>
  )
}

type CrewButtonProps = { label: string; open: boolean; press: () => void; children: ReactNode }

function CrewButton({ label, open, press, children }: CrewButtonProps) {
  return (
    <button
      type="button"
      className="chat__crew-button"
      aria-label={label}
      aria-expanded={open}
      onClick={press}
    >
      {children}
    </button>
  )
}

type EndProps = { agent: string; agents: readonly string[]; keep: () => void; end: () => void }

// Ending is asked first: the agent stops and leaves, and only its words stay.
function EndSheet({ agent, agents, keep, end }: EndProps) {
  return (
    <div className="chat__sheet" role="group" aria-label={`End ${agent}?`}>
      <p className="chat__sheet-title">End {agent}?</p>
      <p>It stops and leaves this board. What it said stays here.</p>
      <div className="chat__sheet-actions">
        <button type="button" className="chat__sheet-keep" onClick={keep}>
          Keep
        </button>
        <button
          type="button"
          className="chat__sheet-end"
          style={agent_tint(agent, agents)}
          onClick={end}
        >
          End {agent}
        </button>
      </div>
    </div>
  )
}

type QuestionProps = {
  question: Question
  author: string
  agents: readonly string[]
  choose: (choice: number) => Promise<AgentOutcome>
}

// What an agent asks before it goes on: what it wants to do, where, and the choices. A command
// is set as code, coloured by its parts. Once chosen, the card says what was chosen.
export function QuestionCard({ question, author, agents, choose }: QuestionProps) {
  const [outcome, outcome_set] = useState<AgentOutcome | null>(null)
  const [chosen, chosen_set] = useState<number | null>(null)
  const settled = question.chosen ?? (outcome === 'done' ? chosen : null)

  return (
    <div
      className="chat__question"
      style={agent_tint(author, agents)}
      role="group"
      aria-label={`${author} ${question.text}`}
    >
      <p className="chat__question-text">
        <AgentDisc name={author} agents={agents} />
        <span>
          <b>{author}</b> {question.text}
        </span>
      </p>
      {question.detail !== undefined && (
        <pre className="chat__question-detail">
          <code>{question.shell ? shell_parts(question.detail) : question.detail}</code>
        </pre>
      )}
      {question.folder !== undefined && (
        <p className="chat__question-folder">in {question.folder}</p>
      )}
      {settled === null ? (
        <div className="chat__sheet-actions">
          {question.choices.map((choice, index) => (
            <button
              key={choice}
              type="button"
              className={
                index === question.choices.length - 1 ? 'chat__question-yes' : 'chat__sheet-keep'
              }
              disabled={chosen !== null && outcome === null}
              onClick={async () => {
                chosen_set(index)
                outcome_set(null)
                outcome_set(await choose(index))
              }}
            >
              {choice}
            </button>
          ))}
        </div>
      ) : (
        <p className="chat__question-chosen">{chosen_word(question.choices[settled]!)}</p>
      )}
      {outcome_text(outcome) && <p className="chat__start-note">{outcome_text(outcome)}</p>}
    </div>
  )
}

const chosen_word = (choice: string) =>
  choice === 'Allow' ? 'Allowed' : choice === 'Deny' ? 'Denied' : choice

// A command in its parts: the program, its subcommands, its flags and its quoted words.
export function shell_parts(command: string) {
  const parts = command.match(/"[^"]*"?|'[^']*'?|\s+|[^\s"']+/gu) ?? []
  let first = true
  return parts.map((part, index) => {
    if (/^\s+$/u.test(part)) {
      if (part.includes('\n')) first = true

      return part
    }

    const kind = /^["']/u.test(part)
      ? 'string'
      : first
        ? 'program'
        : /^-/u.test(part)
          ? 'flag'
          : /^[&|;]+$/u.test(part)
            ? 'operator'
            : /:/u.test(part)
              ? 'name'
              : 'word'
    first = kind === 'operator'
    return (
      <span key={index} className={`chat__shell-${kind}`}>
        {part}
      </span>
    )
  })
}
