// The board's chat: a column of the person's messages and the agent's answers on the vellum,
// at a reading measure, with the composer at its foot. Each message keeps a receipt of what
// became of it, and an answer that drew on the Agent canvas offers a way there. Words go
// alone unless the person has explicitly attached shapes to the message.
//
// What the agents are doing stands in one place: from when an agent takes a request until its
// answer's first words come, its line stands just above the composer, so the person sees it
// without scrolling. It breathes while the agent thinks and writes out what the agent says it
// is doing; then the answer takes its place in the thread, under the request, and grows there.
// A question the agent asks stays in the thread, where it was asked. A line also stands under
// a recording while it is being heard.

import { film_key, type Thumbs } from './picture_thumbs'
import { film_length } from './chat_film'
import { Wave } from './chat_voice'
import { agent_tint } from './agent_color'
import { AgentDisc } from './agent_disc'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { assert } from '../shared/assert'
import type { Role } from '../shared/constants'
import {
  chat_named,
  chat_rooms,
  lane_entries,
  lane_words,
  room_open,
  type Joined,
  type Reads,
  type Room,
} from './chat_lanes'
import type { Chat } from './chat_state'
import { composer_ready, type Composer } from './chat_state'
import {
  receipt_ended,
  receipt_label,
  receipt_trouble,
  thread_entries,
  type Answer,
  type Entry,
  type Mine,
} from './chat_thread'
import { ChatComposer } from './chat_composer'
import { AnswerText, SlipText } from './chat_message'
import { Typed, WorkDone, WorkLine } from './chat_work'
import { use_tray_handoff, work_docked, work_split } from './chat_dock'
import { Grow, rise_in } from './motion'
import { AgentsCrew, AgentsStart, QuestionCard, type ChatsToggle } from './chat_agents'
import { ChatSwitch, ChatsSheet, room_name, room_when } from './chat_rooms'
import type { AgentActions } from './chat_state'
import { AskedLine } from './chat_asked'
import { icon_boards, icon_film, icon_newest, icon_retry } from './icons'

export type ChatProps = {
  role: Role
  title: string
  linked: boolean
  online: boolean
  chat: Chat

  // Whether an agent is connected, or null until the board has said.
  present: boolean | null
  read_seq: number | null
  reads: Reads

  // The board's agents now, each with the chat it is in; the chat on screen, on a board with
  // several, and how another is chosen.
  joined: Joined
  lane: string | null
  lane_set: (name: string) => void
  composer: Composer
  composer_props: Parameters<typeof composer_ready>[1]
  onOpenCanvas: () => void

  // Stops a request not yet answered.
  stop: (id: string) => void

  // Starts, ends and answers the board's agents. Without it the chat offers none of that.
  actions?: AgentActions
}

const time_format = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const day_format = new Intl.DateTimeFormat('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
})
const time_of = (ms: number) => time_format.format(ms)
const day_of = (ms: number) => day_format.format(ms)

export function ChatPane(props: ChatProps) {
  const { chat, composer, lane } = props
  const items = chat.items ?? []
  const { messages, asked } = chat
  const all = thread_entries(items, composer.locals, props.read_seq, messages, props.joined, asked)
  const rooms = chat_rooms(all, props.joined, props.reads)
  const named = chat_named(props.joined, rooms)
  const room = room_open(rooms, lane)
  const shown = lane_entries(all, lane, props.reads)
  const { entries, tray } = work_split(shown, named, props.stop, time_of)
  // An answer being written grows in place: the newest words are kept in sight too.
  const last = entries.at(-1)
  const writing = last?.type === 'answer' && last.writing ? last : null
  const growth = writing === null ? 0 : writing.text.length + (writing.status?.length ?? 0)
  const follow = use_follow(entries.length * 100_000 + growth, lane, last?.type === 'answer')
  const root = use_keyboard_inset()
  use_tray_handoff(root, shown.filter(work_docked).map((entry) => entry.key))
  const turned = use_turn(lane)
  const view = { ...props, rooms, room, named }
  const carry = carry_here(props, room)

  return (
    <div className="chat" ref={root}>
      <ChatHead {...view} />
      <div className="chat__scroll scroll-ends" ref={follow.scroller}>
        {startable_here(props) && entries.length === 0 && (
          <AgentsStart
            startable={chat.startable}
            starting={chat.starting}
            actions={props.actions!}
          />
        )}
        {chat.items !== null && entries.length === 0 && !startable_here(props) && (
          <ChatEmpty role={props.role} />
        )}
        <div className="chat__lane" ref={turned}>
          <ol className="chat__log" role="log" aria-label="Messages">
            {entries.map((entry, index) => (
              <ChatEntry key={entry.key} entry={entry} before={entries[index - 1]} {...view} />
            ))}
          </ol>
        </div>
      </div>
      {follow.away && <Newest fresh={follow.fresh} press={follow.newest} />}
      <Grow className="grow--from-foot">{tray}</Grow>
      {carry !== null ? (
        <AgentsStart
          key={carry.chat}
          startable={chat.startable}
          starting={chat.starting}
          actions={props.actions!}
          carry={carry}
        />
      ) : (
        <ChatComposer {...props} />
      )}
    </div>
  )
}

// Turned to another chat, what it holds comes in from a little below rather than at once.
function use_turn(lane: string | null) {
  const shown = useRef<HTMLDivElement>(null)
  const was = useRef(lane)
  useLayoutEffect(() => {
    const turned = was.current !== lane
    was.current = lane

    if (turned && shown.current !== null) rise_in(shown.current)
  }, [lane])
  return shown
}

// The chat as it is read: its chats, the one open, and the names its agents are drawn by.
type ViewProps = ChatProps & { rooms: readonly Room[]; room: Room | null; named: readonly string[] }

// An earlier chat, whose agents have all left, is carried on where its field would be, when an
// agent set up on the Mac can be added to it. Elsewhere the field stays.
function carry_here(props: ChatProps, room: Room | null): { chat: string; left: string } | null {
  const { actions, chat, online } = props

  if (room === null || room.here !== null || actions === undefined || !online) return null

  if (chat.denied || (chat.startable.length === 0 && chat.starting === null)) return null

  assert(room.lane.length > 0, 'a chat is named')
  return { chat: room.lane, left: room_name(room) }
}

// Who is here, and the say over them, in one line: the open chat in a pill that opens the list
// of chats, and the plus that starts an agent in a new one. What stands in the way of chatting
// is said there instead.
function ChatHead(props: ViewProps) {
  const { chat, rooms, room, named, present } = props
  const standing = standing_text(props)
  const at_work = new Set(
    (chat.items ?? []).filter((item) => item.state === 'working').map((item) => item.claim?.label),
  )
  const connected = (one: Room): boolean | null =>
    one.here === null
      ? false
      : present === null
        ? null
        : present && chat.listening.includes(one.here)
  const working = (one: Room) => one.here !== null && at_work.has(one.here)
  const choose = (one: Room, close: () => void) => {
    props.lane_set(one.lane)
    close()
  }
  const now_ms = Date.now()
  const who = (end: ((name: string) => void) | undefined, chats: ChatsToggle) =>
    standing !== null || room === null ? (
      standing && <StandingLine standing={standing} />
    ) : (
      <ChatSwitch
        room={room}
        rooms={rooms}
        named={named}
        connected={connected(room)}
        working={working}
        open={chats.open}
        toggle={chats.toggle}
        end={end}
      />
    )
  const sheet = (close: () => void) =>
    room !== null && (
      <ChatsSheet
        rooms={rooms}
        open={room}
        named={named}
        connected={connected}
        working={working}
        choose={(one) => choose(one, close)}
        close={close}
        when={(ms) => room_when(ms, now_ms)}
      />
    )
  const headed = chat.crew.length > 0 || rooms.length > 0 || chat.starting !== null

  return (
    <header className="chat__head">
      <h2 className="visually-hidden">Chat for {props.title}</h2>
      {headed ? (
        <AgentsCrew
          agents={named}
          startable={props.actions && props.online ? chat.startable : []}
          starting={chat.starting}
          actions={props.actions}
          chats={sheet}
        >
          {who}
        </AgentsCrew>
      ) : (
        standing && <StandingLine standing={standing} />
      )}
    </header>
  )
}

// What stands in the way of chatting, in words.
function StandingLine({ standing }: { standing: Standing }) {
  return (
    <p className="chat__standing" role="status" data-present={standing.present}>
      {standing.text}
    </p>
  )
}

// A chat with nothing in it yet says so, and what a first message can carry from this screen.
function ChatEmpty({ role }: { role: Role }) {
  return (
    <div className="chat__empty">
      <p className="chat__empty-title">Nothing said yet.</p>
      <p>
        {role === 'draw'
          ? 'Draw something, then ask about it. Pictures and voice go along with the words.'
          : 'Ask about what is on the board. A picture goes along with the words.'}
      </p>
    </div>
  )
}

// Keeps the newest message in sight as messages arrive, unless the reader has scrolled back.
// Then it says the reader is away from the newest, whether an answer has come in below since,
// and how to go back there. It marks which ends of the thread hold more, for their fade.
function use_follow(count: number, lane: string | null, answered: boolean) {
  const scroller = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  const [away, set_away] = useState(false)
  const [fresh, set_fresh] = useState(false)

  // Another conversation is read from its newest words, wherever the last one was left.
  useLayoutEffect(() => {
    following.current = true
    set_away(false)
    set_fresh(false)
  }, [lane])
  useEffect(() => {
    const element = scroller.current

    if (element === null) return

    // Only the reader's own move up the thread stops the following. Words that grow under
    // the last line are followed: an answer set in its type after it arrives, a picture loaded.
    let top = element.scrollTop
    const ends = () => ends_marked(element)
    const scrolled = () => {
      const gap = element.scrollHeight - element.scrollTop - element.clientHeight
      ends()

      if (gap < 48) following.current = true
      else if (element.scrollTop < top - 1) following.current = false

      top = element.scrollTop
      set_away(gap >= 48 && !following.current)

      if (following.current) set_fresh(false)
    }
    const grown = new ResizeObserver(() => {
      if (following.current) element.scrollTop = element.scrollHeight

      ends()
    })
    const sized = new ResizeObserver(ends)
    const lane = element.querySelector('.chat__lane')
    assert(lane !== null, 'a thread holds its lane')
    grown.observe(lane)
    sized.observe(element)
    element.addEventListener('scroll', scrolled, { passive: true })
    return () => {
      grown.disconnect()
      sized.disconnect()
      element.removeEventListener('scroll', scrolled)
    }
  }, [])
  useLayoutEffect(() => {
    const element = scroller.current

    if (element === null) return

    if (following.current) element.scrollTop = element.scrollHeight
    else if (answered) set_fresh(true)
  }, [count, lane])
  const newest = () => {
    const element = scroller.current
    assert(element !== null, 'the way back to the newest is pressed in a chat on screen')
    assert(element.scrollHeight >= element.clientHeight, 'a thread holds at least what it shows')
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    element.scrollTo({ top: element.scrollHeight, behavior: still ? 'auto' : 'smooth' })
  }

  return { scroller, away, fresh, newest }
}

// Marks which ends of a thread hold more than it shows, for .scroll-ends to fade.
function ends_marked(thread: HTMLElement) {
  const gap = thread.scrollHeight - thread.scrollTop - thread.clientHeight
  thread.dataset.before = String(thread.scrollTop > 1)
  thread.dataset.after = String(gap > 1)
}

// The way back to the newest message, above the field while the reader is scrolled away from
// it. It says so when an answer has come in below.
function Newest(props: { fresh: boolean; press: () => void }) {
  assert(typeof props.fresh === 'boolean', 'whether an answer waits below is known')
  assert(typeof props.press === 'function', 'the way back can be pressed')
  return (
    <div className="chat__newest-slot">
      <button
        type="button"
        className="chat__newest"
        data-fresh={props.fresh}
        aria-label={props.fresh ? 'New answer, go to newest message' : 'Go to newest message'}
        onClick={props.press}
      >
        {props.fresh && <span>New answer</span>}
        {icon_newest}
      </button>
    </div>
  )
}

// Under this much height left in sight, a chat beside the canvas is too short to read and
// write in: the chat takes the whole width until the keyboard goes.
export const chat_split_height_min_px = 400

// Whether the chat should take the whole width for a keyboard that leaves `visible_px` in sight.
export function chat_cramped(visible_px: number): boolean {
  assert(Number.isFinite(visible_px), 'a visible height is a number')
  return visible_px < chat_split_height_min_px
}

// The part of the screen a keyboard leaves in sight, told to the chat as the inset under it,
// so the composer stays above the keyboard. The page's own size, and every view, stay as
// they were. When too little is left, the chat is marked cramped, and lies over the canvas
// from edge to edge; the canvas keeps its size and camera underneath.
function use_keyboard_inset() {
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const viewport = window.visualViewport
    const element = root.current

    if (!viewport || !element) return

    const update = () => {
      const hidden_px = Math.max(0, window.innerHeight - viewport.offsetTop - viewport.height)
      element.style.setProperty('--keyboard-inset', `${Math.round(hidden_px)}px`)
      const cramped = hidden_px > 0 && chat_cramped(viewport.height)
      element.dataset.cramped = String(cramped)
    }
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
    }
  }, [])
  return root
}

// The line at the head of the chat: what stands in the way of chatting, or else whether an agent
// is connected to hear it, which `present` marks. Where several agents have chips, the chips say
// which are connected, and the line speaks only when none is.
type Standing = { text: string; present?: boolean }

// Where no agent is and one set up on the Mac can be started, the chat offers to start it.
function startable_here({ actions, chat, online }: ChatProps): boolean {
  const none = chat.denied || (chat.items !== null && chat.crew.length === 0)
  const offered = chat.startable.length > 0 || chat.starting !== null
  return actions !== undefined && online && none && offered
}

function standing_text(props: ViewProps): Standing | null {
  const { online, chat, present } = props

  if (!online) return { text: props.role === 'draw' ? 'Lost the Mac' : 'The board has stopped' }

  if (startable_here(props)) return null

  if (!props.linked || chat.denied) {
    return { text: 'No agent linked. Link one on the Mac to chat here.' }
  }

  // Where there is a chat, its pill says whether its agent is connected.
  if (present === false && props.rooms.length === 0) return { text: 'No agent connected', present }

  return null
}

type EntryProps = ViewProps & { entry: Entry; before: Entry | undefined }

function ChatEntry({ entry, before, ...props }: EntryProps) {
  const day = day_of(entry.at_ms)
  const new_day = before === undefined || day_of(before.at_ms) !== day
  return (
    <>
      {new_day && (
        <li className="chat__day">
          <span>{day}</span>
        </li>
      )}
      {entry.type === 'mine' ? (
        <MineMessage mine={entry} {...props} />
      ) : entry.type === 'asked' ? (
        <AskedLine asked={entry} agents={props.named} time_of={time_of} />
      ) : (
        <AnswerMessage
          answer={entry}
          agents={props.named}
          onOpenCanvas={props.onOpenCanvas}
          stop={props.stop}
          {...(props.actions && { actions: props.actions })}
        />
      )}
    </>
  )
}

// The pictures that went with a message: small copies where this device sent them and still
// has them, and the word anywhere else. The board keeps no picture once its request ends.
function PicturesSent({ mine, thumbs }: { mine: Mine; thumbs: Thumbs }) {
  const count = mine.pictures_count ?? 1
  const kept = mine.request_id === null ? undefined : thumbs[mine.request_id]
  const words = count > 1 ? `${count} pictures` : 'Picture'

  if (kept?.length !== count) return <span className="chat__sketch">{words}</span>

  return (
    <span className="chat__sketch chat__thumbs" role="group" aria-label={words}>
      {kept.map((url, index) => (
        <img key={index} src={url} alt={count > 1 ? `Picture ${index + 1}` : 'Picture'} />
      ))}
    </span>
  )
}

// The video that went with a message, which is not played here: a frame of it where this
// device sent it and still has the frame, a plain tile anywhere else, and its length.
function VideoSent({ mine, thumbs }: { mine: Mine; thumbs: Thumbs }) {
  const frame = mine.request_id === null ? undefined : thumbs[film_key(mine.request_id)]?.[0]
  const seconds = mine.filmed_seconds
  const length = seconds === undefined ? null : film_length(seconds)
  const label = length === null ? 'Video' : `Video · ${length}`
  return (
    <span className="chat__sketch chat__filmed" role="img" aria-label={label}>
      <span className="chat__film">
        {frame && <img src={frame} alt="" />}
        <span className="chat__film-mark">{icon_film}</span>
      </span>
      {length !== null && <span className="chat__length">{length}</span>}
    </span>
  )
}

type MineProps = ViewProps & { mine: Mine }

function MineMessage({ mine, composer, composer_props, named, room, lane }: MineProps) {
  // In a lane the agent's name is not repeated before every message sent to it.
  const in_lane = lane === null || room === null ? [] : room.names
  const words = mine.text === null ? null : lane_words(mine.text, named, in_lane)
  const retry_possible =
    mine.state === 'unconfirmed' && !composer.busy && composer_props.online && composer_props.linked
  return (
    <li className="chat__mine" data-state={mine.state} data-local={mine.local}>
      <div className="chat__slip">
        {mine.cropped && <PicturesSent mine={mine} thumbs={composer.thumbs} />}
        {mine.filmed && <VideoSent mine={mine} thumbs={composer.thumbs} />}
        {mine.voiced !== undefined && (
          <span className="chat__sketch chat__said">
            {mine.voiced_peaks && <Wave peaks={mine.voiced_peaks} />}
            <span className={mine.voiced_peaks ? 'visually-hidden' : 'chat__length'}>Voice</span>
          </span>
        )}
        {(mine.heard !== undefined || mine.hearing) && (
          <p className="chat__heard" data-hearing={mine.hearing === true} aria-busy={mine.hearing}>
            {mine.heard ?? <span className="visually-hidden">Listening to the recording</span>}
          </p>
        )}
        {(mine.include_sketch || mine.selected_count !== undefined) && <SketchSent mine={mine} />}
        {words !== null && words !== '' && <SlipText text={words} />}
      </div>
      <div className="chat__receipt" data-trouble={receipt_trouble(mine.state)}>
        <span className="chat__mark" data-ended={receipt_ended(mine.state)} aria-hidden="true" />
        <span>{receipt_words(mine)}</span>
        {mine.state === 'unconfirmed' && (
          <button
            type="button"
            className="chat__again"
            disabled={!retry_possible}
            onClick={composer.retry}
          >
            {icon_retry}
            Send again
          </button>
        )}
      </div>
      {mine.detail !== null && <p className="chat__detail">{mine.detail}</p>}
    </li>
  )
}

// A request in an agent's hands says so in the place of its answer, under it: its receipt is
// then only the time. Before that, and when something is wrong, the receipt says where it is.
function receipt_words(mine: Mine): string {
  const time = time_of(mine.at_ms)
  const held = mine.state === 'received' || mine.state === 'working' || mine.state === 'updated'
  assert(time !== '', 'a receipt has its time')
  return held ? time : `${receipt_label(mine.state)} · ${time}`
}

function SketchSent({ mine }: { mine: Mine }) {
  const shapes = mine.selected_count ?? mine.shapes_count
  const count = shapes === null ? '' : ` · ${shapes} ${shapes === 1 ? 'shape' : 'shapes'}`
  const name = mine.selected_count ? 'Selection' : 'Sketch'
  const label = `${name}${count}`
  const snapshot = mine.sketch_hash ? ` · ${mine.sketch_hash}` : ''

  return (
    <span className="chat__sketch" role="img" aria-label={label} title={label + snapshot}>
      {icon_boards} {mine.selected_count ? label : name}
    </span>
  )
}

const no_steps: readonly never[] = []

type AnswerProps = {
  answer: Answer
  agents: readonly string[]
  onOpenCanvas: () => void
  stop: (id: string) => void
  actions?: AgentActions
}

function AnswerMessage({ answer, agents, onOpenCanvas, stop, actions }: AnswerProps) {
  const request = answer.request
  const question = answer.question
  const open_key = (event: KeyboardEvent<HTMLButtonElement>) => event.stopPropagation()
  // While it waits on what it asked, the line says so, over its last step.
  const waiting = question !== undefined && question.chosen === undefined
  const status = waiting ? 'Waiting for you' : answer.status

  return (
    <li
      className="chat__answer"
      data-key={answer.key}
      data-failed={answer.failed}
      data-unread={answer.unread}
      data-writing={answer.writing === true}
      data-work={answer.writing ? (answer.at_work ? 'working' : 'taken') : 'ended'}
      aria-busy={answer.writing === true}
      style={agent_tint(answer.author, agents)}
    >
      {!answer.writing && (
        <WorkDone steps={answer.steps ?? no_steps} ended_ms={answer.at_ms} time_of={time_of} />
      )}
      <p className="chat__from">
        <span className="chat__who">
          <AgentDisc name={answer.author} agents={agents} />
          {answer.author ?? 'Agent'}
        </span>
        {!answer.writing && <span className="chat__when">{time_of(answer.at_ms)}</span>}
        {answer.unread && <span className="chat__new">New</span>}
      </p>
      {work_docked(answer) ? null : answer.text === '' ? (
        <WorkLine
          steps={answer.steps ?? no_steps}
          time_of={time_of}
          who={
            <>
              <AgentDisc name={answer.author} agents={agents} />
              {answer.author ?? 'Agent'}
            </>
          }
          {...(request !== undefined && { stop: () => stop(request) })}
        >
          <p className="chat__status" role="status" aria-label={status ?? 'Thinking'}>
            <Typed text={status ?? ''} />
          </p>
        </WorkLine>
      ) : (
        <AnswerText text={answer.text} />
      )}
      {question && request !== undefined && actions && (
        <QuestionCard
          question={question}
          author={answer.author ?? 'Agent'}
          agents={agents}
          choose={(choice) => actions.choose(request, question.key, choice)}
        />
      )}
      {answer.canvas_revision !== null && (
        <div className="chat__canvas">
          <span className="chat__canvas-text">Revision {answer.canvas_revision}</span>
          <button type="button" className="chat__open" onClick={onOpenCanvas} onKeyDown={open_key}>
            Show on canvas
          </button>
        </div>
      )}
    </li>
  )
}
