// The tray: what the agents are doing, in one place just above the composer. Each agent at
// work stands in it as one row, however many of the person's messages it has in hand: sent
// while it works, they steer the one job, and the person saw three rows, three counts and three
// Stops for one agent read as three agents at work. A request stands there from when its agent
// takes it until the first words of its answer come; then the answer takes its place in the
// thread, under the request, and stays there. The row says what the agent is doing now, and
// under that who it is, how many messages it has and how many steps it took. Opened, it lists
// the messages, a line each, and then the steps; its one Stop ends all of it. Up to three
// agents stand whole; with more, the freshest stands and the rest fold to one line that opens
// them all. The tray scrolls when it holds more than its room, within its own edge, and fades
// at an end that holds more, so no line is cut off against its rim. An agent gone quiet is told
// by its disc, which rests paler and stops breathing; no line says for how long.

import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { assert } from '../shared/assert'
import { take_words, takes_named } from '../shared/take'
import type { WorkStep } from '../shared/whiteboard'
import { agent_tint } from './agent_color'
import { AgentDisc } from './agent_disc'
import { lane_words } from './chat_lanes'
import type { Answer, Entry, Mine } from './chat_thread'
import { counted, StopButton, Typed, use_now, work_silence } from './chat_work'
import { icon_fold } from './icons'
import { Fold, glide_from } from './motion'
import { use_scroll_ends } from './scroll_ends'
import { Button } from './button'

const no_steps: readonly WorkStep[] = []

// More agents than this at once fold to the freshest and one line for the rest.
export const tray_whole_max = 3

// An answer whose agent is at work and has not yet begun to write it stands in the tray. One
// whose agent has told the person something stands in the thread, its track ending at the work.
export const work_docked = (entry: Entry): boolean =>
  entry.type === 'answer' &&
  entry.writing === true &&
  entry.text === '' &&
  entry.said === undefined

// An answer waiting on what its agent asked: the question stays in the thread to be answered.
const asking = (entry: Entry): boolean =>
  entry.type === 'answer' && entry.question !== undefined && entry.question.chosen === undefined

type Stop = (id: string) => void
type TimeOf = (ms: number) => string

// The thread without the work standing in the tray, and the tray. An answer in the tray keeps
// its place in the thread only for a question it waits on.
export function work_split(
  shown: readonly Entry[],
  agents: readonly string[],
  stop: Stop,
  time_of: TimeOf,
): { entries: Entry[]; tray: ReactNode } {
  const answers = shown.filter((entry): entry is Answer => work_docked(entry))
  const titles = new Map<string, string>()

  for (const entry of shown) if (entry.type === 'mine') titles.set(entry.key, task_title(entry))

  const entries = shown.filter((entry) => !work_docked(entry) || asking(entry))
  assert(entries.length + answers.length >= shown.length, 'every entry stands somewhere')
  const props = { answers, titles, agents, stop, time_of }
  return { entries, tray: <WorkDock {...props} /> }
}

// When an answer's first words come, it leaves its agent's row in the tray and stands in the
// thread: the answer glides there from where the row stood, so the eye follows one thing from
// the tray into the thread. `docked` is the answers in the tray now; `pane` holds both.
// Called after anything that scrolls the thread for the same change, so the answer is measured
// where it ends.
export function use_tray_handoff(pane: RefObject<HTMLElement>, docked: readonly string[]) {
  const rows = useRef(new Map<string, DOMRect>())
  const was = useRef<readonly string[]>([])
  useLayoutEffect(() => {
    const root = pane.current

    if (root === null) return

    for (const key of was.current) {
      const from = rows.current.get(key)
      const to = root.querySelector(`.chat__log > [data-key="${CSS.escape(key)}"]`)

      if (docked.includes(key) || from === undefined || !(to instanceof HTMLElement)) continue

      glide_from(to, from)
    }

    rows.current.clear()

    for (const row of root.querySelectorAll<HTMLElement>('.chat__task[data-keys]')) {
      const rect = row.getBoundingClientRect()

      for (const key of row.dataset.keys!.split(' ')) rows.current.set(key, rect)
    }

    was.current = docked
  })
}

// The person's own words for a request, as its row is named: the first line they wrote, or
// what they said, or what they sent where there were no words.
export function task_title(mine: Mine): string {
  const text = mine.text ?? ''
  const talked = takes_named(text).length > 0
  const words = (talked ? take_words(text) : text).trim()
  const first = (words || mine.heard?.trim() || '').split('\n')[0]!.trim()
  const sent = talked
    ? 'Talked while sketching'
    : mine.voiced !== undefined
      ? 'Voice message'
      : mine.filmed
        ? 'Video'
        : mine.cropped
          ? 'Picture'
          : mine.include_sketch || mine.selected_count
            ? 'Sketch'
            : 'Message'
  const title = first || sent
  assert(title.length > 0, 'a row is always named')
  return title
}

// One agent at work: the requests it has in hand, oldest first, and all their steps as one
// list in the order they were taken, for the work is one job however it was asked for.
export type Crew = {
  readonly author: string | undefined
  readonly answers: readonly Answer[]
  readonly steps: readonly WorkStep[]
}

// The work in the tray, one crew for each agent, in the order each took its first request.
export function work_crews(answers: readonly Answer[]): Crew[] {
  const held = new Map<string, Answer[]>()

  for (const answer of answers) {
    const key = answer.author ?? ''
    const one = held.get(key)

    if (one === undefined) held.set(key, [answer])
    else one.push(answer)
  }

  const crews = [...held.values()].map((one) => ({
    author: one[0]!.author,
    answers: one,
    steps: one.flatMap((answer) => answer.steps ?? no_steps).sort((a, b) => a.at_ms - b.at_ms),
  }))
  const counted_all = crews.reduce((sum, crew) => sum + crew.answers.length, 0)
  assert(counted_all === answers.length, 'every request stands in one row')
  return crews
}

// When an answer last moved: its newest step, or when it was taken.
const moved_ms = (answer: Answer) => answer.steps?.at(-1)?.at_ms ?? answer.at_ms
const crew_moved_ms = (crew: Crew) => Math.max(...crew.answers.map(moved_ms))

// What the agent is doing now, in its own words: the step it told last, whichever request it
// told it on. While it waits on what it asked, that it waits. Nothing before its first step.
export function crew_doing(crew: Crew): string | undefined {
  if (crew.answers.some(asking)) return 'Waiting for you'

  const told = crew.answers.filter((answer) => answer.status !== undefined)

  if (told.length === 0) return undefined

  return told.reduce((a, b) => (moved_ms(b) >= moved_ms(a) ? b : a)).status
}

// Under it: the agent, how many messages it has in hand where there is more than one, and how
// many steps it has taken on them, once it has.
export function crew_line(crew: Crew): string {
  const count = crew.answers.length
  assert(count > 0, 'a crew has work in hand')
  const parts = [crew.author ?? 'Agent']

  if (count > 1) parts.push(`${count} messages`)

  if (crew.steps.length > 0) parts.push(counted(crew.steps))

  return parts.join(' · ')
}

type DockProps = {
  answers: readonly Answer[]
  titles: ReadonlyMap<string, string>
  agents: readonly string[]
  stop: Stop
  time_of: TimeOf
}

function WorkDock({ answers, titles, agents, stop, time_of }: DockProps) {
  const [all, all_set] = useState(false)
  const crews = work_crews(answers)
  const folds = crews.length > tray_whole_max
  const held = use_scroll_ends<HTMLDivElement>('y', `${crews.length > 0}:${folds}`)
  assert(answers.every(work_docked), 'only work not yet written stands in the tray')

  if (crews.length === 0) return null

  const freshest = crews.reduce((a, b) => (crew_moved_ms(b) > crew_moved_ms(a) ? b : a))
  const shown = folds && !all ? [freshest] : crews
  const folded = crews.filter((crew) => !shown.includes(crew))
  const row = (crew: Crew) => (
    <CrewRow
      key={crew.author ?? ''}
      crew={crew}
      titles={titles}
      agents={agents}
      stop={stop}
      time_of={time_of}
    />
  )
  return (
    <section className="chat__dock" aria-label="At work">
      <div className="chat__lane">
        <div className="chat__tray">
          <div className="chat__tray-window scroll-ends" {...held.props}>
            <ul className="chat__tray-list">{shown.map(row)}</ul>
            {folds && (
              <TrayFold folded={folded} agents={agents} open={all} press={() => all_set(!all)} />
            )}
          </div>
        </div>
      </div>
    </section>
  )
}

type FoldProps = {
  folded: readonly Crew[]
  agents: readonly string[]
  open: boolean
  press: () => void
}

// The other agents at work, folded to one line under the freshest: their discs and how many.
function TrayFold({ folded, agents, open, press }: FoldProps) {
  assert(open || folded.length > 0, 'a folded tray holds some work back')
  return (
    <Button kind="row" className="chat__tray-fold" aria-expanded={open} onClick={press}>
      {!open && (
        <span className="chat__tray-discs" aria-hidden="true">
          {folded.slice(0, 3).map((crew) => (
            <span key={crew.author ?? ''} style={agent_tint(crew.author, agents)}>
              <AgentDisc name={crew.author} agents={agents} />
            </span>
          ))}
        </span>
      )}
      <span className="chat__tray-fold-words">
        {open ? 'Show fewer' : `${folded.length} more at work`}
      </span>
      <span className="chat__tray-caret" data-open={open} aria-hidden="true">
        {icon_fold}
      </span>
    </Button>
  )
}

type RowProps = Omit<DockProps, 'answers'> & { crew: Crew }

// One agent at work: what it is doing now, who it is and how much it has in hand, a caret that
// opens the row and one Stop for all of it. Touched, the row opens; touched again it closes,
// growing and shrinking into place rather than coming and going at once. Before its first
// step the agent has said nothing, and the row is named by the person's newest words.
function CrewRow({ crew, titles, agents, stop, time_of }: RowProps) {
  const [open, open_set] = useState(false)
  const { answers, steps } = crew
  const quiet = work_silence(steps, use_now(steps.length > 0)) !== null
  const doing = crew_doing(crew)
  // A message sent from the agent's own chat names it first; here that goes without saying.
  const names = crew.author === undefined ? [] : [crew.author]
  const asks = answers.map((answer) => {
    const title = (answer.request && titles.get(answer.request)) || 'Message'
    return { key: answer.key, words: lane_words(title, agents, names) }
  })
  const requests = answers.flatMap((answer) => answer.request ?? [])
  const toggle = () => open_set(!open)
  return (
    <li
      className="chat__task"
      data-keys={answers.map((answer) => answer.key).join(' ')}
      data-work={answers.some((answer) => answer.at_work) ? 'working' : 'taken'}
      data-quiet={quiet}
      data-told={doing !== undefined}
      aria-busy="true"
      style={agent_tint(crew.author, agents)}
    >
      <div className="chat__task-head" onClick={toggle}>
        <AgentDisc name={crew.author} agents={agents} />
        <div className="chat__task-words">
          <p className="chat__task-title">
            <span className="chat__status" role="status" aria-label={doing ?? 'Thinking'}>
              <Typed text={doing ?? ''} />
            </span>
            {doing === undefined && <span aria-hidden="true">{asks.at(-1)!.words}</span>}
          </p>
          <p className="chat__task-line">{crew_line(crew)}</p>
        </div>
        <RowToggle count={answers.length} open={open} press={toggle} />
        {requests.length > 0 && (
          <StopButton key={requests.join(' ')} stop={() => stop_all(requests, stop)} />
        )}
      </div>
      <Fold open={open} className="chat__task-fold">
        <CrewMore asks={asks} steps={steps} time_of={time_of} />
      </Fold>
    </li>
  )
}

// The board stops one request at a time. Stopping the first in an agent's turn interrupts the
// turn, and with it the agent's work on the rest; each is stopped too, so none of them carries on
// in the next turn and every one says it was stopped.
function stop_all(requests: readonly string[], stop: Stop) {
  assert(requests.length > 0, 'Stop stops something')

  for (const id of requests) stop(id)
}

type RowToggleProps = { count: number; open: boolean; press: () => void }

// The caret that opens the row, named by the messages it shows: up while shut, since the tray
// stands on the composer and opens upwards, and down once open, as the fold's does.
function RowToggle({ count, open, press }: RowToggleProps) {
  assert(count > 0, 'a row holds some messages')
  const messages = `${count} ${count === 1 ? 'message' : 'messages'}`
  return (
    <Button
      kind="icon"
      className="chat__task-open"
      aria-expanded={open}
      aria-label={`${open ? 'Hide' : 'Show'} ${messages}`}
      onClick={(event) => {
        event.stopPropagation()
        press()
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {icon_fold}
    </Button>
  )
}

type MoreProps = {
  asks: readonly { key: string; words: string }[]
  steps: readonly WorkStep[]
  time_of: TimeOf
}

// The row opened: the messages the agent has in hand, a line each, oldest first, and then its
// steps, which open in turn under them.
function CrewMore({ asks, steps, time_of }: MoreProps) {
  const [open, open_set] = useState(false)
  assert(asks.length > 0, 'an opened row lists its messages')
  return (
    <div className="chat__task-more">
      <ol className="chat__task-asks">
        {asks.map((ask) => (
          <li key={ask.key}>{ask.words}</li>
        ))}
      </ol>
      {steps.length > 0 && (
        <StepsToggle steps={steps} open={open} press={() => open_set(!open)} />
      )}
      <Fold open={open && steps.length > 0} className="chat__task-steps-fold">
        <TaskSteps steps={steps} time_of={time_of} close={() => open_set(false)} />
      </Fold>
    </div>
  )
}

type ToggleProps = { steps: readonly WorkStep[]; open: boolean; press: () => void }

// How many steps there have been, in words that open them, and then close them again.
function StepsToggle({ steps, open, press }: ToggleProps) {
  assert(steps.length > 0, 'only steps open')
  return (
    <Button
      kind="action"
      className="chat__task-count"
      aria-expanded={open}
      onClick={press}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {`${open ? 'Hide' : 'Show'} ${counted(steps)}`}
    </Button>
  )
}

type StepsProps = { steps: readonly WorkStep[]; time_of: TimeOf; close(): void }

// Every step with its time, newest last and still being written. A touch on them closes them,
// as the words over them do.
function TaskSteps({ steps, time_of, close }: StepsProps) {
  assert(steps.length > 0, 'opened steps have some')
  return (
    <div className="chat__steps chat__task-steps" data-live="true" onClick={close}>
      <ol>
        {steps.map((step, index) => (
          <li key={`${step.at_ms}:${index}`}>
            <time>{time_of(step.at_ms)}</time>
            <span>{step.text}</span>
          </li>
        ))}
      </ol>
    </div>
  )
}
