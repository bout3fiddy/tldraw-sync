import { addressed_to } from '../shared/addressed'
import { createHash } from 'node:crypto'
import { selection_delivery_valid, selection_equal } from '../shared/chat_selection'
import { assert, AssertionError } from '../shared/assert'
import { chat_waiters_max, document_hash_pattern } from '../shared/constants'
import { pictures_count_max } from '../shared/chat_crop'
import { video_same, type VideoRef } from '../shared/chat_video'
import {
  event_kind_retired,
  event_kinds_stored,
  event_pictures,
  event_request_complete,
  asked_hops_max,
  event_state_terminal,
  event_states,
  events_count_max,
  message_length_max,
  type Asked,
  type BoardEvent,
  reply_text_valid,
  request_id_pattern,
  request_page_valid,
  request_size_bytes_max,
  request_text_valid,
  work_steps_added,
  work_steps_valid,
  work_said_added,
  work_said_valid,
  answer_after_said,
  type WorkStep,
  retired_message,
  stopped_message,
  question_valid,
  type Question,
  type EventRequest,
  type EventKind,
  type EventState,
} from '../shared/whiteboard'
import { agent_message_valid, agent_messages_max, type AgentMessage } from '../shared/board_chat'
import { answer_titled, title_valid } from '../shared/agent_marks'
import { envelope_decode, envelope_encode, event_journal_bytes_max, StorageError } from './storage'
import type { Disk } from './storage'
import { asks_kept_add, asks_kept_read, asks_kept_write } from './board_asks_kept'
import { asks_kept_max, type AskKept } from '../shared/board_asks'

import {
  crop_images_read,
  crop_log_size,
  crop_log_max,
  image_keys,
  picture_beside_key,
  picture_key,
  type CropImages,
} from './crop_images'

import { initial_member, member_valid, type BoardMember } from '../shared/board_member'
import { board_id_pattern } from '../shared/board_session'
import { takes_named } from '../shared/take'

// Before explicit claims, a polled event could only have reached the initial binding.
const lane = (event: BoardEvent) => (event.unpolled ? null : (event.claim?.id ?? 'initial'))

const expose = (event: BoardEvent, claim?: BoardMember): BoardEvent => {
  assert(event.unpolled === true && event.state === 'queued', 'only fresh work acquires a consumer')
  const { unpolled: _, ...receipt } = event
  assert(!receipt.claim, 'queue admission never chooses an agent')
  return claim ? { ...receipt, claim } : receipt
}
const file = 'events.state'
const event_keys = new Set([
  'id',
  'kind',
  'sketch_hash',
  'created_at_ms',
  'state',
  'message',
  'draft',
  'heard',
  'steps',
  'said',
  'request_id',
  'text',
  'page',
  'page_name',
  'include_sketch',
  'selection',
  'selected_shapes',
  'crop',
  'crops',
  'voice',
  'video',
  'shapes_count',
  'revision_sent',
  'revision_answered',
  'canvas_page',
  'prior_answers',
  'answer_seq',
  'answered_at_ms',
  'title',
  'checked_at_ms',
  'unpolled',
  'interrupted',
  'stopped',
  'question',
  'claim',
  'asked',
])

type StoredMessage = AgentMessage & { key: string }
type MessageLog = { messages: readonly StoredMessage[]; retired_through_ms: number }
const empty_log: MessageLog = { messages: [], retired_through_ms: -1 }
const count_max = 2 ** 48
const terminal = event_state_terminal

// What the board knows when it queues a request: the canvas revision then, and how many
// shapes the sketch held when the sketch goes with it.
export type EventContext = {
  shared?: boolean
  png?: string
  picture?: string

  // The second to tenth pictures, in order, as `crops` names them.
  more?: readonly string[]
  revision_sent: number
  shapes_count?: number
  selected_shapes?: BoardEvent['selected_shapes']
}

// The conversation of one board, for the private chat route. `changes_count` moves on every
// write, so a reader can tell in one number whether anything changed. `answers_count` is the
// number of answers ever given; each answer carries its own place in that count.
export type EventsChat = {
  readonly changes_count: number
  readonly answers_count: number
  readonly messages: readonly StoredMessage[]
  readonly events: readonly BoardEvent[]
}

type AnswerStamp = {
  revision: number
  now_ms: number
  page?: (event: BoardEvent) => string | undefined
}

const answer_stamp = (event: BoardEvent, answered: AnswerStamp) => {
  const page = answered.page?.(event)
  return {
    revision_answered: answered.revision,
    answered_at_ms: answered.now_ms,
    ...(page !== undefined && { canvas_page: page }),
  }
}

type Counts = { retired_through_ms: number; answers_count: number; changes_count: number }

// Applying the cut consumes one more change number, even before the next journal write.
export const handoff_change_max = count_max - 2
export type HandoffCut = { change: number; digest: string }

// The words a request keeps as it is told: an answer that ends it and begins with its title is
// kept without it, and the title beside it (`answer_titled`).
function words_kept(told: string | undefined, ending: boolean): Partial<BoardEvent> {
  if (told === undefined) return {}

  const { title, body } = ending ? answer_titled(told) : { title: null, body: told }
  assert(body.length <= told.length, 'a title only takes words away')
  assert(title === null || (ending && title_valid(title)), 'only an ending is titled')
  return title === null ? { message: body } : { message: body, title }
}

// Whether a request may move from one state to another: never back, nor out of an end.
function state_moves(from: EventState, to: EventState): boolean {
  assert(from !== to || !terminal(from), 'an end told again is settled before')

  if (terminal(from) || to === 'queued') return false

  if (from === 'queued' && to !== 'received') return false

  return !(from === 'working' && !terminal(to) && to !== 'working')
}

// What is said while working is kept as an answer's words are, without its title.
function said_kept(prior: readonly WorkStep[] | undefined, said: string, now_ms: number) {
  assert(said !== '' && now_ms > 0, 'what is said has words and a time')
  const { body } = answer_titled(said)
  const kept = body.trim() === '' ? prior : work_said_added(prior, body.trim(), now_ms)
  assert(kept === undefined || kept.length >= (prior?.length ?? 0), 'nothing said is lost')
  return kept
}

// What is kept of the agent's words: one more thing said, and an answer after things said keeps
// only what it adds to them.
function said_words(
  kept: Partial<BoardEvent>,
  before: readonly WorkStep[] | undefined,
  { ending, now_ms, said: spoken }: { ending: boolean; now_ms: number; said?: string },
): { kept: Partial<BoardEvent>; said: readonly WorkStep[] | undefined } {
  assert(!(ending && spoken !== undefined), 'nothing is said with an answer')
  const said = spoken === undefined ? before : said_kept(before, spoken, now_ms)

  if (!ending || said === undefined || kept.message === undefined) return { kept, said }

  const after = answer_after_said(said, kept.message)
  assert(after.answer !== '', 'an answer after things said still has words')
  assert(after.said.length >= said.length - 1, 'an answer takes at most the last thing said')
  return {
    kept: { ...kept, message: after.answer },
    said: after.said.length === 0 ? undefined : after.said,
  }
}

// The same answer told again, as a retry does: the words kept the first time.
const told_again = (prior: BoardEvent, message?: string) => {
  const kept = words_kept(message, true).message

  if (kept === undefined || prior.said === undefined) return kept === prior.message

  return kept === prior.message || answer_after_said(prior.said, kept).answer === prior.message
}

export class BoardEvents {
  private constructor(
    private disk: Disk,
    private events: readonly BoardEvent[],
    private counts: Counts,
    private log = empty_log,
    private images: CropImages = new Map(),
  ) {}

  // Videos a handoff let go of when the journal was opened. Their files go with the next
  // journal write, as the handoff itself is written then: an inspection never removes one.
  private videos_released = new Set<string>()

  // The videos the board's canvas shows, which stay when the requests that named them end.
  private videos_shown: () => ReadonlySet<string> = () => new Set()

  // Readers holding a question until the conversation changes. Nothing durable: a restart
  // answers them all by closing their connections.
  private readonly watchers = new Set<() => void>()

  // The board's agents, as the registry last listed them. Nothing durable: a message is for
  // the agent it names only while an agent of that name is on the board.
  private staff: readonly BoardMember[] = []
  private attending: (member: string) => boolean = () => false

  staffed(members: readonly BoardMember[], attending: (member: string) => boolean) {
    assert(members.length <= count_max, 'a roster is bounded')
    assert(members.every(member_valid), 'a roster lists members')
    this.staff = members
    this.attending = attending
  }

  // Whether this agent may take the request: one agent asked of another is that one's alone;
  // the person's names no agent of the board, or names this one.
  private open_to(event: BoardEvent, member: string): boolean {
    if (event.asked) return event.asked.to.id === member

    const labels = this.staff.map((m) => m.label)
    const named = addressed_to(event.text, labels)
    assert(named === null || labels.includes(named), 'a request names a current agent')
    return named === null || this.staff.find((m) => m.label === named)!.id === member
  }

  static open(disk: Disk, cut?: HandoffCut): BoardEvents {
    const journal = BoardEvents.read(disk, cut)
    journal.retire_outstanding()
    return journal
  }

  // The person's asks whose requests the board has let go of (board_asks_kept.ts). Null when
  // the file could not be read: Home then counts only what the requests hold, and the file is
  // left as it is to be looked at, never written over.
  private kept: readonly AskKept[] | null = []

  asks_kept(): readonly AskKept[] {
    assert(this.kept === null || this.kept.length <= asks_kept_max, 'the history is bounded')
    assert(this.events.length <= events_count_max, 'the requests are bounded')
    return this.kept ?? []
  }

  // A request of the person's is let go of: its ask is kept first, so a write that fails
  // after leaves it in both places, never in neither.
  private asks_keep(retired: BoardEvent): void {
    assert(terminal(retired.state), 'only an ended request is let go of')

    if (this.kept === null || retired.asked !== undefined) return

    const next = asks_kept_add(this.kept, retired)
    asks_kept_write(this.disk, next)
    this.kept = next
    assert(this.kept.some((one) => one.id === retired.id), 'the ask is kept')
  }

  private asks_load(): void {
    try {
      this.kept = asks_kept_read(this.disk)
    } catch (error) {
      if (!(error instanceof StorageError)) throw error

      console.error(`${error.message} Home counts only the last requests; check the file.`)
      this.kept = null
    }

    assert(this.kept === null || this.kept.length <= asks_kept_max, 'the history read is bounded')
  }

  static read(disk: Disk, cut?: HandoffCut): BoardEvents {
    const bytes = disk.read(file)

    if (!bytes) {
      if (cut) throw new StorageError('Missing event journal after handoff.')

      const empty = new BoardEvents(disk, [], counts_empty())
      empty.asks_load()
      return empty
    }

    if (bytes.length > event_journal_bytes_max) {
      throw new StorageError('Oversized event journal.')
    }

    const decoded = envelope_decode(bytes, 'events')

    if (!decoded.ok) throw new StorageError('Damaged event journal.')

    let items: unknown

    try {
      items = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload))
    } catch {
      throw new StorageError('Event journal is not JSON.')
    }

    const legacy = Array.isArray(items)
    const counts = legacy ? counts_empty() : counts_read(items)
    const listed = legacy ? items : (items as { events?: unknown }).events
    const events = events_read(listed, legacy)
    const answered = events.flatMap((event) => (event.answer_seq ? [event.answer_seq] : []))

    const log = messages_read((items as { agent_chat?: unknown }).agent_chat)
    answered.push(...log.messages.map((message) => message.answer_seq))

    if (events.some((event) => (event.prior_answers ?? 0) > counts.answers_count)) {
      throw new StorageError('Request is ordered past the last answer.')
    }

    if (answered.some((seq) => seq > counts.answers_count)) {
      throw new StorageError('An answer is numbered past the count.')
    }

    if (new Set(answered).size !== answered.length) throw new StorageError('Duplicate answer.')

    const images = crop_images_read((items as { crops?: unknown }).crops, events)

    const journal = new BoardEvents(disk, events, counts, log, images)
    journal.asks_load()

    if (cut) journal.apply_handoff(cut)

    return journal
  }

  // A request of a kind this board no longer runs, still waiting from before an upgrade, is
  // closed here before any host can be handed it. It is never executed: it ends as failed,
  // with a line for the person who sent it, and keeps its place and its replay key.
  private retire_outstanding(): void {
    const waiting = (event: BoardEvent) => event_kind_retired(event.kind) && !terminal(event.state)

    if (!this.events.some(waiting)) return

    const next = this.events.map((event) =>
      waiting(event) ? { ...event, state: 'failed' as const, message: retired_message } : event,
    )
    assert(next.length === this.events.length, 'retiring removes no request')
    assert(next.every(event_valid), 'retired requests are replayable')
    this.commit(next)
    assert(!this.outstanding().some((event) => event_kind_retired(event.kind)), 'none is left')
  }

  // Membership commits in the registry first. Reconcile before serving a cached or reopened room.
  reconcile(members: readonly BoardMember[]) {
    const live = new Set(members.map((m) => m.id))
    const orphan = (event: BoardEvent) => {
      const holder = lane(event)
      return !terminal(event.state) && holder !== null && !live.has(holder)
    }

    // Asked of an agent that has gone, a request nobody else may take ends now, and says so.
    const unanswerable = (event: BoardEvent) =>
      event.unpolled === true && event.asked !== undefined && !live.has(event.asked.to.id)

    if (!this.events.some((event) => orphan(event) || unanswerable(event))) return

    const next = this.events.map((event): BoardEvent => {
      if (unanswerable(event)) {
        const { unpolled: _, ...rest } = event
        return { ...rest, state: 'failed', message: `${event.asked!.to.label} left the board.` }
      }

      if (!orphan(event)) return event

      const { message: _, ...rest } = event
      return { ...rest, state: 'failed', interrupted: true }
    })
    assert(next.every(event_valid), 'revocation retains replayable receipts')
    assert(
      next.every((e, i) => {
        const before = this.events[i]!
        return orphan(before) || unanswerable(before) || e === before
      }),
      'revocation cannot change a sibling’s receipt',
    )
    this.commit(next)
    assert(!this.events.some(orphan), 'only current members can have outstanding work')
    assert(!this.events.some(unanswerable), 'nothing waits on an agent that has gone')
  }

  // One picture of a request, for the member it was delivered to, until it is answered.
  // `place` counts the request's pictures from one.
  crop_image(id: string, member = 'initial', place = 1) {
    const event = this.events.find((e) => e.id === id && lane(e) === member)

    if (!event?.crop || event.unpolled || terminal(event.state)) return null

    assert(lane(event) === member, 'only the claim holder can read attachment bytes')
    const pictures = event_pictures(event)
    const ref = pictures[place - 1]

    if (!Number.isInteger(place) || ref === undefined) return null

    const png = this.images.get(picture_key(event, place))
    assert(png !== undefined, 'every outstanding crop has verified bytes')
    const bytes = Buffer.from(png, 'base64')
    assert(bytes.length === ref.bytes, 'serve exactly the committed crop')
    return { bytes, ref, count: pictures.length }
  }

  // The recording of a request, for the member it was delivered to, until it is answered.
  voice_audio(id: string, member = 'initial') {
    const event = this.events.find((e) => e.id === id && lane(e) === member)

    if (!event?.voice || event.unpolled || terminal(event.state)) return null

    assert(lane(event) === member, 'only the claim holder can hear the recording')

    const audio = this.images.get(id)
    assert(audio !== undefined, 'every outstanding recording has its bytes')
    const bytes = Buffer.from(audio, 'base64')
    assert(bytes.length === event.voice.bytes, 'serve exactly the committed recording')
    return { bytes, ref: event.voice }
  }

  // The video of a request, for the member it was delivered to, until it is answered.
  video_of(id: string, member = 'initial'): VideoRef | null {
    const event = this.events.find((e) => e.id === id && lane(e) === member)

    if (!event?.video || event.unpolled || terminal(event.state)) return null

    assert(lane(event) === member, 'only the claim holder can see the video')
    assert(event.include_sketch === false, 'a video goes without the sketch')
    return event.video
  }

  // The videos that open requests name, by hash: each is kept while one does.
  videos_open(events: readonly BoardEvent[] = this.events): Set<string> {
    const named = new Set<string>()

    for (const event of events) {
      if (event.video && !terminal(event.state)) named.add(event.video.sha256)
    }

    assert(named.size <= events_count_max, 'a request names at most one video')
    assert([...named].every((hash) => hash.length === 64), 'a video is named by its sha256')
    return named
  }

  latest(): BoardEvent | undefined {
    const last = this.events.at(-1)
    assert((last === undefined) === (this.events.length === 0), 'only empty journals lack a tail')
    return last
  }

  outstanding(member?: string): BoardEvent[] {
    const pending = this.events.filter(
      (e) => !terminal(e.state) && (member === undefined || lane(e) === member),
    )
    assert(pending.length <= events_count_max, 'the poll response fits the journal bound')
    assert(
      pending.every((event) => !terminal(event.state)),
      'terminal events cannot wake a host',
    )
    return pending
  }

  // What a member holds, then what it may newly take. A request that names it is its own at
  // once, however much it holds. One that names nobody goes to a member with nothing in hand;
  // a busy member takes it only while it listens and no other member is listening with
  // nothing in hand, so work spreads while there is a choice and never waits on a member
  // that is not there. A poll says nothing of who else is there: a busy one takes its own.
  eligible(member?: string, listening = false): BoardEvent[] {
    if (member === undefined) {
      return this.outstanding().filter((e) => !e.asked && (e.unpolled || lane(e) === 'initial'))
    }

    const held = this.outstanding(member)

    assert(
      held.every((e) => !e.unpolled),
      'what a member holds has been shown to it',
    )
    const idle = (m: BoardMember) => this.attending(m.id) && this.outstanding(m.id).length === 0
    const spare = this.staff.some((m) => m.id !== member && idle(m))
    const labels = this.staff.map((m) => m.label)
    const taken: BoardEvent[] = []

    for (const event of this.events) {
      if (!event.unpolled || terminal(event.state) || !this.open_to(event, member)) continue

      const named = event.asked !== undefined || addressed_to(event.text, labels) !== null
      const unburdened = held.length + taken.length === 0

      if (named || unburdened || (listening && !spare)) taken.push(event)
    }

    assert(taken.length <= events_count_max, 'what is taken fits the queue')
    return [...held, ...taken]
  }

  handoff() {
    const counts = { unpolled: 0, queued: 0, received: 0, working: 0 }
    const hash = createHash('sha256')
    const pending = this.outstanding()
    const deliveries = []

    for (const event of pending) {
      const { id, state } = event
      assert(state !== 'updated' && state !== 'failed', 'only unresolved deliveries are counted')
      const bucket = event.unpolled ? 'unpolled' : state
      counts[bucket]++

      if (!event.unpolled) deliveries.push({ id, state })

      hash.update(`${id}:${bucket};`)
    }

    const exposed = counts.queued + counts.received + counts.working
    assert(exposed + counts.unpolled === pending.length, 'each unresolved event counts once')
    const cut = { change: this.counts.changes_count, digest: hash.digest('hex') }
    assert(deliveries.length === exposed, 'only exposed unfinished identities are reviewed')
    return { counts, cut, deliveries }
  }

  // The registry rename commits the interruption and the new writer together. Until the next
  // journal write folds it in, apply that one cut on every open, before serving any request.
  apply_handoff(cut: HandoffCut): void {
    if (this.counts.changes_count > cut.change) return

    const { counts, cut: actual } = this.handoff()

    if (
      counts.received + counts.queued + counts.working === 0 ||
      actual.change !== cut.change ||
      actual.digest !== cut.digest
    ) {
      throw new StorageError('The handoff does not match this event journal.')
    }

    const next = this.events.map((event): BoardEvent => {
      if (terminal(event.state) || event.unpolled) return event

      const { message: _, ...rest } = event
      return { ...rest, state: 'failed', interrupted: true }
    })
    assert(
      next.some((event, i) => event !== this.events[i]),
      'a cut interrupts exposed work',
    )
    assert(next.every(event_valid), 'the next journal write can persist every archived receipt')
    const kept = this.videos_open(next)

    for (const hash of this.videos_open()) if (!kept.has(hash)) this.videos_released.add(hash)

    this.events = next
    const images = new Map(this.images)

    for (const event of next) {
      if (event.interrupted) for (const key of image_keys(event.id)) images.delete(key)
    }

    this.images = images
    this.counts = { ...this.counts, changes_count: cut.change + 1 }
    this.changed()
    assert(this.counts.changes_count < count_max, 'the handoff change fits the journal')
    assert(
      this.outstanding().every((event) => event.unpolled),
      'no interrupted work is offered',
    )
  }

  // Persist exposure before handing any request to a listener. Same-owner polls still replay
  // outstanding work as before; a different owner cannot inherit an ambiguous delivery.
  poll(claim?: BoardMember): BoardEvent[] {
    const member = claim?.id ?? 'initial'

    const fresh = new Set(this.eligible(claim?.id).filter((e) => e.unpolled))

    if (fresh.size) {
      this.commit(this.events.map((event) => (fresh.has(event) ? expose(event, claim) : event)))
    }

    const pending = this.outstanding(member)
    assert(
      pending.every((event) => lane(event) === member),
      'poll stays within the member lane',
    )
    assert(
      pending.every((event) => !event.unpolled),
      'all exposed work fences a handoff',
    )
    return pending
  }

  // A stream exposes only the frame it can send now. A stalled consumer must not fence the
  // rest of the backlog against handoff. The seen set lasts one connection, not one owner.
  stream_next(seen: Set<string>, claim?: BoardMember): BoardEvent | null {
    const member = claim?.id ?? 'initial'
    assert(seen.size <= events_count_max, 'per-connection delivery memory fits the queue')
    const pending = this.eligible(claim?.id, true)

    for (const id of seen) {
      if (!pending.some((event) => event.id === id)) seen.delete(id)
    }

    assert(seen.size <= pending.length, 'remember only unfinished deliveries')
    const event = pending.find((item) => !seen.has(item.id))

    if (!event) return null

    assert(!event_kind_retired(event.kind), 'stream catch-up excludes retired work')

    if (!event.unpolled) {
      assert(lane(event) === member, 'a reconnect can replay only its own delivery')
      return event
    }

    assert(event.state === 'queued', 'only queued work is eligible for assignment')
    const exposed = expose(event, claim)
    assert(lane(exposed) === member, 'the ready reader owns the exposure')
    this.commit(this.events.map((item) => (item === event ? exposed : item)))
    assert(exposed.state === 'queued', 'only a new request can be exposed for the first time')
    assert(this.events.includes(exposed), 'a streamed request fences takeover before send')
    return exposed
  }

  // Bun returns zero for a dropped frame, but -1 for an accepted, backpressured frame. Only a
  // drop on the first exposure proves no receiver ever saw it. Throws and crashes stay fenced.
  stream_send(seen: Set<string>, claim: BoardMember | undefined, send: (e: BoardEvent) => number) {
    const before = this.events
    const event = this.stream_next(seen, claim)

    if (!event) return null

    const sent = send(event)

    if (sent === 0) {
      const original = before.find((item) => item.id === event.id)
      assert(original !== undefined, 'the attempted request existed before the claim')

      if (original.unpolled) {
        assert(this.events.includes(event), 'frame admission and drop are synchronous')
        this.commit(this.events.map((item) => (item === event ? original : item)))
      }
    }

    return sent
  }

  // Tells `wake`, once, when the conversation next changes. Returns a way to stop waiting,
  // or null when as many are waiting as one board holds.
  watch(wake: () => void): (() => void) | null {
    assert(typeof wake === 'function', 'a watcher is told by a call')
    assert(this.watchers.size <= chat_waiters_max, 'watchers are bounded')

    if (this.watchers.size === chat_waiters_max) return null

    this.watchers.add(wake)
    return () => void this.watchers.delete(wake)
  }

  // An agent came or went. Who is listening is part of what a reader is shown, though the
  // conversation itself has not changed, so a held reader is let go to see it.
  listeners_changed(): void {
    assert(this.watchers.size <= chat_waiters_max, 'watchers are bounded')
    this.changed()
  }

  // Each watcher is told once and let go: a reader asks again with what it then knows.
  private changed(): void {
    assert(this.watchers.size <= chat_waiters_max, 'watchers are bounded')
    const told = [...this.watchers]
    this.watchers.clear()

    for (const wake of told) wake()

    assert(this.watchers.size <= chat_waiters_max, 'a watcher told may watch again')
  }

  chat(): EventsChat {
    const { changes_count, answers_count } = this.counts
    assert(this.events.length <= events_count_max, 'the conversation fits the journal bound')
    assert(Number.isSafeInteger(changes_count) && changes_count >= 0, 'changes are counted')
    return { changes_count, answers_count, events: this.events, messages: this.log.messages }
  }

  say(key: string, text: string, now_ms: number, author?: BoardMember) {
    assert(request_id_pattern.test(key), 'a replay key carries its retirement time')
    assert(reply_text_valid(text), 'only bounded standalone text enters the journal')
    const member = author?.id ?? 'initial'
    const prior = this.log.messages.find(
      (message) => message.key === key && (message.author?.id ?? 'initial') === member,
    )

    if (prior) return prior.text === text ? prior : 'conflict'

    const stamp = request_ms(key)
    let watermark = this.log.retired_through_ms

    if (stamp <= watermark) return 'expired'

    if (stamp > now_ms + 300_000) return 'clock'

    const messages = this.log.messages.slice()

    if (messages.length === agent_messages_max) {
      const oldest = messages.shift()!
      watermark = Math.max(watermark, request_ms(oldest.key))
    }

    const answer_seq = this.counts.answers_count + 1
    const message = { key, text, created_at_ms: now_ms, answer_seq, ...(author && { author }) }
    assert(agent_message_valid(message), 'a new message is replayable')
    messages.push(message)
    this.commit(this.events, this.counts.retired_through_ms, answer_seq, {
      messages,
      retired_through_ms: watermark,
    })
    assert(this.log.messages.at(-1) === message, 'only acknowledge the durable message')
    return message
  }

  // The receipt already given for this request, if it was made before. A retry gets the same
  // receipt and never a second request. Words alone are the same words whatever the sketch
  // has become since; a request with the sketch is also the same sketch.
  replay(kind: EventKind, hash: string, request: EventRequest) {
    if (!request.request_id) return null

    const prior = this.events.find((e) => e.request_id === request.request_id)

    if (!prior) {
      return request_ms(request.request_id) <= this.counts.retired_through_ms ? 'expired' : null
    }

    const sketch = request.include_sketch !== false

    if (prior.kind !== kind || prior.text !== request.text) return 'conflict'

    if ((prior.include_sketch !== false) !== sketch) return 'conflict'

    if (request.crop?.sha256 !== prior.crop?.sha256) return 'conflict'

    if (pictures_named(request) !== pictures_named(prior)) return 'conflict'

    if (request.voice?.sha256 !== prior.voice?.sha256) return 'conflict'

    if (!video_same(request.video, prior.video)) return 'conflict'

    if (!selection_equal(request.selection, prior.selection)) return 'conflict'

    if (sketch && prior.sketch_hash !== hash) return 'conflict'

    assert(prior.request_id === request.request_id, 'retry returns its own receipt')
    assert(event_valid(prior), 'replay only echoes validated durable events')
    return prior
  }

  queue(
    kind: EventKind,
    hash: string,
    now_ms: number,
    id: string,
    request: EventRequest = {},
    context: EventContext | null = null,
    asked?: Asked,
  ) {
    assert(!this.events.some((item) => item.id === id), 'event ids are unique')
    assert(event_request_complete(request), 'words alone were checked at the handshake server')
    const replay = this.replay(kind, hash, request)

    if (replay !== null) return replay

    if (request.request_id && request_ms(request.request_id) > now_ms + 300_000) return 'clock'

    const events = this.events.slice()
    let watermark = this.counts.retired_through_ms

    if (events.length === events_count_max) {
      const index = events.findIndex((event) => terminal(event.state))

      if (index < 0) return 'full'

      const [retired] = events.splice(index, 1)
      assert(retired !== undefined && terminal(retired.state), 'only terminal events are retired')
      this.asks_keep(retired)

      if (retired.request_id) watermark = Math.max(watermark, request_ms(retired.request_id))
    }

    const event = event_create({ kind, hash, now_ms, id, request, context, asked })

    // Shared chat orders every answer globally. Preserve legacy grouping on unmanaged boards.
    // What one agent asks another is placed among the answers too.
    if (asked || context?.shared || this.log.messages.length) {
      event.prior_answers = this.counts.answers_count
    }

    assert(event_valid(event), 'new events are replayable')
    const images = new Map(this.images)

    if (event.crop || event.voice) {
      assert(typeof context?.png === 'string', 'a new image reference must be backed by pixels')

      // Beside a recording, `png` is the recording and `picture` the picture.
      const beside = event.voice && event.crop ? context.picture : undefined
      assert(!(event.voice && event.crop) || typeof beside === 'string', 'both were sent')
      const more = context.more ?? []
      assert(more.length === (event.crops?.length ?? 0), 'every picture named was sent')
      const added = [context.png, beside ?? '', ...more].reduce((sum, s) => sum + s.length, 0)

      if (crop_log_size(images) + added > crop_log_max) return 'crop_full'

      images.set(id, context.png)

      if (beside !== undefined) images.set(picture_beside_key(id), beside)

      more.forEach((png, index) => images.set(picture_key(event, index + 2), png))
    }

    this.commit([...events, event], watermark, this.counts.answers_count, this.log, images)
    assert(this.latest() === event, 'the queued event is durable before delivery')
    assert(selection_equal(event.selection, request.selection), 'the receipt preserves scope')
    assert(lane(event) === null && !event.claim, 'Send persists an unclaimed question')
    return event
  }

  // One agent asks another, in words alone. A retry with the same key gets the same receipt.
  // The request is one more hop than the most any request the asker holds has come: a request
  // past `asked_hops_max` is refused, so agents cannot keep asking one another round. An agent
  // of another board holds its requests there, so that board gives `held` for it.
  ask(
    asked: Omit<Asked, 'hops'>,
    hash: string,
    now_ms: number,
    id: string,
    request: EventRequest,
    held: number = this.held_hops(asked.by.id),
  ) {
    assert(asked.board !== undefined || asked.by.id !== asked.to.id, 'an agent asks another')
    assert(request.include_sketch === false && !!request.text, 'an agent asks in words alone')
    assert(Number.isSafeInteger(held) && held >= 0 && held <= asked_hops_max, 'held hops bound')
    const replay = this.replay('sketch_notify', hash, request)

    if (replay !== null) {
      if (typeof replay === 'string') return replay

      const same =
        replay.asked?.by.id === asked.by.id &&
        replay.asked.to.id === asked.to.id &&
        replay.asked.board === asked.board
      return same ? replay : 'conflict'
    }

    const hops = 1 + held

    if (hops > asked_hops_max) return 'too_deep'

    const event = this.queue('sketch_notify', hash, now_ms, id, request, null, { ...asked, hops })
    assert(typeof event === 'string' || event.asked?.hops === hops, 'the request keeps its hops')
    return event
  }

  // How far the requests this member holds have come: none is 0, the person's alone is 0.
  held_hops(member: string): number {
    const held = this.outstanding(member).map((event) => event.asked?.hops ?? 0)
    const hops = Math.max(0, ...held)
    assert(hops <= asked_hops_max, 'no request held is past the most')
    return hops
  }

  // A request an agent asked, as that agent may read it back: its state, and its answer once
  // it has one. `board` is the asker's own board when that is not this one. Another agent's
  // request, or one asked from another board, reads as missing.
  asked_by(id: string, member: string, board?: string): BoardEvent | null {
    const mine = (e: BoardEvent) => e.asked?.by.id === member && e.asked.board === board
    const event = this.events.find((e) => e.id === id && mine(e)) ?? null
    assert(event === null || event.asked !== undefined, 'only an asked request is read back')
    return event
  }

  // An end numbers the answer, so a reader can tell which answers it has not yet seen, and
  // records when it came and the canvas revision then, so the answer can say whether the
  // canvas moved.
  ack(
    id: string,
    state: EventState,
    message?: string,
    answered?: AnswerStamp,
    member?: string,
    draft?: string,
    heard?: string,
    said?: string,
  ): BoardEvent | 'missing' | 'transition' {
    const prior = this.events.find((event) => event.id === id)

    if (!prior || lane(prior) !== (member ?? 'initial')) return 'missing'

    // An open request may be told again in its state, to change its status line, or not at all.
    const restated = !terminal(state) && message !== undefined && message !== prior.message

    // An answer may be shown as it is written: each telling replaces what was shown before.
    const drafted = state === 'working' && draft !== undefined && draft !== prior.draft

    // A recording's words are told once heard, and stay: only a recording, only while open.
    if (heard !== undefined && (!prior.voice || terminal(state))) return 'transition'

    const listened = heard !== undefined && heard !== prior.heard

    const spoke = state === 'working' && said !== undefined && answered !== undefined

    if (prior.state === state && !restated && !drafted && !listened && !spoke) {
      if (member && terminal(state) && prior.interrupted) return 'transition'

      if (prior.claim && terminal(state) && !told_again(prior, message)) return 'transition'

      return prior
    }

    if (!state_moves(prior.state, state)) return 'transition'

    const { message: _, unpolled: _u, draft: _d, said: said_before, question, ...rest } = prior
    const ending = terminal(state)

    // More of the answer says nothing new about the work: its status line stays.
    const told = message ?? (prior.state === state ? prior.message : undefined)
    const written = state === 'working' ? (draft ?? prior.draft) : undefined
    const answers_count = this.counts.answers_count + (ending ? 1 : 0)
    const steps = steps_after(prior, restated ? message : undefined, answered?.now_ms)
    const spoken = { ending, now_ms: answered?.now_ms ?? 0, said: spoke ? said : undefined }
    const words = said_words(words_kept(told, ending), said_before, spoken)
    const updated: BoardEvent = {
      ...rest,
      ...(steps === undefined ? {} : { steps }),
      ...(words.said === undefined ? {} : { said: words.said }),
      ...(member === 'initial' && !rest.claim && { claim: initial_member }),
      state,
      ...words.kept,
      ...(written === undefined ? {} : { draft: written }),
      ...(heard === undefined ? {} : { heard }),
      ...(question !== undefined && !ending && { question }),
      ...(ending ? { answer_seq: answers_count } : {}),
      ...(ending && answered && answer_stamp(prior, answered)),
    }
    assert(event_valid(updated), 'acknowledgements are replayable')
    const next = this.events.map((item) => (item === prior ? updated : item))
    assert(next.length === this.events.length, 'acknowledgement never removes a request')
    assert(updated.sketch_hash === prior.sketch_hash, 'the source does not move on receipt')
    this.commit(next, this.counts.retired_through_ms, answers_count)
    assert(this.events.includes(updated), 'the acknowledgement is durable')
    return updated
  }

  // The person stops a request that is not yet answered. It ends at once, with the steps it
  // had taken, and whoever holds it learns so: its next telling is refused, and a watcher of
  // the chat sees it end. It is not news, so it takes no place in the count of answers.
  stop(id: string, now_ms: number): BoardEvent | 'missing' | 'ended' {
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'a stop happens at a time')
    const prior = this.events.find((event) => event.id === id)

    if (!prior || prior.asked !== undefined) return 'missing'

    if (terminal(prior.state)) return 'ended'

    const { message: _, unpolled: _unpolled, draft: _draft, question: _question, ...rest } = prior
    const stopped: BoardEvent = {
      ...rest,
      state: 'failed',
      stopped: true,
      message: stopped_message,
      answered_at_ms: now_ms,
    }
    assert(event_valid(stopped), 'a stopped request is replayable')
    const next = this.events.map((item) => (item === prior ? stopped : item))
    assert(next.length === this.events.length, 'stopping never removes a request')
    this.commit(next)
    assert(this.events.includes(stopped), 'the stop is durable')
    return stopped
  }

  // The person ticks an answer as checked, or takes the tick back: Home tracks the request as
  // done once it is. Only one of the person's own requests, and only once it has ended.
  check(id: string, checked: boolean, now_ms: number): BoardEvent | AskKept | 'missing' | 'open' {
    assert(Number.isSafeInteger(now_ms) && now_ms >= 0, 'a tick happens at a time')
    const prior = this.events.find((event) => event.id === id)

    if (!prior) return this.kept_check(id, checked, now_ms)

    if (prior.asked !== undefined) return 'missing'

    if (!terminal(prior.state)) return 'open'

    if (checked === (prior.checked_at_ms !== undefined)) return prior

    const { checked_at_ms: _, ...rest } = prior
    const ticked: BoardEvent = checked ? { ...rest, checked_at_ms: now_ms } : rest
    assert(event_valid(ticked), 'a tick is replayable')
    const next = this.events.map((item) => (item === prior ? ticked : item))
    assert(next.length === this.events.length, 'a tick never removes a request')
    this.commit(next)
    assert(this.events.includes(ticked), 'the tick is durable')
    return ticked
  }

  // An ask the board has let go of is ticked where it is kept.
  private kept_check(id: string, checked: boolean, now_ms: number): AskKept | 'missing' {
    const prior = this.kept?.find((one) => one.id === id)

    if (!prior) return 'missing'

    if (checked === (prior.checked_at_ms !== null)) return prior

    const ticked: AskKept = { ...prior, checked_at_ms: checked ? now_ms : null }
    assert((ticked.checked_at_ms !== null) === checked, 'the tick is as asked')
    const next = this.kept!.map((one) => (one === prior ? ticked : one))
    assert(next.length === this.kept!.length, 'a tick never removes an ask')
    asks_kept_write(this.disk, next)
    this.kept = next
    this.changed()
    return ticked
  }

  // A request that sends takes keeps what was heard of them, as a recording does: Home and the
  // chat name it by the words after the board has let the take go. Told once, open or ended.
  takes_heard(id: string, words: string): BoardEvent | 'missing' | 'kept' {
    assert(request_text_valid(words) && words.length > 0, 'heard words are words')
    const prior = this.events.find((event) => event.id === id)

    if (!prior || prior.asked !== undefined || takes_named(prior.text).length === 0) {
      return 'missing'
    }

    if (prior.heard !== undefined) return 'kept'

    const heard: BoardEvent = { ...prior, heard: words }
    assert(event_valid(heard), 'heard words are replayable')
    const next = this.events.map((item) => (item === prior ? heard : item))
    assert(next.length === this.events.length, 'words never remove a request')
    this.commit(next)
    assert(this.events.includes(heard), 'the words are durable')
    return heard
  }

  // The person's requests that send takes and have no words of them yet.
  takes_unheard(): BoardEvent[] {
    const unheard = (event: BoardEvent) =>
      event.asked === undefined && event.heard === undefined && takes_named(event.text).length > 0
    return this.events.filter(unheard)
  }

  // The agent holding an open request asks the person something on it, in place of any question
  // before. Asked again the same, it stays as it is.
  question(id: string, member: string, asked: Question): BoardEvent | 'missing' | 'transition' {
    assert(question_valid(asked) && asked.chosen === undefined, 'a question is asked unanswered')
    const prior = this.events.find((event) => event.id === id)

    if (!prior || lane(prior) !== member) return 'missing'

    if (prior.state !== 'received' && prior.state !== 'working') return 'transition'

    if (prior.question?.key === asked.key) return prior

    const updated: BoardEvent = { ...prior, question: asked }
    assert(event_valid(updated), 'a question is replayable')
    this.commit(this.events.map((item) => (item === prior ? updated : item)))
    assert(this.events.includes(updated), 'the question is durable')
    return updated
  }

  // The person answers the open question on a request with one of its choices, once.
  choose(id: string, key: string, choice: number): BoardEvent | 'missing' | 'transition' {
    const prior = this.events.find((event) => event.id === id)

    if (!prior || prior.question?.key !== key) return 'missing'

    if (prior.question.chosen !== undefined) {
      return prior.question.chosen === choice ? prior : 'transition'
    }

    if (!Number.isSafeInteger(choice) || choice < 0 || choice >= prior.question.choices.length) {
      return 'transition'
    }

    const updated: BoardEvent = { ...prior, question: { ...prior.question, chosen: choice } }
    assert(event_valid(updated), 'an answered question is replayable')
    assert(updated.state === prior.state, 'an answer to a question does not end the request')
    this.commit(this.events.map((item) => (item === prior ? updated : item)))
    assert(this.events.includes(updated), 'the choice is durable')
    return updated
  }

  private commit(
    next: readonly BoardEvent[],
    watermark = this.counts.retired_through_ms,
    answers_count = this.counts.answers_count,
    log = this.log,
    images = this.images,
  ): void {
    assert(next.length > 0 || log.messages.length > 0, 'a commit retains a request or a message')
    assert(next.length <= events_count_max, 'event history fits')
    assert(log.messages.length <= agent_messages_max, 'agent messages fit their separate budget')
    assert(watermark >= this.counts.retired_through_ms, 'expired requests never become fresh')
    assert(answers_count >= this.counts.answers_count, 'answers are never unnumbered')
    const requests = next.flatMap((item) => (item.request_id ? [item.request_id] : []))
    assert(new Set(requests).size === requests.length, 'each replay key has one receipt')
    const changes_count = this.counts.changes_count + 1
    assert(changes_count < count_max, 'the change counter stays exact')
    const crops = new Map(images)

    for (const event of next) {
      if (terminal(event.state)) for (const key of image_keys(event.id)) crops.delete(key)
    }

    const payload = new TextEncoder().encode(
      JSON.stringify({
        events: next,
        ...(crops.size && { crops: Object.fromEntries(crops) }),
        ...(log.messages.length > 0 && { agent_chat: log }),
        retired_through_ms: watermark,
        answers_count,
        changes_count,
      }),
    )
    assert(payload.length <= event_journal_bytes_max - 1024, 'the complete journal fits')
    const encoded = envelope_encode({ kind: 'events', label: '-', payload })
    let completed = false

    try {
      this.disk.write_atomic(file, encoded)
      completed = true
    } finally {

      // A fault after rename must not leave the old in-memory exposure available to inspect.
      let written: Uint8Array | null = null

      try {
        written = this.disk.read(file)
      } catch {
        assert(false, 'cannot determine the durable event journal; restart required')
      }

      const replaced = written !== null && Buffer.from(encoded).equals(written)
      assert(replaced === completed, 'ambiguous event commit; restart required')
    }

    assert(new Set(next.map((e) => e.id)).size === next.length, 'each id is addressable')
    const released = this.videos_open()
    const kept = this.videos_open(next)
    this.events = next
    this.images = crops
    this.log = log
    this.counts = { retired_through_ms: watermark, answers_count, changes_count }
    this.changed()

    for (const hash of this.videos_released) released.add(hash)

    this.videos_released = new Set()
    this.videos_remove([...released].filter((hash) => !kept.has(hash)))
  }

  // The board says which videos its canvas shows, once it is open.
  videos_shown_by(shown: () => ReadonlySet<string>): void {
    assert(typeof shown === 'function', 'the canvas is asked as it changes')
    this.videos_shown = shown
  }

  // The files of videos no open request names any more, unless the canvas shows them. One
  // that cannot be removed now is left for the board's sweep: the request it went with has
  // ended either way.
  private videos_remove(hashes: readonly string[]): void {
    assert(hashes.length <= events_count_max, 'a write ends at most every request')
    const open = this.videos_open()
    assert(hashes.every((hash) => !open.has(hash)), 'only a video let go goes')
    const shown = hashes.length === 0 ? new Set<string>() : this.videos_shown()

    for (const hash of hashes.filter((hash) => !shown.has(hash))) {
      try {
        this.disk.video_remove(hash)
      } catch (error) {
        if (error instanceof AssertionError) throw error
      }
    }
  }
}

type Creation = {
  asked?: Asked
  kind: EventKind
  hash: string
  now_ms: number
  id: string
  request: EventRequest
  context: EventContext | null
}

// A new request as it is saved. Words alone record no shape count: no sketch went with them.
function event_create({ kind, hash, now_ms, id, request, context, asked }: Creation): BoardEvent {
  const sketch = request.include_sketch !== false
  const event: BoardEvent = {
    ...(request.request_id === undefined ? {} : { request_id: request.request_id }),
    ...(request.text === undefined ? {} : { text: request.text }),
    ...(request.page === undefined ? {} : { page: request.page }),
    ...(request.page_name === undefined ? {} : { page_name: request.page_name }),
    ...(request.include_sketch === undefined ? {} : { include_sketch: request.include_sketch }),
    id,
    kind,
    sketch_hash: hash,
    created_at_ms: now_ms,
    state: 'queued',
    unpolled: true,
    ...(request.crop && { crop: request.crop }),
    ...(request.crops && { crops: request.crops }),
    ...(request.voice && { voice: request.voice }),
    ...(request.video && { video: request.video }),
    ...(request.selection && {
      selection: request.selection,
      selected_shapes: context?.selected_shapes,
    }),
    ...(context === null ? {} : { revision_sent: context.revision_sent }),
    ...(sketch && context?.shapes_count !== undefined
      ? { shapes_count: context.shapes_count }
      : {}),
    ...(asked && { asked }),
  }
  assert(event.include_sketch !== false || event.shapes_count === undefined, 'no sketch, no count')
  assert(event.text === request.text, 'the words are kept exactly')
  return event
}

function messages_read(value: unknown): MessageLog {
  if (value === undefined) return empty_log

  const log = value as Partial<MessageLog> | null
  const messages = log?.messages
  const watermark = log?.retired_through_ms

  if (
    !Array.isArray(messages) ||
    !messages.length ||
    messages.length > agent_messages_max ||
    watermark === undefined ||
    !count_valid(watermark, -1)
  ) {
    throw new StorageError('Invalid agent chat journal.')
  }

  let previous = 0
  const keys = new Set<string>()

  for (const message of messages) {
    const key = message?.key

    if (
      !agent_message_valid(message) ||
      Object.keys(message).length !== (message.author ? 5 : 4) ||
      message.answer_seq <= previous ||
      typeof key !== 'string' ||
      !request_id_pattern.test(key) ||
      keys.has(`${message.author?.id ?? 'initial'}:${key}`)
    ) {
      throw new StorageError('Invalid saved agent message.')
    }

    previous = message.answer_seq
    keys.add(`${message.author?.id ?? 'initial'}:${key}`)
  }

  assert(keys.size === messages.length, 'each saved send has one replay key')
  return { messages, retired_through_ms: watermark }
}

function counts_empty(): Counts {
  return { retired_through_ms: -1, answers_count: 0, changes_count: 0 }
}

// The counters beside the events. A journal written before answers were counted has none.
function counts_read(items: unknown): Counts {
  if (!items || typeof items !== 'object' || !('events' in items)) {
    throw new StorageError('Event journal is malformed.')
  }

  const saved = items as Partial<Record<keyof Counts, unknown>>
  const retired = saved.retired_through_ms
  const answers = saved.answers_count ?? 0
  const changes = saved.changes_count ?? 0

  if (retired === undefined || !count_valid(retired, -1)) {
    throw new StorageError('Invalid replay watermark.')
  }

  for (const count of [answers, changes]) {
    if (count === undefined || !count_valid(count, 0)) {
      throw new StorageError('Invalid journal counter.')
    }
  }

  const counts = {
    retired_through_ms: retired as number,
    answers_count: answers as number,
    changes_count: changes as number,
  }
  assert(counts.retired_through_ms >= -1, 'the watermark is a time or none')
  assert(counts.answers_count >= 0 && counts.changes_count >= 0, 'counters count from zero')
  return counts
}

function events_read(items: unknown, legacy: boolean): BoardEvent[] {
  if (!Array.isArray(items) || items.length > events_count_max || !items.every(event_valid)) {
    throw new StorageError('Event journal is malformed.')
  }

  if (new Set(items.map((item) => item.id)).size !== items.length) {
    throw new StorageError('Duplicate event in journal.')
  }

  if (legacy && items.some((e) => Object.keys(e).some((key) => !legacy_keys.has(key)))) {
    throw new StorageError('Legacy journal contains protocol 2 fields.')
  }

  const events = legacy ? items.map((e) => ({ ...e, request_id: legacy_request_id(e) })) : items
  const ids = events.flatMap((e) => (e.request_id ? [e.request_id] : []))

  if (new Set(ids).size !== ids.length) throw new StorageError('Duplicate request in journal.')

  assert(events.length === items.length, 'reading keeps every saved request')
  assert(!legacy || ids.length === events.length, 'an upgraded request has a replay key')

  // An old address on an unread request is not evidence of exposure. Keep every actual claim.

  for (const event of events) if (event.unpolled) delete event.claim

  return events
}

const legacy_keys = new Set(['id', 'kind', 'sketch_hash', 'created_at_ms', 'state', 'message'])

// Old events predate request IDs. Preserve their event IDs for ACK and give their delivery a
// deterministic replay key, including on repeated opens before the next journal write.
function legacy_request_id(event: BoardEvent): string {
  assert(event_valid(event), 'legacy receipt has already passed journal validation')
  const hash = createHash('sha256').update(event.id).digest('hex')
  const stamp = Math.min(event.created_at_ms, 2 ** 48 - 1)
    .toString(16)
    .padStart(12, '0')
  const id =
    `${stamp.slice(0, 8)}-${stamp.slice(8)}-7${hash.slice(0, 3)}-` +
    `8${hash.slice(3, 6)}-${hash.slice(6, 18)}`
  assert(request_id_pattern.test(id), 'legacy and new receipts use the same delivery schema')
  return id
}

function request_ms(id: string): number {
  assert(request_id_pattern.test(id), 'request carries a UUIDv7 timestamp')
  const stamp = parseInt(id.slice(0, 8) + id.slice(9, 13), 16)
  assert(Number.isSafeInteger(stamp) && stamp < 2 ** 48, 'logical retirement time is exact')
  return stamp
}

const count_valid = (value: unknown, minimum: number) =>
  value === undefined ||
  (Number.isSafeInteger(value) && (value as number) >= minimum && (value as number) < count_max)

// A message saved before answers were longer than a status line is kept as it was.
const message_stored_valid = (value: unknown) =>
  value === undefined ||
  (typeof value === 'string' && (value.length <= message_length_max || reply_text_valid(value)))

// What a request gains once it has ended: its answer's title and page, and the person's tick.
const ended_marks_valid = (e: BoardEvent) =>
  (e.canvas_page === undefined ||
    (request_page_valid(e.canvas_page) &&
      e.revision_sent !== undefined &&
      e.revision_answered !== undefined &&
      e.revision_answered > e.revision_sent)) &&
  (e.title === undefined || (terminal(e.state) && title_valid(e.title))) &&
  (e.checked_at_ms === undefined ||
    (terminal(e.state) && e.asked === undefined && count_valid(e.checked_at_ms, 0)))

// Words heard are kept only with a recording, or with takes, and are words.
const said_valid = (e: BoardEvent) =>
  e.said === undefined || (e.state !== 'queued' && work_said_valid(e.said))

const heard_valid = (e: BoardEvent) =>
  e.heard === undefined ||
  ((!!e.voice || takes_named(e.text).length > 0) &&
    request_text_valid(e.heard) &&
    e.heard.length > 0)

function event_valid(value: unknown): value is BoardEvent {
  const e = value as BoardEvent | null
  return (
    !!e &&
    (e.claim === undefined || member_valid(e.claim)) &&
    (e.asked === undefined || asked_valid(e.asked, e)) &&
    Object.keys(e).every((key) => event_keys.has(key)) &&
    typeof e.id === 'string' &&
    /^[0-9a-f-]{36}$/.test(e.id) &&
    event_kinds_stored.includes(e.kind) &&
    event_states.includes(e.state) &&
    (e.unpolled === undefined || (e.unpolled === true && e.state === 'queued')) &&
    (e.interrupted === undefined ||
      (e.interrupted === true &&
        e.state === 'failed' &&
        e.message === undefined &&
        e.answer_seq === undefined &&
        e.answered_at_ms === undefined &&
        e.revision_answered === undefined)) &&
    stopped_valid(e) &&
    (e.question === undefined || (!terminal(e.state) && question_valid(e.question))) &&
    heard_valid(e) && said_valid(e) &&
    (e.steps === undefined || (e.state !== 'queued' && work_steps_valid(e.steps))) &&
    (e.draft === undefined ||
      (e.state === 'working' && reply_text_valid(e.draft) && e.draft.length > 0)) &&
    typeof e.sketch_hash === 'string' &&
    document_hash_pattern.test(e.sketch_hash) &&
    Number.isSafeInteger(e.created_at_ms) &&
    e.created_at_ms >= 0 &&
    (e.request_id === undefined ||
      (typeof e.request_id === 'string' && request_id_pattern.test(e.request_id))) &&
    (e.text === undefined ||
      (e.request_id !== undefined && request_text_valid(e.text) && e.text.length > 0)) &&
    (e.include_sketch === undefined ||
      (typeof e.include_sketch === 'boolean' && e.request_id !== undefined)) &&
    (!e.selection || (e.kind === 'sketch_notify' && e.sketch_hash === e.selection.hash)) &&
    event_request_complete(e) &&
    (!e.crop ||
      (e.kind === 'sketch_notify' &&
        (e.voice !== undefined || e.video !== undefined || e.selection !== undefined ||
          e.sketch_hash === e.crop.sha256.slice(0, 16)))) &&
    (!e.voice || (e.kind === 'sketch_notify' && e.sketch_hash === e.voice.sha256.slice(0, 16))) &&
    (!e.video ||
      (e.kind === 'sketch_notify' &&
        (e.voice !== undefined || e.sketch_hash === e.video.sha256.slice(0, 16)))) &&
    selection_delivery_valid(e.selection, e.selected_shapes, e.include_sketch) &&
    (e.request_id === undefined ||
      Buffer.byteLength(
        JSON.stringify({
          kind: e.kind,
          sketch_hash: e.include_sketch === false ? undefined : e.sketch_hash,
          selection: e.selection,
          request_id: e.request_id,
          text: e.text,
          include_sketch: e.include_sketch,
        }),
      ) <= request_size_bytes_max) &&
    message_stored_valid(e.message) &&
    count_valid(e.shapes_count, 0) &&
    count_valid(e.revision_sent, 0) &&
    count_valid(e.revision_answered, 0) &&
    count_valid(e.prior_answers, 0) &&
    count_valid(e.answer_seq, 1) &&
    count_valid(e.answered_at_ms, 0) &&
    (e.answer_seq === undefined || terminal(e.state)) &&
    (e.answered_at_ms === undefined || terminal(e.state)) &&
    (e.revision_answered === undefined || terminal(e.state)) && ended_marks_valid(e)
  )
}

// Stopped by the person: ended, by no handoff, with the stop's words and no answer counted.
function stopped_valid(e: BoardEvent): boolean {
  assert(stopped_message.length <= message_length_max, 'a stop is said in a status line')
  return (
    e.stopped === undefined ||
    (e.stopped === true &&
      e.state === 'failed' &&
      e.interrupted === undefined &&
      e.message === stopped_message &&
      e.answer_seq === undefined &&
      e.draft === undefined)
  )
}

// One agent's request of another: two agents of the board, or one of another board of its
// project, in words alone, within the hops.
function asked_valid(asked: Asked, event: BoardEvent): boolean {
  const board = asked.board
  return (
    member_valid(asked.by) &&
    member_valid(asked.to) &&
    (board === undefined
      ? asked.by.id !== asked.to.id && Object.keys(asked).length === 3
      : typeof board === 'string' &&
        board_id_pattern.test(board) &&
        Object.keys(asked).length === 4) &&
    Number.isSafeInteger(asked.hops) &&
    asked.hops >= 1 &&
    asked.hops <= asked_hops_max &&
    event.include_sketch === false &&
    event.text !== undefined &&
    !event.crop &&
    !event.voice &&
    !event.video &&
    !event.selection
  )
}

// Which pictures a request names, in order: a retry names the same ones.
function pictures_named(request: Pick<BoardEvent, 'crop' | 'crops'>): string {
  const names = event_pictures(request).map((crop) => crop.sha256)
  assert(names.length <= pictures_count_max, 'a message carries a few pictures')
  assert(names.every((name) => name.length === 64), 'a picture is named by its sha256')
  return names.join(' ')
}

// Each new thing the agent says it is doing is one more step of the request, kept in order.
function steps_after(prior: BoardEvent, said: string | undefined, now_ms: number | undefined) {
  if (said === undefined || said === '' || now_ms === undefined) return prior.steps

  const steps = work_steps_added(prior.steps, said, now_ms)
  assert(steps.at(-1)?.text === said, 'the newest step is what was just said')
  assert(steps.length <= (prior.steps?.length ?? 0) + 1, 'one telling adds one step')
  return steps
}
