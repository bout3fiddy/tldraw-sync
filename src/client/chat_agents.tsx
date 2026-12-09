// The person's say over the board's agents, in the chat: start one where none is, end one, and
// answer what one asks before it acts. Each is a plain press in the chat; an end is confirmed
// first, since the agent stops and leaves. A device that is not paired with the Mac is told so
// where it pressed.

import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react'
import { assert } from '../shared/assert'
import type { Thinkers } from '../shared/agent_models'
import type { Question } from '../shared/whiteboard'
import { AgentDisc } from './agent_disc'
import { agent_tint } from './agent_color'
import type { AgentActions, AgentOutcome } from './chat_state'
import { BottomSheet } from './bottom_sheet'
import { sheet_query } from './chat_sheet'
import { icon_agent, icon_fold, icon_go, icon_plus, icon_tick } from './icons'
import { Fold } from './motion'
import { use_press_hold } from './press_hold'
import { use_media } from './use_media'
import './chat_agents.css'

export const unpaired_text = 'Pair this iPad first: run tldraw-sync pair on the Mac.'
const refused_text = 'The Mac did not do that. Try again.'

const outcome_text = (outcome: AgentOutcome | null) =>
  outcome === 'unpaired' ? unpaired_text : outcome === 'refused' ? refused_text : null

type StartProps = {
  startable: readonly string[]
  starting: string | null
  actions: AgentActions

  // An earlier chat whose agents have left, to carry on: by the id of the agent that began it,
  // and the name of the one last heard there. The offer stands where the field would be.
  carry?: { chat: string; left: string }
}

// Where no agent is: the agents set up on the Mac, each to start with a press. While one
// starts, its place says so until it joins. In an earlier chat each is added to that chat.
export function AgentsStart({ startable, starting, actions, carry }: StartProps) {
  const [outcome, outcome_set] = useState<AgentOutcome | null>(null)
  const [pressed, pressed_set] = useState<string | null>(null)
  const joining = starting ?? (outcome === 'done' ? pressed : null)
  assert(startable.length > 0 || joining !== null, 'a start offers an agent')
  const press: Press = {
    busy: pressed !== null && outcome === null,
    told: outcome_text(outcome),
    start: async (name, model) => {
      pressed_set(name)
      outcome_set(null)
      outcome_set(await actions.start(name, carry?.chat, model))
    },
  }

  if (carry) {
    const bar = { left: carry.left, startable, joining, models: actions.models }
    return <CarryBar {...bar} {...press} />
  }

  if (joining !== null) {
    return (
      <div className="chat__start" role="status">
        <JoiningChip name={joining} />
        <p className="chat__start-note">Joining. It names itself as it does.</p>
      </div>
    )
  }

  // The same rows as the plus offers, each with its model, where the chat would be.
  return (
    <div className="chat__start">
      <p className="chat__empty-title">No agent here yet.</p>
      <div className="chat__start-offer">
        <AgentRows names={startable} verb="Start" models={actions.models} press={press.start} />
      </div>
      {press.told && <p className="chat__start-note">{press.told}</p>}
    </div>
  )
}

// A press that starts or adds an agent: whether one is on its way, how the last went, in words,
// and how to press, with the model chosen or the agent's own.
type Press = { busy: boolean; told: string | null; start: (name: string, model?: string) => void }

type Models = AgentActions['models']

const JoiningChip = ({ name }: { name: string }) => (
  <span className="chat__agent chat__agent--joining" data-working="true">
    <AgentDisc name={name} agents={[name]} />
    {name}
  </span>
)

// What an added agent does first, said by the button that adds it.
const reads_first = 'It reads what is here first.'

type CarryProps = Press & {
  left: string
  startable: readonly string[]
  joining: string | null
  models: Models
}

// An earlier chat carried on, in the field's own place and at its height: one line, who has
// left, and the agent to add, so the thread above keeps its last words in sight. Where several
// could be added, one press offers them all in a sheet from the foot of the chat, as the plus
// offers agents to start.
function CarryBar({ left, startable, joining, models, busy, told, start }: CarryProps) {
  const [choosing, choosing_set] = useState(false)
  const only = startable.length === 1 ? startable[0]! : null
  const add = (name: string, model?: string) => {
    choosing_set(false)
    start(name, model)
  }

  return (
    <div className="chat__foot">
      <div className="chat__lane">
        {told && <p className="chat__start-note">{told}</p>}
        {joining !== null ? (
          <div className="chat__carry" role="status">
            <JoiningChip name={joining} />
            <p className="chat__carry-line">Joining, having read this chat.</p>
          </div>
        ) : (
          <div className="chat__carry" role="group" aria-label="Carry this chat on">
            <p className="chat__carry-line">{left} has left this chat</p>
            <button
              type="button"
              className="chat__start-button"
              aria-description={reads_first}
              aria-expanded={only === null ? choosing : undefined}
              disabled={busy}
              onClick={() => (only === null ? choosing_set(!choosing) : add(only))}
            >
              <span className="chat__disc">{icon_agent}</span>
              {only === null ? 'Add an agent' : `Add ${only}`}
            </button>
          </div>
        )}
      </div>
      <BottomSheet
        open={choosing && joining === null}
        title="Add an agent"
        line="It reads this chat first, then carries it on."
        close={() => choosing_set(false)}
      >
        <AgentRows
          names={startable}
          verb="Add"
          description={reads_first}
          models={models}
          press={add}
        />
      </BottomSheet>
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
// list of chats. One sheet is open at a time, and each opens and closes as a fold, but for the
// offer on a phone held upright, which rises from the foot of the chat.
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
      {actions && (
        <StartOffer
          open={open === 'start'}
          startable={startable}
          told={open === 'start' ? told : null}
          models={actions.models}
          cancel={() => show(null)}
          start={(name, model) => done(actions.start(name, undefined, model))}
        />
      )}
      {open === 'chats' && props.chats?.(() => show(null))}
      {told && open !== 'start' && <p className="chat__start-note">{told}</p>}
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

const start_title = 'Start an agent'
const start_line = 'Each starts in a new chat of its own.'

type OfferProps = {
  open: boolean
  startable: readonly string[]

  // How the last Start pressed here went, in words, or nothing to say.
  told: string | null
  models: Models
  cancel: () => void
  start: (name: string, model?: string) => void
}

// Each agent set up on the Mac, to start in a chat of its own. On a phone held upright the offer
// rises from the foot of the chat as wide as the screen, and the plus stays a plus; elsewhere it
// is a card under the plus, which turns to a cross that puts it away. Escape puts either away.
function StartOffer({ open, startable, told, models, cancel, start }: OfferProps) {
  const phone = use_media(sheet_query)
  const offer = (
    <>
      <AgentRows names={startable} verb="Start" models={models} press={start} />
      {told && <p className="chat__start-note">{told}</p>}
    </>
  )

  if (phone) {
    return (
      <BottomSheet open={open} title={start_title} line={start_line} close={cancel}>
        {offer}
      </BottomSheet>
    )
  }

  return (
    <Fold open={open}>
      <div
        className="chat__sheet"
        role="group"
        aria-label={start_title}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return

          // The offer is put away, and only it: the chat stays open.
          event.stopPropagation()
          cancel()
        }}
      >
        <p className="chat__sheet-title">{start_title}</p>
        <p>{start_line}</p>
        {offer}
      </div>
    </Fold>
  )
}

type RowsProps = {
  names: readonly string[]
  verb: 'Start' | 'Add'

  // What a press does beyond its name, for a reader to hear.
  description?: string
  models: Models
  press: (name: string, model?: string) => void
}

// The models each agent may work with, as the board last said: the same for every board, as
// the agents are the computer's. Kept while the page is open, so a sheet opens with them.
let thinkers_seen: Record<string, Thinkers> | null = null

function use_thinkers(models: Models): Record<string, Thinkers> | null {
  const [thinkers, thinkers_set] = useState(thinkers_seen)
  useEffect(() => {
    let gone = false
    void models().then((said) => {
      if (said === null) return

      thinkers_seen = said

      if (!gone) thinkers_set(said)
    })
    return () => {
      gone = true
    }
  }, [models])
  return thinkers
}

// Each agent set up on the computer in a row of its own: its mark, its name, the model it works
// with, and one press at the end of the row, in reach of the thumb. The model is a button: its
// program's few models open under the row, each with what its program says it is for, and the
// one tapped is ticked and taken by the press. Before the board has said, the row says where
// the agent runs. One row's models are open at a time.
function AgentRows({ names, verb, description, models, press }: RowsProps) {
  const thinkers = use_thinkers(models)
  const [open, open_set] = useState<string | null>(null)
  return (
    <ul className="chat__start-places">
      {names.map((name) => (
        <AgentRow
          key={name}
          name={name}
          verb={verb}
          description={description}
          offered={thinkers?.[name]}
          open={open === name}
          toggle={(opening) => open_set(opening ? name : null)}
          press={press}
        />
      ))}
    </ul>
  )
}

type RowProps = Omit<RowsProps, 'names' | 'models'> & {
  name: string
  offered: Thinkers | undefined
  open: boolean
  toggle: (opening: boolean) => void
}

function AgentRow({ name, verb, description, offered, open, toggle, press }: RowProps) {
  const [ticked, ticked_set] = useState<string | null>(null)
  const place = useRef<HTMLLIElement>(null)
  const chosen = offered?.models.find((one) => one.id === (ticked ?? offered.chosen))
  const showing = open && chosen !== undefined
  const model = chosen === undefined || chosen.id === offered?.chosen ? undefined : chosen.id

  // A list opened at the foot of a sheet is brought into sight once it has unfolded.
  useEffect(() => {
    const row = place.current

    if (!showing || row === null) return

    const motions = row.querySelector('.fold')?.getAnimations() ?? []
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const behavior = still ? 'auto' : 'smooth'
    void Promise.all(motions.map((motion) => motion.finished.catch(() => null))).then(() => {
      if (row.isConnected) row.scrollIntoView({ block: 'nearest', behavior })
    })
  }, [showing])

  return (
    <li className="chat__start-place" ref={place}>
      <div className="chat__start-row">
        <span className="chat__start-mark">{icon_agent}</span>
        <span className="chat__start-what">
          <span className="chat__start-name">{name}</span>
          {chosen === undefined ? (
            <span className="chat__start-line">Runs on your computer</span>
          ) : (
            <button
              type="button"
              className="chat__start-model"
              aria-label={`Model: ${chosen.name}`}
              aria-expanded={showing}
              onClick={() => toggle(!showing)}
            >
              <span>{chosen.name}</span>
              {icon_fold}
            </button>
          )}
        </span>
        <button
          type="button"
          className="chat__sheet-start"
          aria-label={`${verb} ${name}`}
          aria-description={description}
          onClick={() => press(name, model)}
        >
          {icon_go}
        </button>
      </div>
      <Fold open={showing}>
        {offered !== undefined && chosen !== undefined && (
          <ModelChoices
            name={name}
            offered={offered}
            chosen={chosen.id}
            choose={(id) => {
              ticked_set(id)
              toggle(false)
            }}
          />
        )}
      </Fold>
    </li>
  )
}

type ChoicesProps = {
  name: string
  offered: Thinkers
  chosen: string
  choose: (id: string) => void
}

// The models an agent may work with, the chosen one ticked.
function ModelChoices({ name, offered, chosen, choose }: ChoicesProps) {
  return (
    <div className="chat__models" role="radiogroup" aria-label={`${name}'s model`}>
      {offered.models.map((one) => (
        <button
          key={one.id}
          type="button"
          role="radio"
          aria-checked={one.id === chosen}
          className="chat__model"
          onClick={() => choose(one.id)}
        >
          <span className="chat__model-tick">
            <span className="chat__model-disc">{icon_tick}</span>
          </span>
          <span className="chat__model-what">
            <span className="chat__model-name">{one.name}</span>
            {one.about !== '' && <span className="chat__model-about">{one.about}</span>}
          </span>
        </button>
      ))}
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
