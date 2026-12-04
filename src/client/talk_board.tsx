// Talk while sketching, on the canvas. Held, the pen listens (`tool_strip.tsx`), and its cell
// of the rail grows where it is: bars that move with the voice, then the time, pause and stop.
// The words rest along the foot of the canvas as they are heard, and the Pencil writes
// straight through them: nothing here but the rail's own buttons ever takes a press. While a
// phrase is being said its words and the strokes drawn for it are evergreen together, which is
// all that shows what belongs to what: nothing is put beside the drawing.

import './talk.css'
import { createContext, useLayoutEffect, useRef } from 'react'
import { useEditor, useValue, type Editor } from 'tldraw'
import { voice_length } from '../shared/chat_voice'
import type { Phrase } from '../shared/take'
import { outline_path, outlines_of } from './talk_shapes'
import { talk_phrases, type TalkTake } from './talk_take'

// What the chat and the canvas need of the board they are on. The page that draws has a
// take; a page that only watches has none.
export type TalkBoardValue = {
  readonly session: string
  readonly editor: Editor | null
  readonly take: TalkTake | null
}
export const TalkBoard = createContext<TalkBoardValue | null>(null)

// Three bars that move with the voice, or three dots while nothing is heard.
export function VoiceBars({ level, quiet }: { level: number; quiet: boolean }) {
  const heights = [0.5, 1, 0.7].map((part) => (quiet ? 0.1 : 1.5 + part * level * 10))
  return (
    <svg width={20} height={14} viewBox="0 0 20 14" aria-hidden="true" focusable="false">
      {heights.map((height, index) => (
        <path
          key={index}
          d={`M${4 + index * 6} ${(7 - height / 2).toFixed(1)}v${height.toFixed(1)}`}
        />
      ))}
    </svg>
  )
}

const solid_go = 'M5.5 3.4a1 1 0 011.5-.9l8 5.6a1 1 0 010 1.7l-8 5.6a1 1 0 01-1.5-.8z'

// Pause, carry on and stop, solid: small, they must read at arm's length.
function solid(shape: 'pause' | 'go' | 'stop') {
  return (
    <svg width={16} height={16} viewBox="0 0 18 18" fill="currentColor" aria-hidden="true">
      {shape === 'pause' && <rect x={3.5} y={3} width={4} height={12} rx={1.5} />}
      {shape === 'pause' && <rect x={10.5} y={3} width={4} height={12} rx={1.5} />}
      {shape === 'go' && <path d={solid_go} />}
      {shape === 'stop' && <rect x={3.5} y={3.5} width={11} height={11} rx={2.5} />}
    </svg>
  )
}

// What the pen's cell holds besides the pen while a take runs. It is there with the press.
// Until the microphone has opened the bars are dots, the time stands at nothing and there is
// nothing to pause; Stop lets the take go.
export function TalkRunning({ take }: { take: TalkTake }) {
  const phase = useValue('talk phase', () => take.phase.get(), [take])
  const clock = useValue('talk clock', () => take.clock.get(), [take])
  const paused = phase === 'paused'
  const time = phase === 'starting' ? '0:00' : voice_length(clock.seconds)
  const said = paused ? `Paused at ${time}` : `Talking ${time}`
  return (
    <div className="strip__talk" role="group" aria-label="Talk while sketching">
      <VoiceBars level={clock.level} quiet={phase !== 'running'} />
      <span
        className="strip__talk-time"
        role="timer"
        aria-label={phase === 'starting' ? 'Starting' : said}
      >
        {time}
      </span>
      <button
        type="button"
        className="strip__button strip__talk-go"
        aria-label={paused ? 'Carry on talking' : 'Pause talking'}
        title={paused ? 'Carry on' : 'Pause'}
        disabled={phase === 'starting'}
        onClick={paused ? take.resume : take.pause}
      >
        {solid(paused ? 'go' : 'pause')}
      </button>
      <button
        type="button"
        className="strip__button strip__talk-stop"
        aria-label="Stop talking"
        title="Stop"
        onClick={take.stop}
      >
        {solid('stop')}
      </button>
    </div>
  )
}

type Row = { n: number; now: boolean; firm: string; tail: string; quiet: string }

// The words a phrase shows in the strip: what is settled, what is still a guess, or a quiet
// word that nobody heard it.
function row_of(phrase: Phrase, now: boolean, firm_before: string): Row | null {
  const { n, text, interim, state } = phrase

  if (text !== undefined) return { n, now, firm: text, tail: '', quiet: '' }

  if (interim !== undefined) {
    const firm = interim.startsWith(firm_before) ? firm_before : ''
    return { n, now, firm, tail: interim.slice(firm.length), quiet: '' }
  }

  if (state === 'unheard') return { n, now, firm: '', tail: '', quiet: 'Not heard' }

  return null
}

// The words of a guess that the guess before it had too, whole words only: those have stood
// for a second and are set firm; the rest may still change.
function words_shared(before: string, now: string): string {
  const old = before.split(' ')
  const next = now.split(' ')
  let count = 0

  while (count < old.length - 1 && count < next.length && old[count] === next[count]) count += 1

  return count === 0 ? '' : `${next.slice(0, count).join(' ')} `
}

function strip_rows(take: TalkTake, guess: { n: number; firm: string; text: string }): Row[] {
  const said = take.said.get()
  const view = take.view_now()
  const phrases = talk_phrases(said, view)
  const current = view?.phrases[said.length]
  const rows: Row[] = []

  if (current?.interim !== undefined) {
    if (guess.n !== current.n) Object.assign(guess, { n: current.n, firm: '', text: '' })

    if (guess.text !== current.interim) {
      guess.firm = words_shared(guess.text, current.interim)
      guess.text = current.interim
    }

    const row = row_of(current, true, guess.firm)

    if (row !== null) rows.push(row)
  }

  // The phrase before stays in sight in a quiet colour; with nothing being said, so do two.
  for (const phrase of phrases.slice(0, said.length).reverse()) {
    if (rows.length === 2) break

    const row = row_of(phrase, false, '')

    if (row !== null) rows.unshift(row)
  }

  return rows
}

// The words take only the room they need. While a phrase is being said the listener's guess at
// it grows and shrinks, and the card does not shrink with it: it is as wide as the phrase has
// been, until the next one.
function use_room_kept(n: number) {
  const card = useRef<HTMLDivElement>(null)
  const kept = useRef({ n: 0, w: 0 })
  useLayoutEffect(() => {
    const element = card.current

    if (element === null) return

    if (kept.current.n !== n) {
      kept.current = { n, w: 0 }
      element.style.removeProperty('--said')
    }

    const w = element.offsetWidth

    if (w <= kept.current.w) return

    kept.current.w = w
    element.style.setProperty('--said', `${w}px`)
  })
  return card
}

export function TalkStrip({ take }: { take: TalkTake }) {
  const guess = useRef({ n: 0, firm: '', text: '' })
  const open = useValue('talk open', () => take.phase.get() !== 'idle', [take])
  const rows = useValue('talk rows', () => strip_rows(take, guess.current), [take])
  const card = use_room_kept(rows.at(-1)?.n ?? 0)

  if (!open || rows.length === 0) return null

  return (
    <div
      ref={card}
      className="talk-strip"
      role="log"
      aria-label="What you are saying"
      aria-live="off"
    >
      {rows.map((row) => (
        <p key={row.n} className="talk-strip__row" data-now={row.now}>
          <span>
            {row.firm}
            {row.tail !== '' && <i>{row.tail}</i>}
            {row.quiet !== '' && <small>{row.quiet}</small>}
          </span>
        </p>
      ))}
    </div>
  )
}

// The strokes of the phrase being said, on the screen. Over the canvas and never in it: the
// layer takes no press, and is gone when the phrase is.
function strokes_read(editor: Editor, take: TalkTake) {
  const zoom = editor.getZoomLevel()
  return outlines_of(editor, take.pending.get()).map((outline) => ({
    d: outline_path(outline, (point) => editor.pageToViewport(point)),
    width: outline.width * zoom + 1,
  }))
}

export function TalkMarks({ take }: { take: TalkTake }) {
  const editor = useEditor()
  const strokes = useValue('talk strokes', () => strokes_read(editor, take), [editor, take])

  if (strokes.length === 0) return null

  return (
    <svg className="talk-marks" aria-hidden="true">
      {strokes.map((stroke, index) => (
        <path key={index} d={stroke.d} strokeWidth={stroke.width} />
      ))}
    </svg>
  )
}
