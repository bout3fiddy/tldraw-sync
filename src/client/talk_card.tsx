// A take in the chat. Stopped, it waits above the field as one draft: its length, how many
// phrases, and each phrase beside a small picture of exactly the strokes drawn with it. Send
// takes it with any line typed under it, as one message; the cross throws it away. Sent, it
// reads the same in the thread, on every screen of the board: the message names the take
// (`shared/take.ts`) and the card is read from the board.

import './talk.css'
import { useContext, useEffect, useState } from 'react'
import { useValue, type Editor } from 'tldraw'
import { assert } from '../shared/assert'
import { board_query } from '../shared/board_session'
import {
  take_named,
  take_summary,
  take_text,
  take_view_valid,
  take_words,
  type Phrase,
  type TakeView,
} from '../shared/take'
import { whiteboard_path } from '../shared/whiteboard'
import { lane_addressed } from './chat_lanes'
import type { ChatProps } from './chat_pane'
import { icon_close_small } from './icons'
import { TalkBoard } from './talk_board'
import { outline_path, outlines_box, outlines_of } from './talk_shapes'
import { talk_phrases } from './talk_take'

const shown_first = 2
const thumb_px = 44
const thumb_pad_px = 7
const view_timeout_ms = 15_000
const view_tries_max = 40

// A phrase's strokes, fitted to a small tile. Without a canvas, or once the strokes are
// gone, the tile holds the phrase's number.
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
        <span className="talk-n">{phrase.n}</span>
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

type CardProps = {
  phrases: readonly Phrase[]
  length_ms: number
  editor: Editor | null
  onDiscard?: () => void
  note?: string
}

function TalkCard({ phrases, length_ms, editor, onDiscard, note }: CardProps) {
  const [all, all_set] = useState(false)
  const shown = all ? phrases : phrases.slice(0, shown_first)
  return (
    <div className="talk-card" role="group" aria-label="Talked while sketching">
      <div className="talk-card__head">
        <b>Talked while sketching</b>
        <span>{note ?? take_summary(length_ms, phrases.length)}</span>
        {onDiscard && (
          <button
            type="button"
            className="chat__voice chat__voice--quiet"
            aria-label="Discard take"
            onClick={onDiscard}
          >
            {icon_close_small}
          </button>
        )}
      </div>
      {shown.length > 0 && (
        <ol className="talk-card__phrases">
          {shown.map((phrase) => {
            const said = phrase_said(phrase)
            return (
              <li key={phrase.n}>
                <TalkThumb phrase={phrase} editor={editor} />
                <span className="talk-card__words" data-quiet={said.quiet}>
                  {said.words}
                </span>
              </li>
            )
          })}
        </ol>
      )}
      {!all && phrases.length > shown_first && (
        <button type="button" className="talk-card__all" onClick={() => all_set(true)}>
          Show all {phrases.length}
        </button>
      )}
    </div>
  )
}

export type TalkDrafted = ReturnType<typeof use_talk_draft>

// The take held for this message, and sending it: the take's line, then any words typed,
// as one message beside the field. Sent, the field is cleared and the board keeps the take.
export function use_talk_draft({ composer, composer_props, chat, lane }: ChatProps) {
  const take = useContext(TalkBoard)?.take ?? null
  const held = useValue('talk held', () => take?.held.get() ?? null, [take])
  const [refusal, refusal_set] = useState('')
  const blocked =
    !composer_props.online || !composer_props.linked || composer.busy || !!composer.pending
  const send = () => {
    if (take === null || held === null || blocked) return

    const text = lane_addressed(take_text(held.id, composer.text), chat.agents, lane)
    assert(take_named(text) === held.id, 'the message names the take it sends')
    refusal_set('')
    void composer.aside(text, undefined, () => undefined).then((outcome) => {
      if (outcome.kind === 'refused') return refusal_set(`Not sent: ${outcome.message}`)

      take.sent()
      composer.change('')
    })
  }
  return { take, held, blocked, send, caption: held === null ? null : refusal || null }
}

export function TalkDraft({ talk }: { talk: TalkDrafted }) {
  const { take, held } = talk
  const editor = useContext(TalkBoard)?.editor ?? null
  const phrases = useValue(
    'talk draft',
    () => (take === null ? [] : talk_phrases(take.said.get(), take.view.get())),
    [take],
  )

  if (take === null || held === null) return null

  return (
    <div className="chat__takes talk-draft">
      <TalkCard
        phrases={phrases}
        length_ms={held.length_ms}
        editor={editor}
        onDiscard={take.discard}
      />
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
        const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(view_timeout_ms)])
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

// A sent take in the thread: the card, then the line typed under it.
export function TalkSlip({ text }: { text: string }) {
  const id = take_named(text)
  assert(id !== null, 'only a message that names a take is shown as one')
  const board = useContext(TalkBoard)
  const view = use_take_view(board?.session ?? null, id)
  const words = take_words(text)
  const note = view === false ? 'No longer kept' : view === null ? '' : undefined
  return (
    <>
      <TalkCard
        phrases={view ? view.phrases : []}
        length_ms={view ? view.length_ms : 0}
        editor={board?.editor ?? null}
        note={note}
      />
      {words !== '' && <p className="chat__words">{words}</p>}
    </>
  )
}
