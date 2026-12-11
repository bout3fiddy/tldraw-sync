// One ask, opened from Home or a project's page: who has it and where, what it is and where it
// stands, the person's own words, the answer, and what they asked next there. It opens in its
// agent's chat on the board, and an answer is ticked checked here, which puts the sheet away.
// The request's words are read from its board's chat, as the chat itself reads them.

import { useEffect, useRef, useState } from 'react'
import type { Ask } from '../shared/board_asks'
import type { ChatItem } from '../shared/board_chat'
import type { BoardSession } from '../shared/board_session'
import { BottomSheet } from './bottom_sheet'
import { chat_fetch } from './chat_delivery'
import { chat_open_keep } from './chat_drawer'
import { AnswerText, SlipText } from './chat_message'
import { chat_lane_keep } from './chat_state'
import { ask_after, state_words, took_words } from './home_asks'
import { place_words } from './home_latest'
import { AskCard, Disc } from './home_work'
import { icon_close, icon_done, icon_microphone } from './icons'
import { use_media } from './use_media'
import { take_named, take_words } from '../shared/take'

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

// What the person said, as their chat shows it: spoken, with the microphone beside it, and
// for takes the words typed under them.
function Said({ item }: { item: ChatItem }) {
  if (item.heard === undefined && item.text === null) return null

  const typed = item.text !== null && take_named(item.text) !== null ? take_words(item.text) : ''
  return (
    <div className="ask-sheet__said">
      {item.heard !== undefined && <span aria-label="Said">{icon_microphone}</span>}
      {item.heard !== undefined ? <p>{item.heard}</p> : <SlipText text={item.text!} />}
      {item.heard !== undefined && typed !== '' && <p>{typed}</p>}
    </div>
  )
}

// Open in its agent's chat, on the board; and for an answer, ticked checked, which puts the
// sheet away, or the tick taken back.
function Foot({ ask, untickable, onTick, onOpen, onChoose }: Props & { ask: Ask }) {
  const ticked = untickable(ask)
  return (
    <div className="rail__confirm-buttons">
      <button
        type="button"
        className="rail__new"
        onClick={() => {
          onOpen(null)
          chat_open_keep('draw', true)

          if (ask.who !== null) chat_lane_keep(ask.board, ask.who)

          onChoose(ask.board)
        }}
      >
        Open in chat
      </button>
      {(ask.state === 'check' || ticked) && (
        <button
          type="button"
          className="rail__new"
          aria-pressed={ticked}
          onClick={() => {
            onTick(ask, !ticked)

            if (!ticked) onOpen(null)
          }}
        >
          {icon_done}
          Checked
        </button>
      )}
    </div>
  )
}
