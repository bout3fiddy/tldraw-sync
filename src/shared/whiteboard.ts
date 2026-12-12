// What a linked board and its host agree on: the protocol number, who may speak for a board,
// and the durable requests an iPad sends. The number is one constant, so the host and the board
// change it in one place. It changes whenever a request or a publish means something new.

import type { BoardMember } from './board_member'
import { assert } from './assert'

import { crop_ref_valid, crops_valid, pictures_count_max, type CropRef } from './chat_crop'
import { voice_ref_valid, type VoiceRef } from './chat_voice'
import { video_ref_valid, type VideoRef } from './chat_video'
import type { Selection } from './chat_selection'
import type { DocumentRecord } from './document_hash'
import { page_id_pattern } from './take'
import { page_name_clean } from './page_name'

// Protocol 4: every Send is a sketch_notify. Absent or true include_sketch retains the legacy
// whole-board meaning. False never shares the board: only words and any explicit selection go.
export const whiteboard_protocol = 4

export const owner_pattern = /^[a-zA-Z0-9_-]{1,128}$/
export const credential_pattern = /^[0-9a-f]{64}$/

// The one kind of request a board queues. The note says what is wanted, in the person's words.
export const event_kinds = ['sketch_notify'] as const
export type EventKind = (typeof event_kinds)[number]

// Kinds an older board queued. A journal may still hold them, and a message in the chat may
// still name them. They are never queued again and never handed to a host: see `BoardEvents`.
export const event_kinds_retired = ['interpret_request'] as const
export const event_kinds_stored = [...event_kinds, ...event_kinds_retired] as const
export type EventKindStored = (typeof event_kinds_stored)[number]

export const event_states = ['queued', 'received', 'working', 'updated', 'failed'] as const
export type EventState = (typeof event_states)[number]
export const event_state_terminal = (state: EventState) => state === 'updated' || state === 'failed'

// A durable request and what became of it. `message` is a short status line while the agent
// works, and the agent's answer for the pad once the request has ended. The board alone fills
// `shapes_count`, `revision_sent`, `revision_answered`, `answer_seq` and `answered_at_ms`; a
// host never sees them.
export type BoardEvent = {
  claim?: BoardMember
  id: string
  kind: EventKindStored
  sketch_hash: string
  created_at_ms: number
  state: EventState

  // Journal only. Missing on older requests, which may already have reached a host.
  unpolled?: true
  interrupted?: true

  // The person stopped it before it was answered. Its message is then `stopped_message`.
  stopped?: true

  // What the agent asks the person before it goes on, while the request is open.
  question?: Question
  message?: string

  // The answer as far as it is written, while the agent is still writing it.
  draft?: string

  // What the person said in the recording, as the agent heard it. Kept with the request.
  heard?: string

  // Each thing the agent said it was doing, in order, with when it said it. Kept with the
  // request after it ends, so the work can be read back.
  steps?: readonly WorkStep[]

  // What the agent told the person while it worked, before its answer, each with when: an
  // answer in several messages. The chat shows each on its own, with the work between them.
  said?: readonly WorkStep[]
  text?: string
  request_id?: string

  // The page of the board the person was on when they sent it: each device turns its own.
  page?: string

  // That page's name when it was sent, as every screen shows it, from the board's own page.
  page_name?: string
  include_sketch?: boolean
  crop?: CropRef

  // The second to tenth pictures of the message. Only beside `crop`, which is the first.
  crops?: CropRef[]
  voice?: VoiceRef

  // A video the person filmed or chose, kept as a file of its own until the request ends.
  video?: VideoRef
  selection?: Selection
  selected_shapes?: DocumentRecord[]
  shapes_count?: number
  revision_sent?: number
  revision_answered?: number

  // The page the agent drew on, kept after the revision leaves the undo journal.
  canvas_page?: string
  prior_answers?: number
  answer_seq?: number
  answered_at_ms?: number

  // What was asked, in a few words: the agent names it on the first line of its answer
  // (`answer_titled`), and Home tracks the request by it.
  title?: string

  // When the person ticked the answer as checked, on any of their devices. Once it has ended.
  checked_at_ms?: number

  // A request one agent asked another: only `to` takes it, and its answer goes back to `by`.
  // It stays out of the person's chat. `hops` counts the agents' requests that led to it.
  asked?: Asked
}

// `board` is the asker's board when that is another board of the same project: the request
// waits on the board of the agent asked, and `by` is a member of `board`, not of this one.
export type Asked = {
  readonly by: BoardMember
  readonly to: BoardMember
  readonly hops: number
  readonly board?: string
}

// How long a chain of agents asking agents may grow: a fourth request in a row is refused, so
// two agents can never ask each other round for ever.
export const asked_hops_max = 3

export const request_size_bytes_max = 16 * 1024
export const request_id_pattern = /^[\da-f]{8}-[\da-f]{4}-7[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/
export const text_code_points_max = 4000
const text_controls = /[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]/u

export const request_text_valid = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= 2 * text_code_points_max &&
  [...value].length <= text_code_points_max &&
  !text_controls.test(value)

// The agent's answer: the same characters a note may use, at most 16 KiB of UTF-8.
export const reply_size_bytes_max = 16 * 1024
export const reply_text_valid = (value: unknown): value is string =>
  request_text_valid(value) &&
  value.trim().length > 0 &&
  new TextEncoder().encode(value).length <= reply_size_bytes_max

export type EventRequest = Pick<
  BoardEvent,
  | 'request_id'
  | 'text'
  | 'page'
  | 'page_name'
  | 'include_sketch'
  | 'selection'
  | 'crop'
  | 'crops'
  | 'voice'
  | 'video'
>


export const events_count_max = 64

// A status line while the agent works. An answer is bounded by `reply_text_valid` instead.
export const message_length_max = 280

// A question an agent puts to the person on a request it holds, with the choices to answer it:
// most often whether it may run a command. The person's choice is kept with it by its index.
export type Question = {
  key: string
  text: string
  detail?: string
  shell?: true
  folder?: string
  choices: string[]
  chosen?: number
}

export const question_choices_max = 4
const question_detail_max = 2000
const words_short = (value: unknown, max: number) =>
  typeof value === 'string' &&
  value.trim() !== '' &&
  [...value].length <= max &&
  request_text_valid(value)

const choice_valid = (chosen: unknown, count: number) =>
  Number.isSafeInteger(chosen) && (chosen as number) >= 0 && (chosen as number) < count

export function question_valid(value: unknown): value is Question {
  assert(question_choices_max >= 2, 'a question offers a choice')
  const q = value as Record<string, unknown> | null

  if (!q || typeof q !== 'object' || Array.isArray(q)) return false

  const known = ['key', 'text', 'detail', 'shell', 'folder', 'choices', 'chosen']
  const choices = q.choices
  return (
    Object.keys(q).every((key) => known.includes(key)) &&
    typeof q.key === 'string' &&
    /^[0-9a-f-]{36}$/.test(q.key) &&
    words_short(q.text, 80) &&
    (q.detail === undefined || words_short(q.detail, question_detail_max)) &&
    (q.shell === undefined || (q.shell === true && q.detail !== undefined)) &&
    (q.folder === undefined || words_short(q.folder, 80)) &&
    Array.isArray(choices) &&
    choices.length >= 2 &&
    choices.length <= question_choices_max &&
    choices.every((choice) => words_short(choice, 24)) &&
    new Set(choices).size === choices.length &&
    (q.chosen === undefined || choice_valid(q.chosen, choices.length))
  )
}

// What a stopped request says where its answer would be.
export const stopped_message = 'Stopped.'

// Said under a request whose turn went on with the person's next message: its answer is the
// next one's.
export const carried_message = 'Carried on with your next message; the answer is under it.'

// What a retired request is told when it is closed without being run.
export const retired_message = 'Interpret was retired. Send again and say what you want.'

export const whiteboard_path = '/api/whiteboard/'
export type Binding = { session: string; owner: string; token: string; generation?: string }

// The header a Mac stage sends, from this machine only, to be handed its board's chat key.
export const header_board_stage = 'x-board-stage'

// One status line an agent gave while working, and when the board was told.
export type WorkStep = { readonly at_ms: number; readonly text: string }

// A request keeps its newest steps: the oldest are let go first.
export const work_steps_max = 50

export function work_steps_valid(value: unknown): value is readonly WorkStep[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > work_steps_max) return false

  return value.every(
    (step: Partial<WorkStep> | null, index) =>
      step !== null &&
      typeof step === 'object' &&
      Object.keys(step).length === 2 &&
      Number.isSafeInteger(step.at_ms) &&
      step.at_ms! >= (index === 0 ? 0 : (value[index - 1] as WorkStep).at_ms) &&
      typeof step.text === 'string' &&
      step.text.length > 0 &&
      step.text.length <= message_length_max,
  )
}

// The steps of a request once the agent has said one more thing it is doing.
export function work_steps_added(
  steps: readonly WorkStep[] | undefined,
  text: string,
  now_ms: number,
): readonly WorkStep[] {
  assert(text.length > 0 && text.length <= message_length_max, 'a step is a status line')
  const last_ms = steps?.at(-1)?.at_ms ?? 0
  const next = [...(steps ?? []), { at_ms: Math.max(now_ms, last_ms), text }]
  const kept = next.slice(-work_steps_max)
  assert(work_steps_valid(kept), 'kept steps are in order and bounded')
  return kept
}

// A request keeps the first of what its agent says while it works: the rest is its answer.
export const work_said_max = 12

export function work_said_valid(value: unknown): value is readonly WorkStep[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > work_said_max) return false

  return value.every(
    (said: Partial<WorkStep> | null, index) =>
      said !== null &&
      typeof said === 'object' &&
      Object.keys(said).length === 2 &&
      Number.isSafeInteger(said.at_ms) &&
      said.at_ms! >= (index === 0 ? 0 : (value[index - 1] as WorkStep).at_ms) &&
      typeof said.text === 'string' &&
      said.text !== '' &&
      reply_text_valid(said.text),
  )
}

// One more thing said while working. Past the most kept, it is let be: the answer holds it.
export function work_said_added(
  said: readonly WorkStep[] | undefined,
  text: string,
  now_ms: number,
): readonly WorkStep[] {
  assert(text !== '' && reply_text_valid(text), 'what is said is the text of an answer')
  const prior = said ?? []

  if (prior.length >= work_said_max) return prior

  const next = [...prior, { at_ms: Math.max(now_ms, prior.at(-1)?.at_ms ?? 0), text }]
  assert(work_said_valid(next), 'what is said is kept in order and bounded')
  return next
}

// An answer that repeats, at its start, what was said before it, as a bridge that keeps all
// its agent wrote gives it, keeps only what is new. What it does not repeat in order, it keeps
// whole. Said all before, the last said is the answer.
export function answer_after_said(
  said: readonly WorkStep[],
  answer: string,
): { said: readonly WorkStep[]; answer: string } {
  assert(said.length > 0 && answer !== '', 'an answer follows things said')
  let rest = answer.trimStart()

  for (const each of said) {
    const text = each.text.trim()

    if (!rest.startsWith(text)) return { said, answer }

    rest = rest.slice(text.length).trimStart()
    assert(rest.length < answer.length, 'each thing said takes words from the answer')
  }

  if (rest !== '') return { said, answer: rest }

  const last = said.at(-1)
  assert(last !== undefined, 'an answer after nothing said is the answer')
  return { said: said.slice(0, -1), answer: last.text }
}

// Whether a message fits the state it is sent with: a status line, or an answer.
export function event_message_valid(state: EventState, message: unknown): boolean {
  if (message === undefined) return true

  if (event_state_terminal(state)) return reply_text_valid(message)

  return typeof message === 'string' && message.length <= message_length_max
}

// An older protocol-4 host ignores selection fields and requires words for include_sketch:false.
// Give it a safe attachment label rather than an unreadable stream or a whole-board fetch.
// The receipt, journal and chat keep the actual note, including its absence.
export const delivery_text = (event: BoardEvent) =>
  event.selection && !event.text?.trim()
    ? 'Selected shapes attached. If unavailable, ask for an updated host. Do not fetch the board.'
    : event.text

export const request_page_valid = (page: unknown): page is string =>
  typeof page === 'string' && page_id_pattern.test(page)

const request_page_name_valid = (name: unknown): name is string =>
  typeof name === 'string' && page_name_clean(name) === name

// Words alone need words. A request with a recording, a picture, a video, a selection or a
// legacy sketch may have none. A recording, a picture or a video goes without a sketch or a
// selection, and each may go beside the others: what the person is talking about. More
// pictures than one are the first and the rest. A page it names is a page's id, and the name
// that page had goes only beside it.
export function event_request_complete(request: EventRequest): boolean {
  if (request.page !== undefined && !request_page_valid(request.page)) return false

  if (request.page_name !== undefined) {
    if (request.page === undefined || !request_page_name_valid(request.page_name)) return false
  }

  const alone = !request.selection && request.include_sketch === false
  const { crop, crops, video } = request
  const filmed = video === undefined || video_ref_valid(video)
  const pictured =
    crop === undefined
      ? crops === undefined
      : crop_ref_valid(crop) && (crops === undefined || crops_valid(crops, crop))

  if (request.voice !== undefined) {
    return voice_ref_valid(request.voice) && pictured && filmed && alone
  }

  if (crop !== undefined || crops !== undefined) {
    if (request.selection !== undefined) {
      return (
        request.include_sketch === false &&
        crops === undefined &&
        video === undefined &&
        pictured
      )
    }

    return pictured && filmed && alone
  }

  if (video !== undefined) return filmed && alone

  if (request.selection !== undefined) return request.include_sketch === false

  if (request.include_sketch !== false) return true

  return typeof request.text === 'string' && request.text.trim().length > 0
}

// Whether the recording, first picture and video a request carries are all of this board.
export const event_carried_here = (event: Partial<EventRequest>, session: string) =>
  [event.crop, event.voice, event.video].every((carried) => !carried || carried.session === session)

// The pictures of a request in the order they were attached. The first is `crop`.
export function event_pictures(event: Pick<BoardEvent, 'crop' | 'crops'>): CropRef[] {
  assert(event.crop !== undefined || event.crops === undefined, 'more pictures follow a first')
  const pictures = event.crop ? [event.crop, ...(event.crops ?? [])] : []
  assert(pictures.length <= pictures_count_max, 'a message carries a few pictures')
  return pictures
}

export function event_kind_retired(kind: unknown): boolean {
  const retired = event_kinds_retired.some((candidate) => candidate === kind)
  assert(!retired || !event_kinds.some((candidate) => candidate === kind), 'a kind is one or other')
  return retired
}

assert(Number.isInteger(whiteboard_protocol) && whiteboard_protocol > 0, 'a protocol is counted')
assert(retired_message.length <= message_length_max, 'the retirement notice fits a row')
assert(reply_text_valid(retired_message), 'the retirement notice is a valid answer')
assert(text_code_points_max * 4 <= reply_size_bytes_max, 'any valid answer fits in its bytes')
