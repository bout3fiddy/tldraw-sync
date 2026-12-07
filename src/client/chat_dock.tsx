// The dock: what the agents are doing, in one place just above the composer. An agent's line
// stands here from when it takes a request until the first words of its answer come, and then
// the answer takes its place in the thread, under the request, where it stays. The person sees
// what is happening without scrolling up to the request it is for. Several agents at work
// stand one above another, oldest at the top, each in its colour.

import { assert } from '../shared/assert'
import type { WorkStep } from '../shared/whiteboard'
import { agent_tint } from './agent_color'
import { AgentDisc } from './agent_disc'
import type { Answer, Entry } from './chat_thread'
import { Typed, WorkLine } from './chat_work'

const no_steps: readonly WorkStep[] = []

// An answer whose agent is at work and has not yet begun to write it stands in the dock.
export const work_docked = (entry: Entry): boolean =>
  entry.type === 'answer' && entry.writing === true && entry.text === ''

// An answer waiting on what its agent asked: the question stays in the thread to be answered.
export const asking = (entry: Entry): boolean =>
  entry.type === 'answer' && entry.question !== undefined && entry.question.chosen === undefined

type DockProps = {
  answers: readonly Answer[]
  agents: readonly string[]
  stop: (id: string) => void
  time_of: (ms: number) => string
}

export function WorkDock({ answers, agents, stop, time_of }: DockProps) {
  assert(answers.every(work_docked), 'only work not yet written stands in the dock')

  if (answers.length === 0) return null

  return (
    <section className="chat__dock" aria-label="At work">
      <ul className="chat__lane">
        {answers.map((answer) => (
          <DockLine
            key={answer.key}
            answer={answer}
            agents={agents}
            stop={stop}
            time_of={time_of}
          />
        ))}
      </ul>
    </section>
  )
}

type LineProps = Omit<DockProps, 'answers'> & { answer: Answer }

// One agent's line: its disc and name, what it says it is doing, its steps and Stop.
function DockLine({ answer, agents, stop, time_of }: LineProps) {
  const request = answer.request
  // While it waits on what it asked, the line says so, over its last step.
  const status = asking(answer) ? 'Waiting for you' : answer.status
  const who = (
    <>
      <AgentDisc name={answer.author} agents={agents} />
      {answer.author ?? 'Agent'}
    </>
  )
  return (
    <li
      className="chat__dock-line"
      data-work={answer.at_work ? 'working' : 'taken'}
      aria-busy="true"
      style={agent_tint(answer.author, agents)}
    >
      <WorkLine
        steps={answer.steps ?? no_steps}
        time_of={time_of}
        who={who}
        {...(request !== undefined && { stop: () => stop(request) })}
      >
        <p className="chat__status" role="status" aria-label={status ?? 'Thinking'}>
          <Typed text={status ?? ''} />
        </p>
      </WorkLine>
    </li>
  )
}
