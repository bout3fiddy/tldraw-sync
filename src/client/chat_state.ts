// A board's chat as one page holds it: the conversation read from the Mac, a mark of the answers
// this device has seen, and the draft with its one request in flight. Any page with the board's
// link reads and sends. Each belongs to one board: another board's page starts with its own.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Editor } from 'tldraw'
import { assert, AssertionError } from '../shared/assert'
import { listening_key } from '../shared/board_chat'
import type { AgentMessage, AskedItem, ChatItem, ChatResponse } from '../shared/board_chat'
import { chat_poll_interval_ms } from '../shared/constants'
import {
  chat_fetch,
  draft_empty,
  draft_length_max,
  draft_filmed,
  draft_load,
  draft_parked_load,
  draft_parked_save,
  draft_save,
  draft_written,
  agent_end,
  agent_models,
  agent_start,
  event_stop,
  question_choose,
  pictures_added,
  pictures_fields,
  pictures_of,
  send_event,
  send_prepare,
  SendError,
  type Denied,
  type Draft,
  type DraftStores,
  type Outcome,
  type Receipt,
  type Send,
} from './chat_delivery'
import { agents_shown_max } from '../shared/addressed'
import {
  chat_rooms,
  lane_addressed,
  lane_chat,
  lane_open,
  reads_advanced,
  reads_by_chat,
  reads_by_lane,
  reads_none,
  unread_total,
  type Joined,
  type Reads,
} from './chat_lanes'
import { request_time_ms, thread_entries, type Local } from './chat_thread'
import type { Selection } from '../shared/chat_selection'
import type { CropDraft } from '../shared/chat_crop'
import { use_thumbs } from './picture_thumbs'
import { media_forget, media_keep } from './media_kept'
import { use_film, type Film } from './chat_film'
import { member_label_valid } from '../shared/board_member'
import type { VideoRef } from '../shared/chat_video'
import type { Thinkers } from '../shared/agent_models'
import { on_return } from './reconnect_watch'
import { request_page } from './page_in_front'
import { Chimes } from './chime'
import { follow_hub, follow_reads_changed, use_follow_reads_tick } from './follow_client'
import type { FollowReads } from '../shared/follow_state'

export type Chat = {
  readonly items: readonly ChatItem[] | null
  readonly messages: readonly AgentMessage[]

  // What the agents asked one another, shown in the asker's conversation.
  readonly asked?: readonly AskedItem[]
  readonly agents: readonly string[]

  // The agents connected now. Read alongside the conversation, and told at once when one comes
  // or goes, since the board lets a held question go then.
  readonly listening: readonly string[]
  readonly answers_count: number
  readonly denied: boolean

  // The agents the person could start here, set up on the Mac, and the one starting.
  readonly startable: readonly string[]
  readonly starting: string | null

  // Every agent of the board, even one alone, by name, and as the board knows each: with its id,
  // and the chat it carries on when it carries on one another agent began.
  readonly crew: readonly string[]
  readonly members: Joined
  readonly refresh: () => void
}

// Read one question at a time while the page is shown. The board holds each question until
// the chat changes, so an answer shows as it is given; a board that cannot hold one is asked
// again at the plain interval. A reply that says nothing changed is a few dozen bytes.
export function use_chat(session: string, linked: boolean, viewing: boolean): Chat {
  const [chat, chat_set] = useState<Omit<Chat, 'refresh'>>(chat_unread)
  const wake = useRef<() => void>(() => undefined)
  const readable = linked || viewing

  useEffect(() => {

    // An unstaffed board has no live traffic, but its conversation can still be opened.
    if (!readable) return

    const reader = chat_reader(session, linked, chat_set)
    wake.current = reader.run
    reader.run()

    // A question asked before the page was out of sight may never be answered: it is let go.
    const unreturned = on_return(reader.run)
    return () => {
      unreturned()
      reader.stop()
      wake.current = () => undefined
    }
  }, [session, linked, readable])

  const refresh = useCallback(() => wake.current(), [])
  return { ...chat, refresh }
}

type ChatShown = Omit<Chat, 'refresh'>
type Show = (chat: ChatShown) => void

const chat_unread: ChatShown = {
  items: null,
  messages: [],
  agents: [],
  listening: [],
  answers_count: 0,
  denied: false,
  startable: [],
  starting: null,
  crew: [],
  members: [],
}

export function chat_reader(session: string, linked: boolean, show: Show, ask = chat_read) {
  let stopped = false
  let timer = 0
  let since: number | null = null
  let shown: ChatShown | null = null

  // One read at a time. A refresh asked for while a read is under way ends that read, which
  // the board may be holding, and asks again.
  let flying: AbortController | null = null
  let again = false
  let starting = false

  // Whether the board answered with something new, so the next question follows at once.
  const read = async (gone: AbortSignal): Promise<boolean> => {
    const here = shown === null ? undefined : listening_key(shown.listening)
    const chat = window.document.hidden ? null : await ask(session, since, gone, here)

    if (stopped || chat === null) return false

    // While an agent starts, the board is asked again, at the plain interval, until it joins.
    starting = 'denied' in chat && chat.starting !== null

    if ('denied' in chat) {
      since = shown = null
      show(chat_denied(chat))
      return false
    }


    const next = chat_news(shown, chat)

    if (next === null) return false

    if (chat.items !== null) since = chat.changes_count

    show((shown = next))
    return true
  }
  const run = () => {
    if (stopped) return

    if (flying !== null) {
      again = true
      return flying.abort()
    }

    const gone = (flying = new AbortController())
    const began_ms = performance.now()
    window.clearTimeout(timer)
    void read(gone.signal).then((news) => {
      flying = null

      // A board with no agent is read once, unless asked again or while an agent starts.
      if (stopped || (!linked && !again && !starting)) return

      // A board that held the question, or had news, is asked again at once. One that
      // answered at once with nothing new, or did not answer, is asked at the plain interval.
      const waited_ms = performance.now() - began_ms
      const pause_ms = again || news ? 0 : chat_poll_interval_ms - waited_ms
      again = false
      timer = window.setTimeout(run, Math.max(chat_poll_pause_ms, pause_ms))
    })
  }
  const stop = () => {
    stopped = true
    window.clearTimeout(timer)
    flying?.abort()
  }
  return { run, stop }
}

const chat_denied = ({ startable, starting }: Denied): ChatShown => ({
  ...chat_unread,
  denied: true,
  startable,
  starting,
})

// Between questions, so a board that fails at once is not asked in a tight loop.
const chat_poll_pause_ms = 50

// What an answer changes on screen, or null for nothing. Who is on the board, and who of them is
// connected, can change while the conversation does not: that is news too, and the board is
// asked again at once, so a coming or going just after it is not missed.
function chat_news(shown: ChatShown | null, chat: ChatResponse): ChatShown | null {
  const agents = chat.agents ?? []
  const { items, listening, answers_count } = chat
  const startable = chat.startable ?? []
  const starting = chat.starting ?? null
  const crew = chat.crew ?? []
  const members = chat.members ?? []

  if (items !== null) {
    const messages = chat.messages ?? []
    const asked = chat.asked ?? []
    const offer = { startable, starting, crew, members }
    return { items, messages, asked, agents, listening, answers_count, denied: false, ...offer }
  }

  if (shown === null) return null

  const same =
    names_same(shown.agents, agents) &&
    names_same(shown.listening, listening) &&
    names_same(shown.startable, startable) &&
    names_same(shown.crew, crew) &&
    JSON.stringify(shown.members) === JSON.stringify(members) &&
    shown.starting === starting
  return same ? null : { ...shown, agents, listening, startable, starting, crew, members }
}

const names_same = (a: readonly string[], b: readonly string[]) => a.join('\n') === b.join('\n')

async function chat_read(session: string, since: number | null, gone: AbortSignal, here?: string) {
  try {
    return await chat_fetch(session, since, gone, here)
  } catch (error) {
    if (error instanceof AssertionError) throw error

    return null
  }
}

export const read_key = (session: string) => `tldraw-sync.chat.read.${session}`
const read_lanes_key = (session: string) => `tldraw-sync.chat.read.lanes.${session}`
const lane_key = (session: string) => `tldraw-sync.chat.lane.${session}`

// The answers this device has seen on this board, as counts of the board's answers. The
// first time a device reads a board, what is already there is history, not news. While the
// chat is on screen every answer in the lane on screen is seen as it arrives; an answer in
// another lane waits to be seen there. Other tabs on the device agree. The marks are kept by
// chat and given back by lane, as the chat reads them.
export function use_chat_read(session: string, chat: Chat, viewing: boolean, lane: string | null) {
  const [reads, reads_set] = useState<Reads>(() => reads_stored(session))
  const [visible, visible_set] = useState(() => !window.document.hidden)
  const remote_tick = use_follow_reads_tick()
  const loaded = chat.items !== null
  const joined = chat.members

  useEffect(() => {
    const changed = () => visible_set(!window.document.hidden)
    window.document.addEventListener('visibilitychange', changed)
    return () => window.document.removeEventListener('visibilitychange', changed)
  }, [])

  useEffect(() => {
    reads_set(reads_stored(session))
  }, [session, remote_tick])

  useEffect(() => {
    const heard = (event: StorageEvent) => {
      const ours = event.key === read_key(session) || event.key === read_lanes_key(session)
      if (ours) reads_set(reads_stored(session))
    }
    window.addEventListener('storage', heard)
    return () => window.removeEventListener('storage', heard)
  }, [session])

  useEffect(() => {
    if (!loaded) return

    const seen_now = viewing && (!follow_hub.active() || visible)
    const chat_on = lane === null ? null : lane_chat(joined, lane)
    const migrated = reads_by_chat(reads, joined)
    const next = reads_advanced(migrated, chat.answers_count, seen_now, chat_on)

    if (next !== reads) {
      reads_set(next)
      reads_store(session, next)
    }
    if (next.all !== null && follow_hub.active()) {
      const remote = follow_hub.latest()?.reads[session]
      if (reads_ahead(next, remote)) {
        follow_hub.push_read({ board: session, all: next.all, lanes: next.lanes })
      }
    }
  }, [session, loaded, viewing, visible, lane, joined, reads, chat.answers_count, remote_tick])

  const by_lane = useMemo(() => reads_by_lane(reads, joined), [reads, joined])
  const entries = thread_entries(chat.items ?? [], [], reads.all, chat.messages, joined)
  return { read_seq: reads.all, reads: by_lane, unread: unread_total(entries, by_lane) }
}

const count_stored = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export function reads_stored(session: string): Reads {
  try {
    const all = Number(window.localStorage.getItem(read_key(session)) ?? 'NaN')
    const kept: unknown = JSON.parse(window.localStorage.getItem(read_lanes_key(session)) ?? '{}')
    const pairs = kept !== null && typeof kept === 'object' ? Object.entries(kept) : []
    const lanes = pairs.filter(
      (pair): pair is [string, number] => pair[0] !== '' && count_stored(pair[1]),
    )
    return { all: count_stored(all) ? all : null, lanes: marks_latest(lanes) }
  } catch {
    return { all: null, lanes: {} }
  }
}

// One answer seen from elsewhere than its chat, as Home's tick sees it: its chat's mark goes up
// to it. An answer in no chat is seen in every one. A board this device has never read is all
// history already.
export function answer_seen(session: string, seq: number, chat: string | null): void {
  assert(Number.isSafeInteger(seq) && seq > 0, 'an answer has a place among the answers')
  const reads = reads_stored(session)

  if (reads.all === null) {
    follow_hub.push_read({ board: session, ...(chat === null ? { all: seq } : { chat, seq }) })
    return
  }

  if (chat === null) {
    if (reads.all < seq) {
      reads_store(session, { ...reads, all: seq })
      follow_reads_changed()
    }
    follow_hub.push_read({ board: session, all: seq })
    return
  }

  if ((reads.lanes[chat] ?? 0) < seq) {
    reads_store(session, { ...reads, lanes: { ...reads.lanes, [chat]: seq } })
    follow_reads_changed()
  }
  follow_hub.push_read({ board: session, chat, seq })
}

// Whether this device holds any read mark (overall or per-lane) ahead of the host's marks.
export function reads_ahead(local: Reads, remote: FollowReads | undefined): boolean {
  if (local.all === null) return false
  if (remote === undefined || local.all > remote.all) return true
  return Object.entries(local.lanes).some(([key, mark]) => mark > (remote.lanes[key] ?? 0))
}

// Merge synced read watermarks from the host into this device's local marks, monotonically.
export function reads_merge_remote(session: string, remote: FollowReads): boolean {
  const local = reads_stored(session)
  const next_all = Math.max(local.all ?? 0, remote.all)
  const lanes: Record<string, number> = { ...local.lanes }
  let lane_changed = false
  for (const [key, mark] of Object.entries(remote.lanes)) {
    const merged = Math.max(lanes[key] ?? 0, mark)
    if (merged !== lanes[key]) {
      lanes[key] = merged
      lane_changed = true
    }
  }
  const changed = local.all === null || next_all !== local.all || lane_changed
  if (!changed) return false
  reads_store(session, { all: next_all, lanes })
  return true
}

// Apply an unsent draft text from another device to local storage for the board/chat slot.
// On initial hydration, an empty remote draft never wipes a non-empty local draft (e.g. a reload
// before the 200ms debounce finished pushing the local words).
export function draft_remote_apply(
  session: string,
  chat: string | null,
  text: string,
  initial = false,
): void {
  if (initial && text === '') return
  try {
    const board = draft_load(session, stores)
    if (board.pending !== null) return
    if (chat === null || board.chat === chat) {
      if (board.text !== text) draft_save(session, stores, { ...board, text })
      return
    }
    if (board.chat === undefined && !draft_written(board)) {
      if (text !== '') draft_save(session, stores, { ...board, chat, text })
      return
    }
    const parked = draft_parked_load(session, stores, chat)
    if (parked.text !== text) draft_parked_save(session, stores, { ...parked, text })
  } catch (error) {
    if (error instanceof AssertionError) throw error
  }
}

// The marks of the chats read latest, as many as a board shows agents: a chat's mark is the
// count of answers when it was last on screen, so the oldest go first.
function marks_latest(marks: readonly (readonly [string, number])[]): Record<string, number> {
  const latest = [...marks].sort((a, b) => b[1] - a[1]).slice(0, agents_shown_max)
  assert(latest.length <= agents_shown_max, 'a board keeps a bounded number of marks')
  return Object.fromEntries(latest)
}

function reads_store(session: string, reads: Reads): void {
  assert(count_stored(reads.all), 'a read mark is a count')
  assert(Object.values(reads.lanes).every(count_stored), 'a read mark is a count')
  const lanes = marks_latest(Object.entries(reads.lanes))

  try {
    window.localStorage.setItem(read_key(session), String(reads.all))
    window.localStorage.setItem(read_lanes_key(session), JSON.stringify(lanes))
  } catch {
    // Without storage the marks last as long as the page.
  }
}

// The chat on screen, on a board with several: the one last chosen on this device, or the chat
// it was carried on into, else the first. Null on a board with one. An agent started from this
// device opens its chat once it joins.
function use_chat_lane(session: string, chat: ChatShown, joined: Joined) {
  const [chosen, chosen_set] = useState<string | null>(() => lane_stored(session))
  const entries = thread_entries(chat.items ?? [], [], null, chat.messages, joined, chat.asked)
  const lane = lane_open(chat_rooms(entries, joined, reads_none), joined, chosen)
  const lane_keep = useCallback(
    (name: string) => {
      chosen_set(name)
      chat_lane_keep(session, name)
    },
    [session],
  )
  const lane_set = useCallback(
    (name: string) => {
      lane_keep(name)
      follow_hub.push_place({ board: session, lane: lane_chat(joined, name) })
    },
    [session, joined, lane_keep],
  )

  useEffect(
    () =>
      follow_hub.on_place((place) => {
        if (place.board === session && place.lane !== null) lane_keep(place.lane)
      }),
    [session, lane_keep],
  )

  // The chat chosen is kept by its id once its agent is known here, as the marks of what has
  // been read are: kept by the agent's name, ending the agent of the chat on screen turned the
  // chat to another as soon as the board held a second earlier chat.
  useEffect(() => {
    const kept = chosen === null ? null : lane_chat(joined, chosen)

    if (kept !== null && kept !== chosen) lane_keep(kept)
  }, [chosen, joined, lane_keep])
  const awaiting = useRef<{ crew: readonly string[]; at_ms: number } | null>(null)
  const crew = useRef(chat.crew)
  crew.current = chat.crew
  const follow = useCallback(() => {
    awaiting.current = { crew: crew.current, at_ms: Date.now() }
  }, [])
  useEffect(() => {
    const waiting = awaiting.current

    if (waiting === null) return

    if (Date.now() - waiting.at_ms > follow_ms_max) {
      awaiting.current = null
      return
    }

    const joined_now = chat.crew.find((name) => !waiting.crew.includes(name))

    if (joined_now === undefined) return

    awaiting.current = null
    lane_set(joined_now)
  }, [chat.crew, lane_set])
  return { lane, lane_set, follow }
}

// The chat a board opens on, on this device: an agent's name, or its chat's id.
export function chat_lane_keep(session: string, name: string): void {
  try {
    window.localStorage.setItem(lane_key(session), name)
  } catch {
    // Without storage the choice lasts as long as the page.
  }
}

// As long as the board waits for a started agent to join.
const follow_ms_max = 120_000

export function lane_stored(session: string): string | null {
  try {
    return window.localStorage.getItem(lane_key(session))
  } catch {
    return null
  }
}

const stores: DraftStores = {
  get local() {
    return window.localStorage
  },
  get tab() {
    return window.sessionStorage
  },
}

const thumbs_store = () => window.localStorage

// The message of the board whose chat this page holds, by board: a video that arrives after the
// person has turned to another chat or board goes into its own message, wherever it is now.
type FilmTaker = (chat: string | undefined, video: VideoRef) => void
const film_takers = new Map<string, FilmTaker>()

function film_landed(session: string, chat: string | undefined, video: VideoRef): void {
  const taker = film_takers.get(session)

  if (taker !== undefined) return taker(chat, video)

  film_landed_saved(session, chat, video)
}

// A video for a message not on screen: the board's draft when it is that chat's, else the
// message put by for its chat. One that cannot be read or kept is left as it was, and the video
// waits on the Mac unnamed, as a removed one does.
function film_landed_saved(session: string, chat: string | undefined, video: VideoRef): void {
  try {
    const board = draft_load(session, stores)

    if (chat === undefined || board.chat === undefined || board.chat === chat) {
      const next = draft_filmed(board, video)

      if (next !== null) draft_save(session, stores, next)

      return
    }

    const parked = draft_filmed(draft_parked_load(session, stores, chat), video)

    if (parked !== null) draft_parked_save(session, stores, parked)
  } catch (error) {
    if (error instanceof AssertionError) throw error
  }
}

// The chat the field writes in, by its id, on a board with several; else none.
function composer_chat(lane: string | null, joined: Joined): string | undefined {
  if (lane === null) return undefined

  const chat = lane_chat(joined, lane)
  return member_label_valid(chat) ? chat : undefined
}

type ComposerProps = {
  session: string
  online: boolean
  linked: boolean
  editor: Editor | null
  chat: Chat

  // The agent the field's words go to, on a board with several.
  lane: string | null
}

// The draft as loaded. Words still in the field that are also the unconfirmed request were
// mid-send when the page went away: the request holds them now, above the field.
function draft_initial(session: string): { draft: Draft; readable: boolean } {
  try {
    const draft = draft_load(session, stores)
    const sent = draft.pending?.text ?? ''

    // Sent from a lane, the words went with the agent's name before them.
    const named = sent.startsWith('@') && draft.text !== '' && sent.endsWith(` ${draft.text}`)
    const moved = draft.pending !== null && (sent === draft.text || named)
    return { draft: moved ? { ...draft_empty, pending: draft.pending } : draft, readable: true }
  } catch {
    return { draft: draft_empty, readable: false }
  }
}

type BoardChatProps = {
  session: string
  linked: boolean
  online: boolean
  editor: Editor | null
  viewing: boolean
}

// A chime when an answer arrives or an agent asks, on any view of the board. Any touch on the
// page lets it be heard: the person has always touched it before an agent answers them.
function use_chimes(session: string, chat: Chat) {
  const chimes = useMemo(() => new Chimes(), [session])

  useEffect(() => {
    const touched = () => chimes.wake()
    window.addEventListener('pointerup', touched, true)
    window.addEventListener('keydown', touched, true)
    return () => {
      window.removeEventListener('pointerup', touched, true)
      window.removeEventListener('keydown', touched, true)
    }
  }, [chimes])

  useEffect(() => {
    if (chat.items !== null) chimes.read(chat.answers_count, chat.items)
  }, [chimes, chat.answers_count, chat.items])
}

// Everything a page needs for its board's chat, whichever view is shown: the unread mark
// stays current on the tabs, and a message in flight settles even after the chat is left.
export function use_board_chat(props: BoardChatProps) {
  const { session, linked, viewing } = props
  const chat = use_chat(session, linked, viewing)
  const joined = chat.members
  const { lane, lane_set, follow } = use_chat_lane(session, chat, joined)
  const { read_seq, reads, unread } = use_chat_read(session, chat, viewing, lane)
  use_chimes(session, chat)
  const composer_props = { ...props, chat, lane }
  const composer = use_composer(composer_props)
  const present = agents_present(chat, linked, props.online)
  const refresh = chat.refresh
  const stop = useCallback(
    (id: string) => void event_stop(session, id).then(refresh, refresh),
    [session, refresh],
  )
  const agents = use_agent_actions(session, refresh, follow)
  return {
    chat,
    joined,
    present,
    read_seq,
    reads,
    unread,
    lane,
    lane_set,
    composer,
    composer_props,
    stop,
    actions: agents,
  }
}

// What the person does to the board's agents: start one, end one, answer one's question. Each
// says how it went, for the place it was pressed: done, refused, or this device not paired.
export type AgentActions = {
  // In a new chat, or carrying on the chat named by the id of the agent that began it; with the
  // model chosen, or the agent's own.
  start: (agent: string, chat?: string, model?: string) => Promise<AgentOutcome>
  end: (agent: string) => Promise<AgentOutcome>
  choose: (id: string, key: string, choice: number) => Promise<AgentOutcome>

  // The models each agent may work with, or null when the board does not say.
  models: () => Promise<Record<string, Thinkers> | null>
}

export type AgentOutcome = 'done' | 'refused' | 'unpaired'

function use_agent_actions(session: string, refresh: () => void, follow: () => void): AgentActions {
  return useMemo(() => {
    const told = async (sent: Promise<boolean | 'unpaired'>): Promise<AgentOutcome> => {
      const outcome = await sent.catch(() => false as const)
      refresh()
      return outcome === 'unpaired' ? 'unpaired' : outcome ? 'done' : 'refused'
    }
    return {
      start: (agent, chat, model) => {
        follow()
        return told(agent_start(session, agent, chat, model))
      },
      end: (agent) => told(agent_end(session, agent)),
      choose: (id, key, choice) => told(question_choose(session, id, key, choice)),
      models: () => agent_models(session),
    }
  }, [session, refresh, follow])
}

// Whether an agent is connected now to hear what is sent, or null until the board has said.
// Without the Mac, or with no agent linked, none is.
export function agents_present(chat: Chat, linked: boolean, online: boolean): boolean | null {
  if (!online || !linked || chat.denied) return false

  if (chat.items === null) return null

  return chat.listening.length > 0
}

export type Composer = ReturnType<typeof use_composer>

function use_composer(props: ComposerProps) {
  const { session } = props
  const [initial] = useState(() => draft_initial(session))
  const mounted = use_mounted()
  const draft = useRef<Draft>(initial.draft)
  const [shown, shown_set] = useState<Draft>(initial.draft)
  const [busy, busy_set] = useState(false)
  const [refusal, refusal_set] = useState<string | null>(null)
  const [doubt, doubt_set] = useState('')
  const [stored, stored_set] = useState(true)
  const [sent, sent_set] = useState<{ send: Send; receipt: Receipt } | null>(null)
  const [returned, returned_set] = useState<{ send: Send; message: string } | null>(null)
  const locked = useRef(false)
  const field_sent = useRef<string | null>(null)

  // Lenient: an edit is kept for this visit even when the device cannot save it.
  const keep = useCallback(
    (next: Draft) => {
      if (!mounted.current) return

      draft.current = next
      shown_set(next)

      try {
        draft_save(session, stores, next)
        stored_set(true)
      } catch (error) {
        if (error instanceof AssertionError) throw error

        stored_set(false)
      }
    },
    [session],
  )

  use_pending_settled(props.chat.items, busy, draft, keep)
  const { thumbs, ...thumbs_kept } = use_thumbs(session, thumbs_store)
  const editable = () => !locked.current && initial.readable && !draft.current.pending
  const attached = (next: Draft) => {
    keep(next)
    refusal_set(null)
  }
  const carried = composer_carried(draft, editable, attached, () => film.drop())
  const choosable = () => editable() && props.linked
  const film = use_film(session, shown.chat, choosable, carried.video_set, film_landed)
  use_film_taker(session, draft, keep)
  use_remote_draft(session, locked, draft, keep)
  const sets = { busy_set, refusal_set, doubt_set, sent_set, returned_set }
  const flight = { props, draft, keep, locked, field_sent, thumbs_kept, film, ...sets }
  const send = () => void composer_send(flight)
  const send_led = (lead: string) => composer_send_led(flight, lead)
  const retry = () => void composer_retry(flight)
  const change = (text: string) => {
    if (locked.current || text.length > draft_typing_length_max) return

    refusal_set(null)
    keep({ ...draft.current, text })
    follow_hub.push_draft(session, draft.current.chat ?? null, text)
  }
  const turning = { props, draft, keep, change, film, locked, busy, stored_set, refusal_set }
  const carry = use_chat_turns({ ...turning, readable: initial.readable })
  type Begun = (request_id: string) => void
  const aside = (text: string, selection: Selection | undefined, begun: Begun) =>
    initial.readable ? composer_aside(flight, text, selection, begun) : aside_unreadable
  const locals = composer_locals(sent, shown.pending, busy, doubt)
  const readable = initial.readable
  const acts = { send, send_led, retry, change, carry, aside, returned_set, thumbs, ...carried }
  return { ...shown, readable, stored, busy, refusal, locals, returned, film, ...acts }
}

// Whether the component is still on the page: an answer that comes after it has gone changes
function use_remote_draft(
  session: string,
  locked: { readonly current: boolean },
  draft: { readonly current: Draft },
  keep: (next: Draft) => void,
): void {
  useEffect(
    () =>
      follow_hub.on_draft(({ board, chat: remote_chat, text }) => {
        if (board !== session || locked.current || draft.current.pending !== null) return
        const current_chat = draft.current.chat ?? null
        const same = remote_chat === null || current_chat === null || current_chat === remote_chat
        if (same && draft.current.text !== text) keep({ ...draft.current, text })
      }),
    [session, locked, draft, keep],
  )
}

// Whether the component is still on the page: an answer that comes after it has gone changes
// nothing.
function use_mounted(): { readonly current: boolean } {
  const mounted = useRef(false)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return mounted
}

type Turns = {
  props: ComposerProps
  draft: { current: Draft }
  keep: (next: Draft) => void
  change: (text: string) => void
  film: Pick<Film, 'carried'>
  locked: { current: boolean }
  busy: boolean
  readable: boolean
  stored_set: (stored: boolean) => void
  refusal_set: (refusal: string | null) => void
}

// On a board with several chats, the field holds the message of the chat on screen, and turns
// with the chat, never while a request flies: until the Mac has it, its words are still the
// field's. A name finished in the field turns the chat to its agent's, with the words after it.
function use_chat_turns(turns: Turns) {
  const { props, busy, readable } = turns
  const on = composer_chat(props.lane, props.chat.members)
  const heard = props.chat.items !== null
  useEffect(() => {
    if (on !== undefined && heard && !busy && readable) composer_turn(turns, on)
  }, [on, heard, busy])

  return (name: string, words: string) => {
    if (turns.locked.current || words.length > draft_typing_length_max) return

    const known = props.chat.members.some((who) => who.label === name)
    const to = known ? composer_chat(name, props.chat.members) : undefined

    if (to === undefined || !readable) return turns.change(words)

    composer_turn(turns, to, words)
  }
}

// Turned to another chat, the message written so far is put by for its own chat and that
// chat's is taken up; the request in flight stays the board's. Words given are the field's new
// words, taken to the chat turned to, after its own where there is room, else left where they
// were typed.
function composer_turn(turns: Turns, to: string, words?: string): void {
  const { props, draft, keep, change } = turns
  const { session } = props
  const current = draft.current

  if (current.chat === to) return words === undefined ? undefined : change(words)

  // Written before the board had several chats, the message is the first chat's.
  if (current.chat === undefined) {
    turns.film.carried(to)
    return keep({ ...current, text: words ?? current.text, chat: to })
  }

  let next: Draft

  try {
    next = draft_parked_load(session, stores, to)
  } catch (error) {
    if (error instanceof AssertionError) throw error

    next = { ...draft_empty, chat: to }
  }

  let left = words === undefined ? current : { ...current, text: '' }

  if (words !== undefined) {
    const room = next.text.length + 2 + words.length <= draft_typing_length_max

    if (room) next = { ...next, text: words_join(next.text, words) }
    else left = { ...current, text: words }
  }

  try {
    draft_parked_save(session, stores, left)
  } catch (error) {
    if (error instanceof AssertionError) throw error

    // What cannot be put by stays in the field.
    turns.stored_set(false)
    return words === undefined ? undefined : change(words)
  }

  turns.refusal_set(null)
  const { pending, aside } = current
  keep({ ...next, pending, ...(aside && { aside }), chat: to })
  draft_parked_save(session, stores, { ...draft_empty, chat: to })
}

// While the board's chat is on this page, a video that arrives for the message on screen goes
// into the field's draft, and one for another chat's message into that message, put by.
function use_film_taker(session: string, draft: { current: Draft }, keep: (next: Draft) => void) {
  useEffect(() => {
    const taker: FilmTaker = (chat, video) => {
      if (chat !== undefined && draft.current.chat !== chat) {
        return film_landed_saved(session, chat, video)
      }

      const next = draft_filmed(draft.current, video)

      if (next !== null) keep(next)
    }
    film_takers.set(session, taker)
    return () => {
      if (film_takers.get(session) === taker) film_takers.delete(session)
    }
  }, [session, draft, keep])
}

// What is attached to the draft and how it changes. Nothing changes while a message is on
// its way, or when the draft could not be read.
function composer_carried(
  draft: { current: Draft },
  editable: () => boolean,
  keep: (next: Draft) => void,
  film_drop: () => void,
) {
  // Shapes take the place of a video too, even one still on its way.
  const attach = (fields: Pick<Draft, 'selection' | 'preview'>) => {
    if (!editable()) return

    if (fields.selection) film_drop()

    keep(draft_attached(draft.current, fields))
  }

  // One more picture for the message, after those it holds. Throws a `SendError` that says
  // why when the message can carry no more.
  const picture_add = (picture: CropDraft) => {
    if (!editable()) return

    const pictures = pictures_added(pictures_of(draft.current), picture)
    keep({ ...draft_attached(draft.current, {}), ...pictures_fields(pictures) })
  }
  const picture_remove = (index: number) => {
    if (!editable()) return

    const pictures = pictures_of(draft.current).filter((_, at) => at !== index)
    keep({ ...draft.current, ...pictures_fields(pictures) })
  }
  const voice_set = (voice: Draft['voice']) => {
    if (editable()) keep(draft_voiced(draft.current, voice))
  }

  // A video arrives while the field is free, or while a message made beside it is sent: that
  // one never takes what the field holds.
  const video_set = (video: VideoRef | undefined) => {
    const next = draft_filmed(draft.current, video)

    if (next !== null) keep(next)
  }
  return { attach, picture_add, picture_remove, voice_set, video_set }
}

// Shapes take the place of whatever was attached, and go without a recording or a video, as a
// request must. With no shapes, nothing is attached: a recording or a video stays, for
// pictures to go beside.
function draft_attached(draft: Draft, fields: Pick<Draft, 'selection' | 'preview'>): Draft {
  const { selection, preview } = fields
  const voice = selection ? undefined : draft.voice
  const video = selection ? undefined : draft.video
  return { ...draft, selection, preview, crop: undefined, crops: undefined, voice, video }
}

function draft_voiced(draft: Draft, voice: Draft['voice']): Draft {
  const selection = voice ? undefined : draft.selection
  const preview = voice && !draft.crop ? undefined : draft.preview
  return { ...draft, selection, preview, voice }
}

// What this device holds that the board's chat may not show yet. A confirmed request is shown
// as confirmed until the board's chat shows it itself; an unconfirmed one, until it is sent.
function composer_locals(
  sent: { send: Send; receipt: Receipt } | null,
  pending: Send | null,
  busy: boolean,
  doubt: string,
): Local[] {
  const locals: Local[] = []

  if (sent !== null) {
    const { send, receipt } = sent
    locals.push({ send, state: receipt.state, at_ms: receipt.created_at_ms, detail: '' })
  }

  if (pending !== null) {
    const state = busy ? 'sending' : 'unconfirmed'
    const at_ms = request_time_ms(pending.request_id)
    locals.push({ send: pending, state, at_ms, detail: busy ? '' : doubt })
  }

  assert(locals.length <= 2, 'one request confirmed and one waiting, at most')
  return locals
}

// What may be typed: one note and room for words handed back after a refusal.
const draft_typing_length_max = 16384
assert(draft_typing_length_max + 2 + 8000 <= draft_length_max, 'handed-back words always fit')

// A request this device could not confirm, which the board turns out to hold, was sent: the
// board shows it now, and it is never sent again. One still in flight is its send's to settle.
function use_pending_settled(
  items: readonly ChatItem[] | null,
  busy: boolean,
  draft: { current: Draft },
  keep: (next: Draft) => void,
) {
  useEffect(() => {
    const pending = draft.current.pending

    if (busy || items === null || pending === null) return

    if (items.some((item) => item.request_id === pending.request_id)) {
      keep({ ...draft.current, pending: null, aside: undefined })
    }
  }, [items, busy, draft, keep])
}

type Flight = {
  props: ComposerProps
  draft: { current: Draft }
  keep: (next: Draft) => void
  locked: { current: boolean }

  // The field's words as they were when it last sent, before any agent's name was put first.
  field_sent: { current: string | null }
  busy_set: (busy: boolean) => void
  refusal_set: (refusal: string | null) => void
  doubt_set: (doubt: string) => void
  sent_set: (sent: { send: Send; receipt: Receipt } | null) => void

  // A request made beside the field that the board refused: its maker takes it back.
  returned_set: (returned: { send: Send; message: string } | null) => void

  // Small copies of a request's pictures, kept on this device for the thread to show.
  thumbs_kept: {
    keep: (request_id: string, pictures: readonly CropDraft[], frame?: string) => Promise<void>
    forget: (request_id: string) => void
  }

  // The message's video, which must have arrived before the message goes.
  film: Pick<Film, 'arriving' | 'frame_of' | 'film_of'>
}

// A pinned selection is a complete message even without words or a live editor selection.
export function composer_ready(composer: Composer, props: ComposerProps): boolean {
  const { online, linked } = props
  const words = composer.text.trim() !== ''
  const held = !!composer.crop || !!composer.voice || !!composer.video || !!composer.selection
  return (
    linked &&
    online &&
    props.chat.items !== null &&
    !props.chat.denied &&
    composer.readable &&
    !composer.busy &&
    composer.pending === null &&
    composer.film.arriving === null &&
    (held || words)
  )
}

// The words in the field, saved as a request before a byte is sent, then sent once. Lines made
// elsewhere, such as the takes from the canvas, may lead the words, and go with all the field
// holds. Says what came of it, or nothing where no request was made.
async function composer_send(flight: Flight, lead?: string): Promise<Outcome | null> {
  const { props, draft, locked } = flight
  const { online, linked, session } = props
  const current = draft.current

  if (locked.current || !online || !linked || current.pending !== null) return null

  // A recording or takes may be sent while a video is still on its way: they wait for it.
  if (flight.film.arriving !== null) {
    flight.refusal_set(film_waiting[flight.film.arriving.state])
    return null
  }

  let request: Send

  try {
    const { text, selection, crop, voice, crops, video } = current
    const said = lead === undefined ? text : words_join(lead, text.trim())
    const words = lane_addressed(said, props.chat.agents, props.lane)
    const page = request_page(props.editor)
    request = send_prepare(words, selection, crop, voice, crops, video, page)
  } catch (error) {
    if (!(error instanceof SendError)) throw error

    flight.refusal_set(error.message)
    return null
  }

  // The request holds the pictures from here on: a device keeps one copy of each, not two.
  const held = { crop: undefined, crops: undefined, voice: undefined, video: undefined }
  const sending = { ...current, ...held, pending: request }

  // Strict: a request that cannot be saved cannot be retried, so it is not sent.
  try {
    draft_save(session, stores, sending)
  } catch (error) {
    if (error instanceof AssertionError) throw error

    flight.refusal_set('This device cannot save the message. Nothing was sent.')
    return null
  }

  flight.field_sent.current = current.text
  flight.keep(sending)
  const frame = request.video && flight.film.frame_of(request.video.sha256)
  void flight.thumbs_kept.keep(request.request_id, pictures_of(request), frame)
  const film = request.video ? flight.film.film_of(request.video.sha256) : null
  void media_keep(session, request.request_id, pictures_of(request), film)
  return composer_fly(flight, request, true)
}

const film_waiting = {
  arriving: 'The video is still on its way to the computer.',
  failed: 'The video did not arrive. Send it again, or remove it.',
} as const

// Whether the message led by these lines is the board's, or waits to be sent again.
async function composer_send_led(flight: Flight, lead: string): Promise<boolean> {
  const outcome = await composer_send(flight, lead)
  return outcome !== null && outcome.ok !== false
}

async function composer_retry(flight: Flight) {
  const { props, draft, locked } = flight
  const pending = draft.current.pending

  if (locked.current || pending === null || !props.linked || !props.online) return

  await composer_fly(flight, pending, false)
}

// What became of a message sent beside the field: the board has it, nobody knows yet and it
// waits above the field to be sent again, or it was refused and nothing happened.
export type AsideOutcome =
  | { readonly kind: 'sent' }
  | { readonly kind: 'waiting' }
  | { readonly kind: 'refused'; readonly message: string }

const aside_unreadable: Promise<AsideOutcome> = Promise.resolve({
  kind: 'refused',
  message: 'Cannot read this board’s draft. Check the chat before sending.',
})

// A complete message made elsewhere on the page, such as comments pinned to shapes, sent as
// the field's own are: saved as the one request before a byte leaves, then sent once. The
// field, and whatever is attached to it, are left exactly as they were. `begun` is told the
// request's id before it is saved, so its maker can tell after a reload what became of it.
async function composer_aside(
  flight: Flight,
  text: string,
  selection: Selection | undefined,
  begun: (request_id: string) => void,
): Promise<AsideOutcome> {
  const { props, draft, locked } = flight
  const current = draft.current

  if (locked.current || current.pending !== null) {
    return { kind: 'refused', message: 'The last message is still being sent.' }
  }

  if (!props.online || !props.linked) return { kind: 'refused', message: 'Lost the computer.' }

  let request: Send

  try {
    const page = request_page(props.editor)
    request = send_prepare(text, selection, undefined, undefined, undefined, undefined, page)
  } catch (error) {
    if (error instanceof SendError) return { kind: 'refused', message: error.message }

    throw error
  }

  begun(request.request_id)
  const sending = { ...current, pending: request, aside: true as const }

  try {
    draft_save(props.session, stores, sending)
  } catch (error) {
    if (error instanceof AssertionError) throw error

    return { kind: 'refused', message: 'This device cannot save the message. Nothing was sent.' }
  }

  flight.keep(sending)
  const outcome = await composer_flown(flight, request)
  const after = flight.draft.current
  assert(after.pending?.request_id === request.request_id, 'only its own request settles')

  if (outcome.ok === null) {
    flight.doubt_set(outcome.message)
    return { kind: 'waiting' }
  }

  flight.keep({ ...after, pending: null, aside: undefined })

  if (outcome.ok === false) return { kind: 'refused', message: outcome.message }

  flight.sent_set({ send: request, receipt: outcome.receipt })
  flight.doubt_set('')
  flight.props.chat.refresh()
  return { kind: 'sent' }
}

// One request in flight at a time. A second tap or key while it flies does nothing.
async function composer_fly(flight: Flight, request: Send, from_field: boolean) {
  const outcome = await composer_flown(flight, request)
  composer_settle(flight, request, outcome, from_field)
  return outcome
}

async function composer_flown(flight: Flight, request: Send): Promise<Outcome> {
  const { props, locked } = flight
  assert(!locked.current, 'one request flies at a time')
  locked.current = true
  flight.busy_set(true)
  flight.refusal_set(null)
  let outcome: Outcome

  try {
    outcome = await request_fly(props.session, request)
  } finally {
    locked.current = false
    flight.busy_set(false)
  }

  return outcome
}

// `ok: null` means nobody knows whether the Mac has the request: it stays, to be sent again.
async function request_fly(session: string, request: Send): Promise<Outcome> {
  try {
    return await send_event(session, request)
  } catch (error) {
    if (error instanceof AssertionError) throw error

    const message = error instanceof SendError ? error.message : unconfirmed_detail
    return { ok: null, message }
  }
}

export const unconfirmed_detail = 'No confirmation. Send again to retry the same message.'

// What the Mac's answer leaves. Confirmed: the request is the board's, the field is cleared of
// the words it sent, and the sketch comes off. Refused: nothing happened, and the words go
// back into the field. Unknown: the request waits above the field, and the field is free.
function composer_settle(flight: Flight, request: Send, outcome: Outcome, from_field: boolean) {
  const current = flight.draft.current
  assert(current.pending?.request_id === request.request_id, 'only its own request settles')

  if (current.aside) return aside_settle(flight, request, outcome)

  const words = request.text ?? ''
  const sent_from_field = from_field && current.text === (flight.field_sent.current ?? words)

  const selection = from_field ? undefined : current.selection

  // The message stays the chat's it was written in.
  const chat = current.chat === undefined ? {} : { chat: current.chat }

  if (outcome.ok === true) {
    const text = sent_from_field ? '' : current.text
    flight.keep({ text, selection, include_sketch: false, pending: null, ...chat })
    if (sent_from_field) follow_hub.push_draft(flight.props.session, current.chat ?? null, '')
    flight.sent_set({ send: request, receipt: outcome.receipt })
    flight.doubt_set('')
    flight.props.chat.refresh()
    return
  }

  if (outcome.ok === false) {

    // From the field the words never left it. From above it, they are put back before what
    // has been written since, so nothing is lost.
    const back = from_field ? current.text : words_join(words, current.text)
    flight.keep({
      ...draft_empty,
      ...chat,
      text: back,
      selection: request.selection,
      crop: request.crop,
      crops: request.crops,
      voice: request.voice,
      video: request.video,
      preview: request.selection ? current.preview : undefined,
    })
    flight.thumbs_kept.forget(request.request_id)
    void media_forget(flight.props.session, request.request_id)
    flight.refusal_set(outcome.message)
    return
  }

  flight.doubt_set(outcome.message)
  flight.keep({
    ...current,
    text: sent_from_field ? '' : current.text,
    selection,
    crop: undefined,
    crops: undefined,
    voice: undefined,
    video: undefined,
    preview: undefined,
  })
}

// A request made beside the field, sent again from the chat. Whatever comes of it, the field
// keeps its words and its attachment: they were never part of it. Refused, it goes back to
// its maker, which shows it as it was made.
function aside_settle(flight: Flight, request: Send, outcome: Outcome) {
  const current = flight.draft.current
  assert(current.aside === true, 'only a request made beside the field settles here')

  if (outcome.ok === null) return flight.doubt_set(outcome.message)

  flight.keep({ ...current, pending: null, aside: undefined })
  flight.doubt_set('')

  if (outcome.ok === false) return flight.returned_set({ send: request, message: outcome.message })

  flight.sent_set({ send: request, receipt: outcome.receipt })
  flight.props.chat.refresh()
}

function words_join(earlier: string, later: string): string {
  const joined = earlier === '' || later === '' ? earlier + later : `${earlier}\n\n${later}`
  assert(joined.length <= draft_length_max, 'handed-back words fit the draft')
  return joined
}
