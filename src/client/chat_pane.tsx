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
import { lane_entries, lane_words, lanes_unread, type Reads } from './chat_lanes'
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
import { work_docked, work_split } from './chat_dock'
import { AgentsCrew, AgentsStart, QuestionCard, use_end_hold } from './chat_agents'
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

  // The conversation on screen, on a board with several agents, and how another is chosen.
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
  const { messages, agents, asked } = chat
  const all = thread_entries(items, composer.locals, props.read_seq, messages, agents, asked)
  const shown = lane_entries(all, lane, props.reads)
  const { entries, tray } = work_split(shown, agents, props.stop, time_of)
  // An answer being written grows in place: the newest words are kept in sight too.
  const last = entries.at(-1)
  const writing = last?.type === 'answer' && last.writing ? last : null
  const growth = writing === null ? 0 : writing.text.length + (writing.status?.length ?? 0)
  const follow = use_follow(entries.length * 100_000 + growth, lane, last?.type === 'answer')
  const root = use_keyboard_inset()

  return (
    <div className="chat" ref={root}>
      <ChatHead {...props} all={all} history={entries.length > 0} />
      <div className="chat__scroll" ref={follow.scroller}>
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
        <div className="chat__lane">
          <ol className="chat__log" role="log" aria-label="Messages">
            {entries.map((entry, index) => (
              <ChatEntry key={entry.key} entry={entry} before={entries[index - 1]} {...props} />
            ))}
          </ol>
        </div>
      </div>
      {follow.away && <Newest fresh={follow.fresh} press={follow.newest} />}
      {tray}
      <ChatComposer {...props} />
    </div>
  )
}

type HeadProps = ChatProps & { all: readonly Entry[]; history: boolean }

// Who is here, and the say over them: the crew's buttons beside the agents, and where none is,
// a start. On an empty chat the start stands in its middle instead.
function ChatHead({ all, history, ...props }: HeadProps) {
  const { chat, lane } = props
  const standing = standing_text(props)
  const unread = lanes_unread(all, props.reads)
  // With no chips, one agent is held by the line that names it.
  const alone = lane === null && chat.crew.length === 1 ? chat.crew[0]! : null
  const who = (end?: (name: string) => void) => (
    <>
      {lane !== null && <Lanes {...props} lane={lane} unread={unread} end={end} />}
      {standing && <StandingLine standing={standing} agent={alone} end={end} />}
    </>
  )

  return (
    <header className="chat__head">
      <h2 className="visually-hidden">Chat for {props.title}</h2>
      {props.actions && chat.crew.length > 0 ? (
        <AgentsCrew
          agents={chat.crew}
          startable={chat.startable}
          starting={chat.starting}
          actions={props.actions}
        >
          {who}
        </AgentsCrew>
      ) : (
        who()
      )}
      {startable_here(props) && history && (
        <AgentsStart
          startable={chat.startable}
          starting={chat.starting}
          actions={props.actions!}
          compact
        />
      )}
    </header>
  )
}

// The board's agents at the head of the chat, when there is more than one, each in its
// colour. The filled one is the conversation on screen and the agent the field writes to;
// another shows how many of its answers wait unseen, and turns its ring while it works. One
// that is not connected is faded, with an empty ring by its creature.
type StandingProps = {
  standing: Standing
  agent: string | null
  end: ((name: string) => void) | undefined
}

// Whether an agent is here, in words. When it names the board's one agent, holding it brings
// up End, as holding a chip does; pressed from the keyboard, it brings it up at once.
function StandingLine({ standing, agent, end }: StandingProps) {
  const hold = use_end_hold(agent ?? '', agent === null ? undefined : end)
  const holdable = agent !== null && end !== undefined
  return (
    <p className="chat__standing" role="status" data-present={standing.present}>
      {holdable ? (
        <button
          type="button"
          className="chat__standing-agent"
          {...hold.props}
          onClick={(event) => event.detail === 0 && end(agent)}
        >
          {standing.text}
        </button>
      ) : (
        standing.text
      )}
    </p>
  )
}

type LanesProps = ChatProps & {
  lane: string
  unread: ReadonlyMap<string, number>
  end: ((name: string) => void) | undefined
}

function Lanes({ chat, present, lane, lane_set, unread, end }: LanesProps) {
  const at_work = new Set(
    (chat.items ?? []).filter((item) => item.state === 'working').map((item) => item.claim?.label),
  )
  const more = use_more_aside(lane)
  return (
    <div className="chat__lanes" role="group" aria-label="Conversation with" {...more}>
      {chat.agents.map((name) => {
        const count = name === lane ? 0 : (unread.get(name) ?? 0)
        const here = present === null ? null : present && chat.listening.includes(name)
        const working = at_work.has(name) ? ', working' : ''
        const away = here === false ? ', not connected' : ''
        const news = count > 0 ? `, ${count} new ${count === 1 ? 'answer' : 'answers'}` : ''
        return (
          <LaneChip
            key={name}
            name={name}
            agents={chat.agents}
            label={name + working + away + news}
            chosen={name === lane}
            working={at_work.has(name)}
            here={here}
            count={count}
            choose={() => lane_set(name)}
            end={end}
          />
        )
      })}
    </div>
  )
}

type ChipProps = {
  name: string
  agents: readonly string[]
  label: string
  chosen: boolean
  working: boolean
  here: boolean | null
  count: number
  choose: () => void
  end: ((name: string) => void) | undefined
}

// One agent's chip: a tap turns to its conversation, and a hold brings up End for it.
function LaneChip({ name, agents, label, chosen, working, here, count, ...rest }: ChipProps) {
  const hold = use_end_hold(name, rest.end)
  return (
    <button
      type="button"
      className="chat__agent"
      aria-label={label}
      aria-pressed={chosen}
      data-working={working}
      data-present={here ?? undefined}
      style={agent_tint(name, agents)}
      {...hold.props}
      onClick={(event) => hold.tapped(event) && rest.choose()}
    >
      <AgentDisc name={name} agents={agents} />
      {name}
      {count > 0 && <span className="chat__agent-unread">{count > 9 ? '9+' : count}</span>}
    </button>
  )
}

// More chips than fit are scrolled sideways, and the row fades at whichever side holds more,
// so the ones out of sight are known to be there. The chosen chip is kept in sight.
function use_more_aside(lane: string) {
  const ref = useRef<HTMLDivElement>(null)
  const [more, more_set] = useState({ before: false, after: false })
  assert(lane !== '', 'a row of lanes has one chosen')
  const measure = () => {
    const row = ref.current

    if (row === null) return

    assert(row.scrollWidth >= row.clientWidth, 'a row holds at least what it shows')
    const before = row.scrollLeft > 1
    const after = row.scrollLeft + row.clientWidth < row.scrollWidth - 1
    more_set((was) => (was.before === before && was.after === after ? was : { before, after }))
  }
  useEffect(() => {
    const row = ref.current

    if (row === null) return

    const chosen = row.querySelector('[aria-pressed="true"]')
    chosen?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    measure()
    const watch = new ResizeObserver(measure)
    watch.observe(row)
    return () => watch.disconnect()
  }, [lane])
  return { ref, onScroll: measure, 'data-before': more.before, 'data-after': more.after }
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
// and how to go back there.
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
    const scrolled = () => {
      const gap = element.scrollHeight - element.scrollTop - element.clientHeight

      if (gap < 48) following.current = true
      else if (element.scrollTop < top - 1) following.current = false

      top = element.scrollTop
      set_away(gap >= 48 && !following.current)

      if (following.current) set_fresh(false)
    }
    const grown = new ResizeObserver(() => {
      if (following.current) element.scrollTop = element.scrollHeight
    })
    const lane = element.querySelector('.chat__lane')
    assert(lane !== null, 'a thread holds its lane')
    grown.observe(lane)
    element.addEventListener('scroll', scrolled, { passive: true })
    return () => {
      grown.disconnect()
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

function standing_text(props: ChatProps): Standing | null {
  const { online, chat, present } = props

  if (!online) return { text: props.role === 'draw' ? 'Lost the Mac' : 'The board has stopped' }

  if (startable_here(props)) return null

  if (!props.linked || chat.denied) {
    return { text: 'No agent linked. Link one on the Mac to chat here.' }
  }

  if (present === null) return null

  if (!present) return { text: 'No agent connected', present }

  if (chat.agents.length > 1) return null

  assert(chat.listening.length > 0, 'a connected agent has a name')
  return { text: `${chat.listening[0]} connected`, present }
}

type EntryProps = ChatProps & { entry: Entry; before: Entry | undefined }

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
        <AskedLine asked={entry} agents={props.chat.agents} time_of={time_of} />
      ) : (
        <AnswerMessage
          answer={entry}
          agents={props.chat.agents}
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

function MineMessage({ mine, composer, composer_props, chat, lane }: ChatProps & { mine: Mine }) {
  // In a lane the agent's name is not repeated before every message sent to it.
  const words = mine.text === null ? null : lane_words(mine.text, chat.agents, lane)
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
