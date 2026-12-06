// A take in the chat. While it is being recorded with the chat open, the chat writes along: a
// card above the field gains a row for each phrase as it is said, with the strokes drawn for
// it, or a voice where nothing was, and the phrase being said in green. Stopped, it waits there
// as a draft: each phrase beside a small picture of exactly the strokes drawn with it. A few
// takes wait there together, in the order they were made, each with a cross that throws that
// one away. One is open, the newest unless another is pressed, and the rest are a row each.
// Send takes them all with any line typed under them, as one message. Sent, they read the same
// in the thread, on every screen of the board: the message names its takes (`shared/take.ts`)
// and each card is read from the board.

import './talk.css'
import { useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useValue, type Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { board_query } from '../shared/board_session'
import {
  take_view_valid,
  take_words,
  takes_named,
  takes_text,
  type Phrase,
  type TakeView,
} from '../shared/take'
import { whiteboard_path } from '../shared/whiteboard'
import { lane_addressed } from './chat_lanes'
import type { ChatProps } from './chat_pane'
import { icon_close_small } from './icons'
import { signal_within } from './signal_within'
import { TalkBoard, VoiceBars } from './talk_board'
import { outline_path, outlines_box, outlines_of } from './talk_shapes'
import { take_view, talk_phrases, type TalkHeld, type TalkTake } from './talk_take'

const shown_first = 2
const thumb_px = 48
const thumb_pad_px = 8
const view_timeout_ms = 15_000
const view_tries_max = 40

// A phrase's strokes, fitted to a small tile. Where there are none to show, nothing having been
// drawn or the strokes being gone, the tile says that it was spoken.
function TalkThumb({ phrase, editor }: { phrase: Phrase; editor: Editor | null }) {
  const paths = useValue(
    'talk thumb',
    () => {
      const outlines = editor === null ? [] : outlines_of(editor, phrase.ids)
      const box = outlines_box(outlines)

      if (box === null) return null

      const room = thumb_px - 2 * thumb_pad_px
      const scale = Math.min(room / Math.max(box.w, 1), room / Math.max(box.h, 1))
      const left = (thumb_px - box.w * scale) / 2
      const top = (thumb_px - box.h * scale) / 2
      return outlines.map((outline) =>
        outline_path(outline, ({ x, y }) => ({
          x: left + (x - box.minX) * scale,
          y: top + (y - box.minY) * scale,
        })),
      )
    },
    [editor, phrase.ids.join(' ')],
  )
  return (
    <span className="talk-card__thumb" aria-hidden="true">
      {paths === null ? (
        <VoiceBars level={0.8} quiet={false} />
      ) : (
        <svg width={thumb_px} height={thumb_px} viewBox={`0 0 ${thumb_px} ${thumb_px}`}>
          {paths.map((d, index) => (
            <path key={index} d={d} />
          ))}
        </svg>
      )}
    </span>
  )
}

// What a phrase says in the card: its words, the listener's guess so far, or why it has none.
function phrase_said(phrase: Phrase): { words: string; quiet: boolean } {
  if (phrase.text !== undefined) return { words: phrase.text, quiet: false }

  if (phrase.interim !== undefined) return { words: phrase.interim, quiet: true }

  if (phrase.state === 'silent') return { words: 'Drawn without words', quiet: true }

  return { words: phrase.state === 'unheard' ? 'Not heard' : 'Listening', quiet: true }
}

// Which of the takes beside it a take is, where there are several.
type TakePlace = { readonly index: number; readonly count: number }

type CardProps = {
  phrases: readonly Phrase[]
  editor: Editor | null
  place: TakePlace
  onDiscard?: () => void
  note?: string

  // Given for the take being recorded: the number of the phrase being said.
  now?: number

  // Given for a folded take: opens it.
  unfold?: () => void
}

const place_words = ({ index, count }: TakePlace) =>
  count === 1 ? '' : ` ${index + 1} of ${count}`

// A take folded to a row: the first phrase that was drawn with, and the first that has words.
function TalkFold({ phrases, editor, name, unfold, place }: FoldProps) {
  const drawn = phrases.find((phrase) => phrase.ids.length > 0) ?? phrases[0]
  const said = phrases.find((phrase) => phrase.text !== undefined) ?? phrases[0]
  assert(drawn !== undefined && said !== undefined, 'a held take has a phrase')
  const { words, quiet } = phrase_said(said)
  return (
    <button
      type="button"
      className="talk-card__fold"
      aria-expanded={false}
      aria-label={`Show take${place_words(place)}`}
      onClick={unfold}
    >
      <TalkThumb phrase={drawn} editor={editor} />
      <span className="talk-card__brief">
        {name}
        <span className="talk-card__words" data-quiet={quiet}>
          {words}
        </span>
      </span>
    </button>
  )
}

type FoldProps = Pick<CardProps, 'phrases' | 'editor' | 'unfold' | 'place'> & { name: ReactNode }

function TalkPhrases({ phrases, editor, now }: Pick<CardProps, 'phrases' | 'editor' | 'now'>) {
  const [all, all_set] = useState(false)

  // The take being recorded shows every phrase: the draft scrolls to the newest.
  const shown = all || now !== undefined ? phrases : phrases.slice(0, shown_first)

  if (shown.length === 0) return null

  return (
    <>
      <ol className="talk-card__phrases">
        {shown.map((phrase) => {
          const said = phrase_said(phrase)
          return (
            <li key={phrase.n} data-now={phrase.n === now}>
              <TalkThumb phrase={phrase} editor={editor} />
              <span className="talk-card__words" data-quiet={said.quiet}>
                {said.words}
              </span>
            </li>
          )
        })}
      </ol>
      {shown.length < phrases.length && (
        <button type="button" className="talk-card__all" onClick={() => all_set(true)}>
          Show all {phrases.length}
        </button>
      )}
    </>
  )
}

function TalkCard(props: CardProps) {
  const { phrases, editor, onDiscard, note, place, unfold, now } = props
  const folded = unfold !== undefined
  const talked = now === undefined ? 'Talked while sketching' : 'Talking while sketching'
  const name = (
    <span className="talk-card__name">
      <b>{place.count === 1 ? talked : `Take ${place.index + 1}`}</b>
      {note}
    </span>
  )
  return (
    <div
      className="talk-card"
      role="group"
      aria-label={`${talked}${place_words(place)}`}
      data-folded={folded}
    >
      <div className={folded ? 'talk-card__row' : 'talk-card__head'}>
        {folded ? <TalkFold {...{ phrases, editor, name, unfold, place }} /> : name}
        {onDiscard && (
          <button
            type="button"
            className="talk-card__discard"
            aria-label={`Discard take${place_words(place)}`}
            onClick={onDiscard}
          >
            {icon_close_small}
          </button>
        )}
      </div>
      {!folded && <TalkPhrases phrases={phrases} editor={editor} now={now} />}
    </div>
  )
}

export type TalkDrafted = ReturnType<typeof use_talk_draft>

// Sending needs every held take still on the board: one it no longer keeps is named, never
// left out without a word.
async function takes_lost(session: string, held: readonly TalkHeld[]): Promise<number[]> {
  const views = await Promise.all(held.map(({ id }) => take_view(session, id, -1)))
  return views.flatMap((view, index) => (view === null ? [index + 1] : []))
}

// The takes held for this message, and sending them: a line for each, then any words typed,
// with all else the field holds, a recording and pictures among them, as one message. Sent,
// the field is cleared and the board keeps the takes; refused, all of it is still held.
export function use_talk_draft({ composer, composer_props, chat, lane }: ChatProps) {
  const take = useContext(TalkBoard)?.take ?? null
  const takes = useValue('talk held', () => take?.held.get() ?? [], [take])
  const live = useValue('talk live', () => (take?.phase.get() ?? 'idle') !== 'idle', [take])
  const [refusal, refusal_set] = useState('')
  const [sending, sending_set] = useState(false)
  const blocked =
    !composer_props.online ||
    !composer_props.linked ||
    composer.busy ||
    !!composer.pending ||
    sending
  // The take being recorded is ended by the same press, and goes with the rest: they are
  // read as they are sent.
  const send = async () => {
    if (take === null || blocked) return

    take.stop()
    const takes = take.held.get()

    if (takes.length === 0) return

    const ids = takes.map((held) => held.id)
    const text = lane_addressed(takes_text(ids, composer.text), chat.agents, lane)
    assert(takes_named(text).join() === ids.join(), 'the message names the takes it sends')
    refusal_set('')
    sending_set(true)
    const lost = await takes_lost(take.session, takes).finally(() => sending_set(false))

    if (lost.length > 0) {
      const which = takes.length === 1 ? 'This take' : `Take ${lost.join(' and ')}`
      return refusal_set(`Not sent: ${which} could not be read from the Mac. Discard it, or retry.`)
    }

    if (await composer.send_led(takes_text(ids))) take.sent(ids)
  }
  const held = takes.length === 0 ? null : takes
  const caption = held !== null || live ? refusal || null : null
  return { take, held, live, blocked, send: () => void send(), caption }
}

type HeldProps = { take: TalkTake; held: TalkHeld; place: TakePlace; unfold?: () => void }

function HeldCard({ take, held, place, unfold }: HeldProps) {
  const editor = useContext(TalkBoard)?.editor ?? null
  const phrases = useValue(
    'talk draft',
    () => talk_phrases(held.said, take.views.get()[held.id] ?? null),
    [take, held],
  )
  return (
    <TalkCard
      phrases={phrases}
      editor={editor}
      place={place}
      onDiscard={() => take.discard(held.id)}
      unfold={unfold}
    />
  )
}

// The take being recorded, as it is said: every phrase so far, the one being said with what is
// drawn for it now, even before it has words.
function live_phrases(take: TalkTake): Phrase[] {
  const said = take.said.get()
  const phrases = talk_phrases(said, take.view_now())
  const now = said.length + 1
  const pending = take.pending.get()
  const current = phrases[now - 1]

  if (current !== undefined) {
    const ids = pending.length > 0 ? pending : current.ids
    return [...phrases.slice(0, now - 1), { ...current, ids }]
  }

  if (pending.length === 0) return phrases

  return [...phrases, { n: now, start_ms: 0, end_ms: 0, ids: pending, state: 'open' }]
}

type LiveProps = { take: TalkTake; place: TakePlace; well: RefObject<HTMLDivElement | null> }

function LiveCard({ take, place, well }: LiveProps) {
  const editor = useContext(TalkBoard)?.editor ?? null
  const phrases = useValue('talk live phrases', () => live_phrases(take), [take])
  const now = useValue('talk now n', () => take.said.get().length + 1, [take])
  const count = phrases.length

  // The newest phrase is in sight as it is added.
  useEffect(() => {
    well.current?.scrollTo({ top: well.current.scrollHeight })
  }, [count, well])
  return <TalkCard phrases={phrases} editor={editor} place={place} now={now} />
}

export function TalkDraft({ talk }: { talk: TalkDrafted }) {
  const { take, held, live } = talk
  const well = useRef<HTMLDivElement>(null)
  const [pressed, pressed_set] = useState<string | null>(null)
  const newest = held?.at(-1)?.id ?? null

  // A take just stopped is the open one, and in sight.
  useEffect(() => {
    pressed_set(null)
    well.current?.scrollTo({ top: well.current.scrollHeight })
  }, [newest])

  if (take === null || (held === null && !live)) return null

  const waiting = held ?? []
  const count = waiting.length + (live ? 1 : 0)

  // While a take is being recorded it is the open one, unless a waiting one is pressed.
  const open = waiting.some((one) => one.id === pressed) ? pressed : live ? null : newest
  return (
    <div ref={well} className="talk-draft" onKeyDown={(event) => event.stopPropagation()}>
      {waiting.map((one, index) => (
        <HeldCard
          key={one.id}
          take={take}
          held={one}
          place={{ index, count }}
          unfold={one.id === open ? undefined : () => pressed_set(one.id)}
        />
      ))}
      {live && <LiveCard take={take} place={{ index: waiting.length, count }} well={well} />}
    </div>
  )
}

// The take a sent message names, read from the board: again while a phrase is still being
// heard, and no more once all are settled. Null until read; false when the board no longer
// keeps it.
function use_take_view(session: string | null, id: string): TakeView | false | null {
  const [view, view_set] = useState<TakeView | false | null>(null)
  useEffect(() => {
    if (session === null) return

    const stop = new AbortController()
    const read = async () => {
      let rev = -1

      for (let tries = 0; tries < view_tries_max && !stop.signal.aborted; tries += 1) {
        const query = `${board_query(session)}&take=${id}&rev=${rev}&wait=1`
        const signal = signal_within(view_timeout_ms, stop.signal)
        const response = await fetch(`${whiteboard_path}take/view?${query}`, { signal })
        const body: unknown = response.ok ? await response.json() : null

        if (!take_view_valid(body, session) || body.id !== id) return view_set(false)

        rev = body.rev
        view_set(body)

        if (body.phrases.every((p) => p.state !== 'open' && p.state !== 'closed')) return
      }
    }
    read().catch((error) => {
      if (!(error instanceof Error)) throw error
    })
    return () => stop.abort()
  }, [session, id])
  return view
}

function SlipCard({ id, place }: { id: string; place: TakePlace }) {
  const board = useContext(TalkBoard)
  const view = use_take_view(board?.session ?? null, id)
  const note = view === false ? 'No longer kept' : view === null ? '' : undefined
  return (
    <TalkCard
      phrases={view ? view.phrases : []}
      editor={board?.editor ?? null}
      note={note}
      place={place}
    />
  )
}

// Sent takes in the thread: a card for each, then the line typed under them.
export function TalkSlip({ text }: { text: string }) {
  const ids = takes_named(text)
  assert(ids.length > 0, 'only a message that names a take is shown as one')
  const words = take_words(text)
  return (
    <>
      {ids.map((id, index) => (
        <SlipCard key={id} id={id} place={{ index, count: ids.length }} />
      ))}
      {words !== '' && <p className="chat__words">{words}</p>}
    </>
  )
}
