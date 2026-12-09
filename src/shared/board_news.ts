// What a board has answered lately, sent with the list of boards so the list can mark the
// ones that hold something unread. Which answers are unread is the reading device's own
// knowledge and stays there: the board sends only each late answer's place among its answers
// and the chat it is in, never its words.

import { assert } from './assert'
import { addressed_to } from './addressed'
import { chats_by_id, member_chat, type BoardMember, type ChatsRead } from './board_member'
import { event_kind_retired, event_state_terminal, type EventState } from './whiteboard'

// A mark counts to nine and then says "9+": no reader needs more than the last ten.
export const news_answers_max = 10

export type NewsAnswer = readonly [seq: number, chat: string | null]
export type BoardNews = readonly NewsAnswer[]

// The board's agents now, as their chats know them: each by its id and name, with the chat it
// carries on when it carries on one another agent began.
export type Who = BoardMember
export type Joined = readonly Who[]

// Which chat a line is in, by the id of the agent that began it, a name that never changes. A
// line is in the chat of the agent that took it or wrote it, even after that agent has left,
// else in the chat of the agent here it names. `taken_by` is undefined for a request nobody has
// taken; one of those that names no agent here is in no chat.
export function chat_of(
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

  return named === undefined ? null : member_chat(named)
}

// Which chat a line is in, named as it is read: by the agent in that chat now, else by the id of
// the agent that began it.
export function lane_of(
  joined: Joined,
  taken_by: Who | undefined,
  text: string | null | undefined,
): string | null {
  const chat = chat_of(joined, taken_by, text)
  return chat === null ? null : lane_named(joined, chat)
}

// A chat, by the id of the agent that began it, as it is read: by its agent here, else by that id.
export function lane_named(joined: Joined, chat: string): string {
  assert(chat.length > 0, 'a chat is named')
  const here = joined.find((who) => member_chat(who) === chat)
  assert(here === undefined || member_chat(here) === chat, 'a chat is read by its agent here')
  return here?.label ?? chat
}

// The chat a lane reads, by the id of the agent that began it: the chat of the agent here by
// that name, else the lane itself, which is then that id. The inverse of lane_named.
export function lane_chat(joined: Joined, lane: string): string {
  assert(lane.length > 0, 'a lane is named')
  const here = joined.find((who) => who.label === lane)
  return here === undefined ? lane : member_chat(here)
}

// The members of a board's lines and its agents here, each read with its chat named by id.
export function chats_heard(
  lines: readonly { readonly claim?: Who; readonly author?: Who }[],
  joined: Joined,
): ChatsRead {
  const heard = lines.flatMap(({ claim, author }) => [claim, author].filter((one) => !!one))
  assert(heard.length <= 2 * lines.length, 'a line has at most its taker and its writer')
  return chats_by_id([...heard, ...joined])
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
// those an agent said unasked, each with its chat by id, as a device keeps what it has read.
// They are the same answers the board's chat counts as unread.
export function board_news(
  events: readonly Asked[],
  messages: readonly Said[],
  joined: Joined,
): BoardNews {
  const answers: NewsAnswer[] = []
  const read = chats_heard([...events, ...messages], joined)
  const here = joined.map(read)
  assert(here.length === joined.length, 'every agent here is read')

  for (const event of events) {
    const ended = event_state_terminal(event.state) && event.message !== undefined
    const seq = event.answer_seq

    if (seq !== undefined && ended && !event_kind_retired(event.kind)) {
      answers.push([seq, chat_of(here, event.claim && read(event.claim), event.text)])
    }
  }

  for (const message of messages) {
    assert(Number.isSafeInteger(message.answer_seq), 'what an agent says is counted')
    answers.push([message.answer_seq, chat_of(here, message.author && read(message.author), null)])
  }

  const news = answers.sort((a, b) => b[0] - a[0]).slice(0, news_answers_max)
  assert(news.length <= news_answers_max, 'only the latest answers are sent')
  assert(news.every(([seq]) => seq > 0), 'an answer has a place among the answers')
  assert(news.every(([, chat]) => chat === null || chat.length > 0), 'a chat is named')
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
