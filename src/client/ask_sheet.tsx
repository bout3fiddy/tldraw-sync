// One ask, opened from Home or a project's page: who has it and where, what it is and where it
// stands, the person's own words, then the work as the chat shows it: the agent's line while it
// works, which opens into its steps and can be stopped, and once answered the steps folded over
// the answer. It opens in its agent's chat on the board, and an answer is ticked checked here,
// which puts the sheet away. The request is read from its board's chat, as the chat reads it,
// and read again as it changes while it is open.

import { useEffect, useRef, useState, type MouseEvent } from 'react'
import type { Ask } from '../shared/board_asks'
import type { ChatItem } from '../shared/board_chat'
import type { BoardSession } from '../shared/board_session'
import { BottomSheet } from './bottom_sheet'
import { chat_fetch, event_stop } from './chat_delivery'
import { chat_open_keep } from './chat_drawer'
import { AnswerText, SlipText } from './chat_message'
import { chat_lane_keep } from './chat_state'
import { ask_item_read, state_words, took_words } from './home_asks'
import { place_words } from './home_latest'
import { Disc } from './home_work'
import { time_of } from './chat_pane'
import { WorkDone } from './chat_work'
import { work_split } from './chat_dock'
import { thread_entries } from './chat_thread'
import { open_into_view } from './motion'
import { icon_done, icon_microphone } from './icons'
import { use_media } from './use_media'
import { take_named, take_words } from '../shared/take'
import { Button } from './button'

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
  const at_work = item !== null && item.reply === null && one.state === 'working'
  return (
    <div className="ask-sheet">
      <BottomSheet
        open={ask !== null}
        title={one.title}
        lead={<By ask={one} board={board} onClose={() => onOpen(null)} />}
        line={at_work ? null : <StateLine ask={one} />}
        close={() => onOpen(null)}
        foot={<Foot {...props} ask={one} />}
        pull={!side}
      >
        {item !== null && <Said item={item} />}
        {item?.question !== undefined && (
          <p className="ask-sheet__question">{item.question.text}</p>
        )}
        {item !== null && at_work && <Work item={item} ask={one} />}
        {item !== null && at_work && item.draft && (
          <div className="ask-sheet__answer">
            <AnswerText text={item.draft} />
          </div>
        )}
        {item?.reply && (
          <div className="ask-sheet__answer">
            <WorkDone
              steps={item.steps ?? no_steps}
              ended_ms={item.answered_at_ms ?? one.ended_ms ?? one.at_ms}
              time_of={time_of}
            />
            <AnswerText text={item.reply} />
          </div>
        )}
      </BottomSheet>
    </div>
  )
}

const same = (a: Ask, b: Ask) => a.board === b.board && a.id === b.id

const no_steps: readonly never[] = []

// While the agent works: the chat's own tray, as the chat shows it above its composer, with
// this one request in it: what the agent is doing now, who and how many steps, the caret that
// opens its steps, and Stop. The same code the chat runs, from the request as the chat reads it.
function Work({ item, ask }: { item: ChatItem; ask: Ask }) {
  const entries = thread_entries([item], [], null)
  const agents = ask.who === null ? [] : [ask.who]
  const stop = (id: string) => void event_stop(ask.board, id).catch(() => false)
  return (
    <div className="ask-sheet__work" onClickCapture={follow_open}>
      {work_split(entries, agents, stop, time_of).tray}
    </div>
  )
}

// What the row opens stays in sight, as a project opened in the list of boards does: the steps
// opened under the panel's edge and the person scrolled for them. A press on a shut caret or
// count follows the row's foot into view while it grows.
function follow_open(event: MouseEvent<HTMLDivElement>) {
  const press = (event.target as Element).closest('[aria-expanded="false"]')
  const row = press?.closest<HTMLElement>('.chat__task')

  if (row) open_into_view(row)
}

// The request as its board's chat has it, once read; null until then, or when the board has no
// agent to chat with now. Until it is answered the board is asked to hold each question until
// the chat changes, so its steps arrive as the chat's do.
function use_item(ask: Ask | null): ChatItem | null {
  const [item, item_set] = useState<ChatItem | null>(null)
  const board = ask?.board ?? null
  const id = ask?.id ?? null
  const state = ask?.state ?? null
  useEffect(() => {
    if (board === null || id === null) return

    const gone = new AbortController()
    const read = async () => {
      let since: number | null = null
      for (let round = 0; round < item_rounds_max && !gone.signal.aborted; round++) {
        const chat: Awaited<ReturnType<typeof chat_fetch>> = await chat_fetch(
          board,
          since,
          gone.signal,
        ).catch(() => null)

        if (gone.signal.aborted) return

        if (chat === null || 'denied' in chat) {
          if (since === null) return

          await new Promise((done) => window.setTimeout(done, item_retry_ms))
          continue
        }

        const found = ask_item_read(chat, id)

        if (found === undefined) continue

        item_set(found)

        if (found === null || found.reply !== null) return

        since = chat.changes_count
      }
    }
    void read()
    return () => {
      gone.abort()
      item_set(null)
    }
  }, [board, id, state])
  return item
}

// A held question ends when the chat changes or its time runs out; this many are asked at most
// while one sheet stays open, and after a refusal the next waits a little.
const item_rounds_max = 10_000
const item_retry_ms = 3_000

// Whose it is and where: the agent's disc, "Fern in Board UX, Home Page", and the way out.
function By({ ask, board, onClose }: { ask: Ask; board?: BoardSession; onClose: () => void }) {
  const where = place_words(board, ask.page_name) || 'A board'
  return (
    <div className="ask-sheet__by">
      <Disc who={ask.who} />
      <span>{ask.who === null ? where : `${ask.who} in ${where}`}</span>
      <Button kind="close" className="ask-sheet__close" aria-label="Close" onClick={onClose} />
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
    <div className="ask-sheet__foot">
      <Button
        kind="pill-quiet"
        className="ask-sheet__pill"
        onClick={() => {
          onOpen(null)
          chat_open_keep('draw', true)

          if (ask.who !== null) chat_lane_keep(ask.board, ask.who)

          onChoose(ask.board)
        }}
      >
        Open in chat
      </Button>
      {(ask.state === 'check' || ticked) && (
        <Button
          kind="pill"
          className="ask-sheet__pill"
          aria-pressed={ticked}
          onClick={() => {
            onTick(ask, !ticked)

            if (!ticked) onOpen(null)
          }}
        >
          {icon_done}
          Checked
        </Button>
      )}
    </div>
  )
}
