// Talk while sketching, on the canvas. Its control is one more tool on the rail, under the
// eraser: a pen that speaks. Pressed, that cell of the rail grows where it is: the mark
// moves with the voice, then the time, pause and stop. The words rest along the foot of the
// canvas as they are heard, and the Pencil writes straight through them: nothing here but
// the rail's own buttons ever takes a press. While the take runs, the strokes of the phrase
// being said are evergreen, and each earlier phrase keeps a small number beside its strokes.

import './talk.css'
import { createContext, useRef } from 'react'
import { useEditor, useValue, type Editor } from 'tldraw'
import { voice_length } from '../shared/chat_voice'
import { takes_held_max, type Phrase } from '../shared/take'
import { outline_path, outlines_box, outlines_of, type Outline } from './talk_shapes'
import { talk_phrases, type TalkTake } from './talk_take'

// What the chat and the canvas need of the board they are on. The page that draws has a
// take; a page that only watches has none.
export type TalkBoardValue = {
  readonly session: string
  readonly editor: Editor | null
  readonly take: TalkTake | null
}
export const TalkBoard = createContext<TalkBoardValue | null>(null)

// A pen with a small voice mark beside it: three bars that move with the voice, or three
// dots while nothing is heard.
function TalkMark({ level, quiet = false }: { level: number; quiet?: boolean }) {
  const heights = quiet ? [0, 0, 0] : [0.55, 1, 0.7].map((part) => 2.5 + part * level * 9)
  return (
    <svg
      width={26}
      height={22}
      viewBox="0 0 28 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M12 5l3.6 3.6L6.4 17.8l-4.4.8.8-4.4z" />
      {heights.map((height, index) => (
        <path key={index} d={`M${19.5 + index * 3.4} ${12 - height / 2}v${height.toFixed(1)}`} />
      ))}
    </svg>
  )
}

const solid_go = 'M5.5 3.4a1 1 0 011.5-.9l8 5.6a1 1 0 010 1.7l-8 5.6a1 1 0 01-1.5-.8z'

// Pause, carry on and stop, solid: small on a bone stone, they must read at arm's length.
function solid(shape: 'pause' | 'go' | 'stop') {
  return (
    <svg width={18} height={18} viewBox="0 0 18 18" fill="currentColor" aria-hidden="true">
      {shape === 'pause' && <rect x={3.5} y={3} width={4} height={12} rx={1.5} />}
      {shape === 'pause' && <rect x={10.5} y={3} width={4} height={12} rx={1.5} />}
      {shape === 'go' && <path d={solid_go} />}
      {shape === 'stop' && <rect x={3.5} y={3.5} width={11} height={11} rx={2.5} />}
    </svg>
  )
}

const full_label =
  `Talk while sketching: ${takes_held_max} takes are waiting in the chat. ` + 'Send them first'

// The rail's own way to start a take. Another control may start one the same way: `prime`
// as its press comes down, `unprime` if that press is let go elsewhere, `start` on the press.
export function TalkCell({ take }: { take: TalkTake }) {
  const editor = useEditor()
  const phase = useValue('talk phase', () => take.phase.get(), [take])
  const full = useValue('talk full', () => take.held.get().length >= takes_held_max, [take])

  if (take.ability === 'none') return null

  if (phase !== 'idle') return <TalkRunning take={take} />

  const label = full ? full_label : 'Talk while sketching'
  return (
    <button
      type="button"
      className="strip__button strip__talk-start"
      aria-label={label}
      title={label}
      disabled={full}
      onPointerDown={take.prime}
      onPointerLeave={take.unprime}
      onPointerCancel={take.unprime}
      onClick={() => take.start(editor)}
    >
      <TalkMark level={0.55} />
    </button>
  )
}

// The cell grown: the rail is longer by the time and two buttons, and no wider. It grows
// with the press. Until the microphone has opened the mark is still, the time stands at
// nothing and there is nothing to pause; Stop lets the take go.
function TalkRunning({ take }: { take: TalkTake }) {
  const phase = useValue('talk phase', () => take.phase.get(), [take])
  const clock = useValue('talk clock', () => take.clock.get(), [take])
  const paused = phase === 'paused'
  const time = phase === 'starting' ? '0:00' : voice_length(clock.seconds)
  const said = paused ? `Paused at ${time}` : `Talking ${time}`
  return (
    <div
      className="strip__talk"
      role="group"
      aria-label="Talk while sketching"
      data-paused={paused}
      data-phase={phase}
    >
      <span className="strip__talk-mark">
        <TalkMark level={clock.level} quiet={phase !== 'running'} />
      </span>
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

export function TalkStrip({ take }: { take: TalkTake }) {
  const guess = useRef({ n: 0, firm: '', text: '' })
  const open = useValue('talk open', () => take.phase.get() !== 'idle', [take])
  const rows = useValue('talk rows', () => strip_rows(take, guess.current), [take])

  if (!open || rows.length === 0) return null

  return (
    <div className="talk-strip" role="log" aria-label="What you are saying" aria-live="off">
      {rows.map((row) => (
        <p key={row.n} className="talk-strip__row" data-now={row.now}>
          <span className="talk-n" data-now={row.now} aria-hidden="true">
            {row.n}
          </span>
          <span className="talk-strip__words">
            <span>
              {row.firm}
              {row.tail !== '' && <i>{row.tail}</i>}
              {row.quiet !== '' && <small>{row.quiet}</small>}
            </span>
          </span>
        </p>
      ))}
    </div>
  )
}

type Badge = { n: number; x: number; y: number; now: boolean }
type Marks = { badges: Badge[]; strokes: { d: string; width: number }[] }

const badge_px = 24
const badge_gap_px = 6

// A phrase's number stands at the corner of the highest of its strokes, so it is on ink.
function badge_of(editor: Editor, outlines: readonly Outline[], n: number, now: boolean): Badge[] {
  const boxes = outlines.flatMap((outline) => outlines_box([outline]) ?? [])
  const box = boxes.reduce<(typeof boxes)[number] | null>(
    (top, next) => (top === null || next.minY < top.minY ? next : top),
    null,
  )

  if (box === null) return []

  const pane = editor.getViewportScreenBounds()
  const corner = editor.pageToViewport({ x: box.minX, y: box.minY })
  const x = Math.max(4, Math.min(corner.x - badge_gap_px, pane.w - badge_px - 4))
  const y = Math.max(4, Math.min(corner.y - badge_px - badge_gap_px, pane.h - badge_px - 4))
  return [{ n, x: Math.round(x), y: Math.round(y), now }]
}

function marks_read(editor: Editor, take: TalkTake): Marks | null {
  if (take.phase.get() === 'idle') return null

  const said = take.said.get()
  const pending = take.pending.get()
  const zoom = editor.getZoomLevel()
  const now = outlines_of(editor, pending)
  const badges = said.flatMap((phrase) =>
    badge_of(editor, outlines_of(editor, phrase.ids), phrase.n, false),
  )
  const strokes = now.map((outline) => ({
    d: outline_path(outline, (point) => editor.pageToViewport(point)),
    width: (1 + 1.5 * outline.width) * zoom + 1,
  }))
  return { badges: [...badges, ...badge_of(editor, now, said.length + 1, true)], strokes }
}

// Drawn over the canvas and never into it: the layer takes no press, and is gone with the take.
export function TalkMarks({ take }: { take: TalkTake }) {
  const editor = useEditor()
  const marks = useValue('talk marks', () => marks_read(editor, take), [editor, take])

  if (marks === null) return null

  return (
    <div className="talk-marks" aria-hidden="true">
      <svg className="talk-marks__ink">
        {marks.strokes.map((stroke, index) => (
          <path key={index} d={stroke.d} strokeWidth={stroke.width} />
        ))}
      </svg>
      {marks.badges.map((badge) => (
        <span
          key={badge.n}
          className="talk-n talk-marks__n"
          data-now={badge.now}
          style={{ transform: `translate(${badge.x}px, ${badge.y}px)` }}
        >
          {badge.n}
        </span>
      ))}
    </div>
  )
}
