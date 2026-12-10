// One ask, opened from Home or a project's page: who has it and where, what it is and where it
// stands, the person's own words, how it went step by step, the answer, and what they asked
// next there. It opens on the board, and an answer is ticked checked here. The request's words
// and steps are read from its board's chat, as the chat itself reads them.

import { useEffect, useRef, useState } from 'react'
import type { Ask } from '../shared/board_asks'
import type { ChatItem } from '../shared/board_chat'
import type { BoardSession } from '../shared/board_session'
import { BottomSheet } from './bottom_sheet'
import { chat_fetch } from './chat_delivery'
import { AnswerText, SlipText } from './chat_message'
import { time_of } from './chat_pane'
import { StepsList } from './chat_work'
import { ask_after, state_words, took_words } from './home_asks'
import { place_words } from './home_latest'
import { AskCard, Disc } from './home_work'
import { icon_close, icon_done, icon_microphone } from './icons'
import { use_media } from './use_media'

// From this width the sheet stands at the right, the whole height, and the page beside it makes
// room for it (home_work.css).
export const ask_side_query = '(min-width: 760px)'

type Props = {
  // The ask open, or null when none is.
  ask: Ask | null
  asks: readonly Ask[]
  list: readonly BoardSession[]
  untickable: (ask: Ask) => boolean
  onOpen: (ask: Ask | null) => void
  onTick: (ask: Ask, checked: boolean) => void
  onChoose: (id: string) => void
}

export function AskSheet(props: Props) {
  const { ask, asks, list, onOpen } = props

  // What was open stays on the sheet as it goes down.
  const kept = useRef<Ask | null>(ask)

  if (ask !== null) kept.current = ask

  const shown = ask === null ? null : (asks.find((one) => same(one, ask)) ?? ask)
  const item = use_item(shown)
  const side = use_media(ask_side_query)
  const one = shown ?? kept.current

  if (one === null) return null

  const board = list.find((each) => each.id === one.board)
  const next = ask_after(one, asks)
  return (
    <div className="ask-sheet">
      <BottomSheet
        open={ask !== null}
        title={one.title}
        lead={<By ask={one} board={board} onClose={() => onOpen(null)} />}
        line={<StateLine ask={one} />}
        close={() => onOpen(null)}
        foot={<Foot {...props} ask={one} />}
        pull={!side}
      >
        {item !== null && <Said item={item} />}
        {item?.question !== undefined && (
          <p className="ask-sheet__question">{item.question.text}</p>
        )}
        {item !== null && <Went ask={one} item={item} />}
        {item?.reply && (
          <div className="ask-sheet__answer">
            <AnswerText text={item.reply} />
          </div>
        )}
        {next !== null && (
          <>
            <h3 className="ask-sheet__head">Then you asked</h3>
            <ul className="work__cards" data-chips>
              <AskCard ask={next} board={null} onOpen={onOpen} onTick={null} />
            </ul>
          </>
        )}
      </BottomSheet>
    </div>
  )
}

const same = (a: Ask, b: Ask) => a.board === b.board && a.id === b.id

// The request as its board's chat has it, once read; null until then, or when the board has no
// agent to chat with now.
function use_item(ask: Ask | null): ChatItem | null {
  const [item, item_set] = useState<ChatItem | null>(null)
  const board = ask?.board ?? null
  const id = ask?.id ?? null
  const state = ask?.state ?? null
  useEffect(() => {
    if (board === null || id === null) return

    const gone = new AbortController()
    void chat_fetch(board, null, gone.signal)
      .then((chat) => {
        if (chat === null || 'denied' in chat || gone.signal.aborted) return

        item_set(chat.items?.find((one) => one.id === id) ?? null)
      })
      .catch(() => {})
    return () => {
      gone.abort()
      item_set(null)
    }
  }, [board, id, state])
  return item
}

// Whose it is and where: the agent's disc, "Fern in Board UX, Home Page", and the way out.
function By({ ask, board, onClose }: { ask: Ask; board?: BoardSession; onClose: () => void }) {
  const where = place_words(board, ask.page_name) || 'A board'
  return (
    <div className="ask-sheet__by">
      <Disc who={ask.who} />
      <span>{ask.who === null ? where : `${ask.who} in ${where}`}</span>
      <button type="button" className="ask-sheet__close" aria-label="Close" onClick={onClose}>
        {icon_close}
      </button>
    </div>
  )
}

// Where it stands, in its colour, and how long it took.
function StateLine({ ask }: { ask: Ask }) {
  const took = ask.ended_ms === null ? null : took_words(ask.at_ms, ask.ended_ms)
  return (
    <span className="ask-sheet__state" data-state={ask.state}>
      <b>
        {ask.state === 'working' ? <span className="work__dot" aria-hidden="true" /> : icon_done}
        {state_words[ask.state]}
      </b>
      {took !== null && <span>answered {took}</span>}
    </span>
  )
}

// What the person said, as their chat shows it: spoken, with the microphone beside it.
function Said({ item }: { item: ChatItem }) {
  if (item.heard === undefined && item.text === null) return null

  return (
    <div className="ask-sheet__said">
      {item.heard !== undefined && <span aria-label="Said">{icon_microphone}</span>}
      {item.heard !== undefined ? <p>{item.heard}</p> : <SlipText text={item.text!} />}
    </div>
  )
}

// How it went: each step the agent told of, with its time, then its end.
function Went({ ask, item }: { ask: Ask; item: ChatItem }) {
  const steps = item.steps ?? []
  const ended_ms = item.answered_at_ms ?? ask.ended_ms

  if (steps.length === 0 && ended_ms === null) return null

  return (
    <>
      <h3 className="ask-sheet__head">How it went</h3>
      <div className="ask-sheet__steps" data-ended={ended_ms !== null || undefined}>
        <StepsList
          steps={ended_ms === null ? steps : [...steps, { at_ms: ended_ms, text: 'Answered' }]}
          time_of={time_of}
        />
      </div>
    </>
  )
}

// Open on the board; and for an answer, ticked checked, or the tick taken back.
function Foot({ ask, untickable, onTick, onOpen, onChoose }: Props & { ask: Ask }) {
  const ticked = untickable(ask)
  return (
    <div className="rail__confirm-buttons">
      <button
        type="button"
        className="rail__new"
        onClick={() => {
          onOpen(null)
          onChoose(ask.board)
        }}
      >
        Open on the board
      </button>
      {(ask.state === 'check' || ticked) && (
        <button
          type="button"
          className="rail__new"
          aria-pressed={ticked}
          onClick={() => onTick(ask, !ticked)}
        >
          {icon_done}
          Checked
        </button>
      )}
    </div>
  )
}
