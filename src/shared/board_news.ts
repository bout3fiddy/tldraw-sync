// What a board has answered lately, sent with the list of boards so the list can mark the
// ones that hold something unread. Which answers are unread is the reading device's own
// knowledge and stays there: the board sends only each late answer's place among its answers
// and the lane it is read in, never its words.

import { assert } from './assert'
import { addressed_to } from './addressed'
import { member_chat } from './board_member'
import { event_kind_retired, event_state_terminal, type EventState } from './whiteboard'

// A mark counts to nine and then says "9+": no reader needs more than the last ten.
export const news_answers_max = 10

export type NewsAnswer = readonly [seq: number, lane: string | null]
export type BoardNews = readonly NewsAnswer[]

// The board's agents now, as their chats know them: each by its name, with the chat it carries
// on when it carries on one another agent began.
export type Who = { readonly label: string; readonly chat?: string }
export type Joined = readonly Who[]

// Which chat a line is in, named as it is read: by the agent in that chat now, else by the
// agent that began it. A line is in the chat of the agent that took it or wrote it, even after
// that agent has left, else in the chat of the agent here it names. `taken_by` is undefined
// for a request nobody has taken; one of those that names no agent here is in no chat.
export function lane_of(
  joined: Joined,
  taken_by: Who | undefined,
  text: string | null | undefined,
): string | null {
  assert(Array.isArray(joined), 'the agents of a board are listed')
  const labels = joined.map((who) => who.label)
  assert(new Set(labels).size === labels.length, 'each agent here is named once')
  const named =
    taken_by === undefined
      ? joined.find((who) => who.label === addressed_to(text ?? undefined, labels))
      : taken_by

  if (named === undefined) return null

  const chat = member_chat(named)
  const here = joined.find((who) => member_chat(who) === chat)
  assert(here === undefined || member_chat(here) === chat, 'a chat is read by its agent here')
  return here?.label ?? chat
}

type Asked = {
  readonly kind: string
  readonly state: EventState
  readonly message?: string
  readonly answer_seq?: number
  readonly claim?: Who
  readonly text?: string
}
type Said = { readonly answer_seq: number; readonly author?: Who }

// The latest answers of one board, newest first: those that ended a request with words, and
// those an agent said unasked. They are the same answers the board's chat counts as unread.
export function board_news(
  events: readonly Asked[],
  messages: readonly Said[],
  joined: Joined,
): BoardNews {
  const answers: NewsAnswer[] = []
  assert(joined.every((who) => who.label.length > 0), 'an agent has a name')

  for (const event of events) {
    const ended = event_state_terminal(event.state) && event.message !== undefined
    const seq = event.answer_seq

    if (seq !== undefined && ended && !event_kind_retired(event.kind)) {
      answers.push([seq, lane_of(joined, event.claim, event.text)])
    }
  }

  for (const message of messages) {
    assert(Number.isSafeInteger(message.answer_seq), 'what an agent says is counted')
    answers.push([message.answer_seq, lane_of(joined, message.author, null)])
  }

  const news = answers.sort((a, b) => b[0] - a[0]).slice(0, news_answers_max)
  assert(news.length <= news_answers_max, 'only the latest answers are sent')
  assert(news.every(([seq]) => seq > 0), 'an answer has a place among the answers')
  assert(news.every(([, lane]) => lane === null || lane.length > 0), 'a lane is named')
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
