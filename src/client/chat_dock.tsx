// The tray: what the agents are doing, in one place just above the composer. Each request an
// agent has taken stands in it as a row from then until the first words of its answer come;
// then the answer takes its place in the thread, under the request, and stays there. A row is
// named by the person's own words for the request, so two in the hands of one agent never look
// alike, and under them the agent says what it is doing. Up to three stand whole; with more,
// the freshest stands and the rest fold to one line that opens them all. The tray scrolls when
// it holds more than its room, within its own edge, and fades at an end that holds more, so no
// line is cut off against its rim. An agent gone quiet is told by its disc, which rests paler
// and stops breathing; no line says for how long.

import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { assert } from '../shared/assert'
import { take_words, takes_named } from '../shared/take'
import type { WorkStep } from '../shared/whiteboard'
import { agent_tint } from './agent_color'
import { AgentDisc } from './agent_disc'
import type { Answer, Entry, Mine } from './chat_thread'
import { counted, StopButton, Typed, use_now, work_silence } from './chat_work'
import { icon_fold } from './icons'
import { Fold, glide_from } from './motion'
import { use_scroll_ends } from './scroll_ends'

const no_steps: readonly WorkStep[] = []

// More than this many at once fold to the freshest and one line for the rest.
export const tray_whole_max = 3

// An answer whose agent is at work and has not yet begun to write it stands in the tray.
export const work_docked = (entry: Entry): boolean =>
  entry.type === 'answer' && entry.writing === true && entry.text === ''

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

// When an answer's first words come, its row leaves the tray and the answer stands in the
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

    for (const row of root.querySelectorAll<HTMLElement>('.chat__task[data-key]')) {
      rows.current.set(row.dataset.key!, row.getBoundingClientRect())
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

// When an answer last moved: its newest step, or when it was taken.
const moved_ms = (answer: Answer) => answer.steps?.at(-1)?.at_ms ?? answer.at_ms

type DockProps = {
  answers: readonly Answer[]
  titles: ReadonlyMap<string, string>
  agents: readonly string[]
  stop: Stop
  time_of: TimeOf
}

function WorkDock({ answers, titles, agents, stop, time_of }: DockProps) {
  const [all, all_set] = useState(false)
  const folds = answers.length > tray_whole_max
  const held = use_scroll_ends<HTMLDivElement>('y', `${answers.length > 0}:${folds}`)
  assert(answers.every(work_docked), 'only work not yet written stands in the tray')

  if (answers.length === 0) return null

  const freshest = answers.reduce((a, b) => (moved_ms(b) > moved_ms(a) ? b : a))
  const shown = folds && !all ? [freshest] : answers
  const folded = answers.filter((answer) => !shown.includes(answer))
  const row = (answer: Answer) => (
    <Task
      key={answer.key}
      answer={answer}
      title={(answer.request && titles.get(answer.request)) || 'Message'}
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
  folded: readonly Answer[]
  agents: readonly string[]
  open: boolean
  press: () => void
}

// The rest of the work, folded to one line under the freshest: their discs and how many.
function TrayFold({ folded, agents, open, press }: FoldProps) {
  assert(open || folded.length > 0, 'a folded tray holds some work back')
  return (
    <button type="button" className="chat__tray-fold" aria-expanded={open} onClick={press}>
      {!open && (
        <span className="chat__tray-discs" aria-hidden="true">
          {folded.slice(0, 3).map((answer) => (
            <span key={answer.key} style={agent_tint(answer.author, agents)}>
              <AgentDisc name={answer.author} agents={agents} />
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
    </button>
  )
}

type TaskProps = Omit<DockProps, 'answers' | 'titles'> & { answer: Answer; title: string }

// One request in hand: the person's words for it, the agent and what it says it is doing, its
// steps and Stop. Touched, the row opens its steps under it, and touched again closes them;
// they grow and shrink into place rather than come and go at once.
function Task({ answer, title, agents, stop, time_of }: TaskProps) {
  const [open, open_set] = useState(false)
  const steps = answer.steps ?? no_steps
  const quiet = work_silence(steps, use_now(steps.length > 0)) !== null
  const request = answer.request
  // While it waits on what it asked, the line says so, over its last step.
  const status = asking(answer) ? 'Waiting for you' : answer.status
  const toggle = () => steps.length > 0 && open_set(!open)
  return (
    <li
      className="chat__task"
      data-key={answer.key}
      data-work={answer.at_work ? 'working' : 'taken'}
      data-quiet={quiet}
      aria-busy="true"
      style={agent_tint(answer.author, agents)}
    >
      <div className="chat__task-head" onClick={toggle}>
        <AgentDisc name={answer.author} agents={agents} />
        <div className="chat__task-words">
          <p className="chat__task-title">{title}</p>
          <p className="chat__task-line">
            <span className="chat__task-who">{answer.author ?? 'Agent'}</span>
            <span className="chat__status" role="status" aria-label={status ?? 'Thinking'}>
              <Typed text={status ?? ''} />
            </span>
          </p>
        </div>
        {steps.length > 0 && <StepsToggle steps={steps} open={open} press={toggle} />}
        {request !== undefined && <StopButton stop={() => stop(request)} />}
      </div>
      <Fold open={open && steps.length > 0}>
        <TaskSteps steps={steps} time_of={time_of} close={() => open_set(false)} />
      </Fold>
    </li>
  )
}

type ToggleProps = { steps: readonly WorkStep[]; open: boolean; press: () => void }

// How many steps there have been, turning to the caret that closes them once they are open.
function StepsToggle({ steps, open, press }: ToggleProps) {
  assert(steps.length > 0, 'only steps open')
  return (
    <button
      type="button"
      className={open ? 'chat__task-close' : 'chat__work-count'}
      aria-expanded={open}
      aria-label={`${open ? 'Hide' : 'Show'} ${counted(steps)}`}
      onClick={(event) => {
        event.stopPropagation()
        press()
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {open ? (
        icon_fold
      ) : (
        <>
          {counted(steps)} {icon_fold}
        </>
      )}
    </button>
  )
}

type StepsProps = { steps: readonly WorkStep[]; time_of: TimeOf; close(): void }

// Every step with its time under the row, newest last and still being written. A touch on them
// closes them, as the caret does.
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
