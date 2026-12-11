// An answer in several messages, as a track: each thing the agent told the person while it
// worked is a stop on a line, with its time, and the work between two stops lies on the line
// between them, folded to its count, which opens into its steps. The answer is the last stop.
// While the agent still works, the track ends at the stop it is on: what it is doing now, and
// Stop. An answer told all at once has no track: it stands as it always has.

import { assert } from '../shared/assert'
import type { WorkStep } from '../shared/whiteboard'
import { AnswerText } from './chat_message'
import type { Answer } from './chat_thread'
import { StopButton, Typed, WorkDone } from './chat_work'

// A stop on the track: the steps that led to it, and what was told there, with when.
export type Leg = { readonly steps: readonly WorkStep[]; readonly at_ms: number; text: string }

// The said and the answer, each with the steps since the stop before it. Steps after the last
// stop, while the agent still works, lead to the stop it is on: `ahead`.
export function track_legs(
  said: readonly WorkStep[],
  steps: readonly WorkStep[],
  answer: { text: string; at_ms: number } | null,
): { legs: Leg[]; ahead: readonly WorkStep[] } {
  const stops = answer === null ? [...said] : [...said, answer]
  const legs: Leg[] = []
  let from = 0

  for (const stop of stops) {
    let to = from

    while (to < steps.length && steps[to]!.at_ms <= stop.at_ms) to += 1

    legs.push({ steps: steps.slice(from, to), at_ms: stop.at_ms, text: stop.text })
    from = to
  }

  const ahead = steps.slice(from)
  assert(
    legs.reduce((sum, leg) => sum + leg.steps.length, 0) + ahead.length === steps.length,
    'every step lies on one leg of the track',
  )
  return { legs, ahead }
}

const no_steps: readonly WorkStep[] = []

type TrackProps = {
  answer: Answer
  said: readonly WorkStep[]
  time_of: (ms: number) => string
  stop?: (id: string) => void
}

export function AnswerTrack({ answer, said, time_of, stop }: TrackProps) {
  const writing = answer.writing === true
  const final = writing || answer.text === '' ? null : { text: answer.text, at_ms: answer.at_ms }
  const { legs, ahead } = track_legs(said, answer.steps ?? no_steps, final)
  const last = legs.length - 1
  const request = answer.request

  return (
    <ol className="chat__track" aria-label="Messages">
      {legs.map((leg, index) => (
        <li
          key={`${leg.at_ms}:${index}`}
          className="chat__stop"
          data-last={!writing && index === last}
        >
          {leg.steps.length > 0 && (
            <WorkDone steps={leg.steps} ended_ms={leg.at_ms} time_of={time_of} />
          )}
          <p className="chat__stop-head">
            <span className="chat__stop-mark" aria-hidden="true" />
            <time>{time_of(leg.at_ms)}</time>
          </p>
          <AnswerText text={leg.text} />
        </li>
      ))}
      {writing && (
        <li className="chat__stop chat__stop--now" data-at-work={answer.at_work === true}>
          {ahead.length > 0 && <WorkSoFar count={ahead.length} />}
          <p className="chat__stop-head">
            <span className="chat__stop-mark" aria-hidden="true" />
            <span className="chat__stop-now">
              <Typed text={answer.status ?? 'At work'} />
              <span className="visually-hidden">{answer.status ?? 'At work'}</span>
            </span>
            {stop && request !== undefined && <StopButton edged stop={() => stop(request)} />}
          </p>
        </li>
      )}
    </ol>
  )
}

// The steps since the last stop, while they still go on: only how many.
function WorkSoFar({ count }: { count: number }) {
  assert(count > 0, 'work so far has steps')
  return (
    <span className="chat__stop-work">
      {count} {count === 1 ? 'step' : 'steps'}
    </span>
  )
}
