// The take being recorded on another screen of the board, as the board has it: the Mac shows
// the iPad's words by their drawings, the strokes of the phrase being said, and the words said
// with nothing drawn, as the iPad does (`talk_board.tsx`). It only watches: nothing here
// pauses, stops or aims a take. The phrase being said and its shapes are known as its sound
// reaches the board, a second at a time, and its words as soon as the iPad has them.

import { useEffect } from 'react'
import { atom, computed, useEditor, useValue } from 'tldraw'
import { assert } from '../shared/assert'
import { board_query } from '../shared/board_session'
import { take_now_valid, type TakeNow, type TakeView } from '../shared/take'
import { whiteboard_path } from '../shared/whiteboard'
import { TalkMarks, TalkStrip } from './talk_board'
import type { Said, TakeShown, TalkPhase } from './talk_take'
import { TalkThreads } from './talk_threads'

const retry_ms = 1000
const now_timeout_ms = 15_000

// The voice is heard on the other screen: here the bars of the words being said stand still.
const watched_level = 0.55

// The phrases said so far, and the shapes of the one being said. A stopped take shows nothing.
export function watched_of(view: TakeView | null): { said: Said[]; pending: string[] } {
  if (view === null || view.stopped) return { said: [], pending: [] }

  const open_at = view.phrases.findIndex((phrase) => phrase.state === 'open')
  const closed = open_at < 0 ? view.phrases : view.phrases.slice(0, open_at)
  const said = closed.map(({ n, start_ms, end_ms, ids, drawn_ms }) => {
    return { n, start_ms, end_ms, ids, drawn_ms: drawn_ms ?? [] }
  })
  const pending = open_at < 0 ? [] : [...view.phrases[open_at]!.ids]
  assert(said.every((phrase, index) => phrase.n === index + 1), 'phrases are numbered in order')
  return { said, pending }
}

export class TakeWatch implements TakeShown {
  private readonly view = atom<TakeView | null>('watched take', null)
  private readonly shown = computed('watched shown', () => watched_of(this.view.get()))
  readonly phase = computed<TalkPhase>('watched phase', () =>
    this.view.get() === null ? 'idle' : 'running',
  )
  readonly said = computed('watched said', () => this.shown.get().said)
  readonly pending = computed('watched pending', () => this.shown.get().pending)
  readonly clock = atom('watched clock', { seconds: 0, level: watched_level })

  // The page the take is on: its words are shown only over that page.
  readonly page = computed('watched page', () => this.view.get()?.page ?? null)

  constructor(readonly session: string) {}

  view_now = (): TakeView | null => this.view.get()

  // Reads the board's take being recorded until the returned stop is called.
  start(): () => void {
    const run = { on: true }
    void this.watch(run)
    return () => {
      run.on = false
      this.view.set(null)
    }
  }

  private async watch(run: { on: boolean }): Promise<void> {
    let rev = -1

    while (run.on) {
      const now = await take_now(this.session, rev)

      if (!run.on) return

      if (now === null) {
        await new Promise((resolve) => window.setTimeout(resolve, retry_ms))
        continue
      }

      rev = now.rev
      this.view.set(now.take)
    }
  }
}

// The board's take being recorded, held by the board until it differs from `rev`. Null when the
// board cannot be asked.
async function take_now(session: string, rev: number): Promise<TakeNow | null> {
  const query = `${board_query(session)}&rev=${rev}&wait=1`

  try {
    const response = await fetch(`${whiteboard_path}take/now?${query}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(now_timeout_ms),
    })
    const now: unknown = response.ok ? await response.json() : null
    return take_now_valid(now, session) ? now : null
  } catch (error) {
    if (!(error instanceof Error)) throw error

    return null
  }
}

// Over the canvas of a screen that watches, while the take is on the page it shows.
export function TakeWatched({ watch }: { watch: TakeWatch }) {
  const editor = useEditor()
  const here = useValue(
    'watched here',
    () => watch.page.get() === editor.getCurrentPageId(),
    [watch, editor],
  )
  useEffect(() => watch.start(), [watch])

  if (!here) return null

  return (
    <>
      <TalkMarks take={watch} />
      <TalkThreads take={watch} />
      <TalkStrip take={watch} />
    </>
  )
}
