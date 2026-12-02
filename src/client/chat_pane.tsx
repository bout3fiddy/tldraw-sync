// The board's chat: a column of the person's messages and the agent's answers on the vellum,
// at a reading measure, with the composer at its foot. Each message keeps a receipt of what
// became of it, and an answer that drew on the Agent canvas offers a way there. Words go
// alone unless the person has explicitly attached shapes to the message.

import { Wave } from './chat_voice'
import { voice_length } from '../shared/chat_voice'
import { agent_tint } from './agent_color'
import { status_focus } from '../shared/agent_marks'
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react'
import { assert } from '../shared/assert'
import type { Role } from '../shared/constants'
import type { Chat } from './chat_state'
import { composer_ready, type Composer } from './chat_state'
import {
  receipt_ended,
  receipt_label,
  receipt_trouble,
  thread_entries,
  thread_working,
  type Answer,
  type Entry,
  type Mine,
} from './chat_thread'
import { ChatComposer } from './chat_composer'
import { AnswerText, SlipText } from './chat_message'
import { icon_boards, icon_retry } from './icons'

export type ChatProps = {
  role: Role
  title: string
  linked: boolean
  online: boolean
  chat: Chat
  read_seq: number | null
  composer: Composer
  composer_props: Parameters<typeof composer_ready>[1]
  onOpenCanvas: () => void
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
  const { chat, composer } = props
  const entries = thread_entries(chat.items ?? [], composer.locals, props.read_seq, chat.messages)
  const working = chat.items === null ? null : thread_working(chat.items)

  // The shapes a status names are marked on the canvas. Here it is read as its words.
  const status = working?.status ? status_focus(working.status).text : ''
  // An answer being written grows in place: the newest words are kept in sight too.
  const last = entries.at(-1)
  const growth = last?.type === 'answer' && last.writing ? last.text.length : 0
  const log = use_follow(entries.length * 100_000 + growth)
  const root = use_keyboard_inset()
  const standing = standing_text(props)

  return (
    <div className="chat" ref={root}>
      <header className="chat__head">
        <h2 className="visually-hidden">Chat for {props.title}</h2>
        {standing && (
          <p className="chat__standing" role="status">
            {standing}
          </p>
        )}
      </header>
      <div className="chat__scroll" ref={log}>
        <div className="chat__lane">
          <ol className="chat__log" role="log" aria-label="Messages">
            {entries.map((entry, index) => (
              <ChatEntry key={entry.key} entry={entry} before={entries[index - 1]} {...props} />
            ))}
          </ol>
          {working !== null && (
            <p className="chat__working" role="status">
              <span className="chat__mark" aria-hidden="true" />
              {receipt_label(working.state)}
              {status !== '' && <span className="chat__status">{status}</span>}
            </p>
          )}
        </div>
      </div>
      <ChatComposer {...props} />
    </div>
  )
}

// Keeps the newest message in sight as messages arrive, unless the reader has scrolled back.
function use_follow(count: number) {
  const scroller = useRef<HTMLDivElement>(null)
  const following = useRef(true)
  useEffect(() => {
    const element = scroller.current

    if (element === null) return

    const scrolled = () => {
      const gap = element.scrollHeight - element.scrollTop - element.clientHeight
      following.current = gap < 48
    }
    element.addEventListener('scroll', scrolled, { passive: true })
    return () => element.removeEventListener('scroll', scrolled)
  }, [])
  useLayoutEffect(() => {
    const element = scroller.current

    if (element !== null && following.current) element.scrollTop = element.scrollHeight
  }, [count])
  return scroller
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

function standing_text({ linked, online, chat, role }: ChatProps): string | null {
  if (!online) return role === 'draw' ? 'Lost the Mac' : 'The board has stopped'

  if (!linked || chat.denied) return 'No agent linked. Link one on the Mac to chat here.'

  return null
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
      ) : (
        <AnswerMessage
          answer={entry}
          agents={props.chat.agents}
          onOpenCanvas={props.onOpenCanvas}
        />
      )}
    </>
  )
}

function MineMessage({ mine, composer, composer_props }: ChatProps & { mine: Mine }) {
  const retry_possible =
    mine.state === 'unconfirmed' && !composer.busy && composer_props.online && composer_props.linked
  return (
    <li className="chat__mine" data-state={mine.state} data-local={mine.local}>
      <div className="chat__slip">
        {mine.cropped && <span className="chat__sketch">Picture</span>}
        {mine.voiced !== undefined && (
          <span className="chat__sketch chat__said">
            {mine.voiced_peaks && <Wave peaks={mine.voiced_peaks} />}
            Voice {voice_length(mine.voiced)}
          </span>
        )}
        {(mine.include_sketch || mine.selected_count !== undefined) && <SketchSent mine={mine} />}
        {mine.text !== null && <SlipText text={mine.text} />}
      </div>
      <div className="chat__receipt" data-trouble={receipt_trouble(mine.state)}>
        <span className="chat__mark" data-ended={receipt_ended(mine.state)} aria-hidden="true" />
        <span>
          {receipt_label(mine.state)} · {time_of(mine.at_ms)}
        </span>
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

type AnswerProps = { answer: Answer; agents: readonly string[]; onOpenCanvas: () => void }

function AnswerMessage({ answer, agents, onOpenCanvas }: AnswerProps) {
  const open_key = (event: KeyboardEvent<HTMLButtonElement>) => event.stopPropagation()
  return (
    <li
      className="chat__answer"
      data-failed={answer.failed}
      data-unread={answer.unread}
      data-writing={answer.writing === true}
      aria-busy={answer.writing === true}
      style={agent_tint(answer.author, agents)}
    >
      <p className="chat__from">
        <span className="chat__who">
          <span className="chat__agent-mark" aria-hidden="true" />
          {answer.author ?? 'Agent'}
        </span>
        {!answer.writing && <span className="chat__when">{time_of(answer.at_ms)}</span>}
        {answer.unread && <span className="chat__new">New</span>}
      </p>
      <AnswerText text={answer.text} />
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
