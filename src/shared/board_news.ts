// What a board has answered lately, sent with the list of boards so the list can mark the
// ones that hold something unread. Which answers are unread is the reading device's own
// knowledge and stays there: the board sends only each late answer's place among its answers
// and the lane it is read in, never its words.

import { assert } from './assert'
import { addressed_to } from './addressed'
import { event_kind_retired, event_state_terminal, type EventState } from './whiteboard'

// A mark counts to nine and then says "9+": no reader needs more than the last ten.
export const news_answers_max = 10

export type NewsAnswer = readonly [seq: number, lane: string | null]
export type BoardNews = readonly NewsAnswer[]

// Whose conversation a line belongs to: the agent that took it or wrote it, else the agent
// it names. `taken_by` is undefined for a request nobody has taken. A board with fewer than
// two agents has no lanes.
export function lane_of(
  agents: readonly string[],
  taken_by: string | undefined,
  text: string | null | undefined,
): string | null {
  assert(Array.isArray(agents), 'the agents of a board are listed')

  if (agents.length < 2) return null

  if (taken_by !== undefined) return agents.includes(taken_by) ? taken_by : null

  const named = addressed_to(text ?? undefined, agents)
  assert(named === null || agents.includes(named), 'a lane is an agent of the board')
  return named
}

type Asked = {
  readonly kind: string
  readonly state: EventState
  readonly message?: string
  readonly answer_seq?: number
  readonly claim?: { readonly label: string }
  readonly text?: string
}
type Said = { readonly answer_seq: number; readonly author?: { readonly label: string } }

// The latest answers of one board, newest first: those that ended a request with words, and
// those an agent said unasked. They are the same answers the board's chat counts as unread.
export function board_news(
  events: readonly Asked[],
  messages: readonly Said[],
  agents: readonly string[],
): BoardNews {
  const answers: NewsAnswer[] = []
  assert(agents.every((agent) => agent.length > 0), 'an agent has a name')

  for (const event of events) {
    const ended = event_state_terminal(event.state) && event.message !== undefined
    const seq = event.answer_seq

    if (seq !== undefined && ended && !event_kind_retired(event.kind)) {
      answers.push([seq, lane_of(agents, event.claim?.label, event.text)])
    }
  }

  for (const message of messages) {
    assert(Number.isSafeInteger(message.answer_seq), 'what an agent says is counted')
    answers.push([message.answer_seq, lane_of(agents, message.author?.label ?? '', null)])
  }

  const news = answers.sort((a, b) => b[0] - a[0]).slice(0, news_answers_max)
  assert(news.length <= news_answers_max, 'only the latest answers are sent')
  assert(news.every(([seq]) => seq > 0), 'an answer has a place among the answers')
  assert(news.every(([, lane]) => lane === null || agents.includes(lane)), 'a lane is an agent')
  return news
}

const answer_valid = (value: unknown): value is NewsAnswer =>
  Array.isArray(value) &&
  value.length === 2 &&
  Number.isSafeInteger(value[0]) &&
  value[0] > 0 &&
  (value[1] === null || (typeof value[1] === 'string' && value[1].length > 0))

// Read by the page from the network: every board's news is checked before it is counted.
export function news_valid(value: unknown): value is Readonly<Record<string, BoardNews>> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false

  return Object.values(value).every(
    (news) => Array.isArray(news) && news.length <= news_answers_max && news.every(answer_valid),
  )
}
