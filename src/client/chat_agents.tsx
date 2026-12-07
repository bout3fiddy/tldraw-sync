// The person's say over the board's agents, in the chat: start one where none is, end one, and
// answer what one asks before it acts. Each is a plain press in the chat; an end is confirmed
// first, since the agent stops and leaves. A device that is not paired with the Mac is told so
// where it pressed.

import { useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { assert } from '../shared/assert'
import type { Question } from '../shared/whiteboard'
import { AgentDisc } from './agent_disc'
import { agent_tint } from './agent_color'
import type { AgentActions, AgentOutcome } from './chat_state'
import { icon_agent, icon_plus } from './icons'
import { Fold } from './motion'
import { use_press_hold } from './press_hold'
import './chat_agents.css'

export const unpaired_text = 'Pair this iPad first: run tldraw-sync pair on the Mac.'
const refused_text = 'The Mac did not do that. Try again.'

const outcome_text = (outcome: AgentOutcome | null) =>
  outcome === 'unpaired' ? unpaired_text : outcome === 'refused' ? refused_text : null

type StartProps = {
  startable: readonly string[]
  starting: string | null
  actions: AgentActions

  // An earlier chat whose agents have left, to carry on: by the agent that began it, and the
  // one last heard there. The offer stands where the field would be.
  carry?: { chat: string; left: string }
}

// Where no agent is: the agents set up on the Mac, each to start with a press. While one
// starts, its place says so until it joins. In an earlier chat each is added to that chat.
export function AgentsStart({ startable, starting, actions, carry }: StartProps) {
  const place = carry ? 'chat__start chat__carry' : 'chat__start'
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
        <p className="chat__start-note">
          {carry ? 'Joining, having read this chat.' : 'Joining.'} It names itself as it does.
        </p>
      </div>
    )
  }

  return (
    <div className={place} {...(carry && { role: 'group', 'aria-label': 'Carry this chat on' })}>
      {carry ? (
        <div className="chat__carry-words">
          <p className="chat__empty-title">{carry.left} has left this chat</p>
          <p className="chat__start-note">
            Add an agent to carry it on. It reads what is here first.
          </p>
        </div>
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
              outcome_set(await actions.start(name, carry?.chat))
            }}
          >
            {carry ? (
              <span className="chat__disc">{icon_agent}</span>
            ) : (
              <AgentDisc name={name} agents={[name]} />
            )}
            {carry ? `Add ${name}` : `Start ${name}`}
          </button>
        ))}
      </div>
      {outcome_text(outcome) && <p className="chat__start-note">{outcome_text(outcome)}</p>}
    </div>
  )
}

type Ending = (name: string) => void

// Whether the list of chats is open, and how it is opened or put away.
export type ChatsToggle = { open: boolean; toggle: () => void }

type CrewProps = {
  // Who is here, as the head shows it, given how to bring up End for one of them and how to
  // open the list of chats.
  children: (end: Ending | undefined, chats: ChatsToggle) => ReactNode
  agents: readonly string[]
  startable: readonly string[]
  starting: string | null

  // Without them the head offers no start and no end.
  actions: AgentActions | undefined

  // The list of chats, given how to put it away.
  chats?: (close: () => void) => ReactNode
}

// Beside the chat at the head: a plus that starts another agent set up on the Mac, in a chat of
// its own. Holding an agent brings up End for it, which asks first; touching the chat opens the
// list of chats. One sheet is open at a time, and each opens and closes as a fold.
export function AgentsCrew(props: CrewProps) {
  const { agents, startable, starting, actions } = props
  const [open, open_set] = useState<{ end: string } | 'start' | 'chats' | null>(null)
  const [outcome, outcome_set] = useState<AgentOutcome | null>(null)
  const told = outcome_text(outcome)
  const show = (sheet: { end: string } | 'start' | 'chats' | null) => {
    open_set(sheet)
    outcome_set(null)
  }
  const done = async (sent: Promise<AgentOutcome>) => {
    const outcome = await sent
    outcome_set(outcome)

    if (outcome === 'done') open_set(null)
  }
  const ending = typeof open === 'object' && open !== null ? open.end : null
  const end = actions === undefined ? undefined : (name: string) => show({ end: name })
  const chats = { open: open === 'chats', toggle: () => show(open === 'chats' ? null : 'chats') }

  return (
    <>
      <div className="chat__head-row">
        <div className="chat__head-who">{props.children(end, chats)}</div>
        <div className="chat__crew">
          {starting !== null && (
            <span className="chat__agent chat__agent--joining" data-working="true" role="status">
              <AgentDisc name={starting} agents={[...agents, starting]} />
              {starting}
            </span>
          )}
          {actions && startable.length > 0 && starting === null && (
            <CrewButton
              label="Start an agent"
              open={open === 'start'}
              press={() => show(open === 'start' ? null : 'start')}
            >
              {icon_plus}
            </CrewButton>
          )}
        </div>
      </div>
      <Fold open={actions !== undefined && ending !== null}>
        {actions && ending !== null && (
          <EndSheet
            agent={ending}
            agents={agents}
            keep={() => show(null)}
            end={() => done(actions.end(ending))}
          />
        )}
      </Fold>
      <Fold open={actions !== undefined && open === 'start'}>
        {actions && (
          <StartSheet
            startable={startable}
            cancel={() => show(null)}
            start={(name) => done(actions.start(name))}
          />
        )}
      </Fold>
      <Fold open={open === 'chats' && props.chats !== undefined}>
        {props.chats?.(() => show(null))}
      </Fold>
      {told && <p className="chat__start-note">{told}</p>}
    </>
  )
}

// What an agent's name does beside a tap: held, right-clicked, or given Shift+F10 from the
// keyboard, it brings up End. Without `end` it is a name like any other.
export function use_end_hold(name: string, end: Ending | undefined) {
  const [holding, holding_set] = useState(false)
  const hold = use_press_hold({
    able: () => end !== undefined,
    sure: () => holding_set(true),
    held: () => {
      holding_set(false)
      end?.(name)
    },
    let_go: () => holding_set(false),
  })

  if (end === undefined) return { props: {}, tapped: () => true }

  const props = {
    ...hold.events,
    'data-holding': holding,
    'aria-description': `Hold to end ${name}`,
    'aria-keyshortcuts': 'Shift+F10',
    onContextMenu: (event: MouseEvent) => {
      event.preventDefault()
      end(name)
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return

      event.preventDefault()
      end(name)
    },
  }
  return { props, tapped: hold.tapped }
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

type StartSheetProps = {
  startable: readonly string[]
  cancel: () => void
  start: (name: string) => void
}

// Each agent set up on the Mac in a place of its own, with its mark and one Start. The plus,
// now a cross, puts it away, as Escape does.
function StartSheet({ startable, cancel, start }: StartSheetProps) {
  return (
    <div
      className="chat__sheet"
      role="group"
      aria-label="Start an agent"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return

        // The offer is put away, and only it: the chat stays open.
        event.stopPropagation()
        cancel()
      }}
    >
      <p className="chat__sheet-title">Start an agent</p>
      <p>Each starts in a new chat of its own.</p>
      <ul className="chat__start-places">
        {startable.map((name) => (
          <li key={name} className="chat__start-place">
            <span className="chat__start-mark">{icon_agent}</span>
            <span className="chat__start-what">
              <span className="chat__start-name">{name}</span>
              <span className="chat__start-line">Works here, on your Mac</span>
            </span>
            <button
              type="button"
              className="chat__sheet-start"
              aria-label={`Start ${name}`}
              onClick={() => start(name)}
            >
              Start
            </button>
          </li>
        ))}
      </ul>
    </div>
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
