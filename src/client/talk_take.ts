// Talk while sketching, on the page that does it (`shared/take.ts`). One microphone is held
// for the whole take; a recorder is started afresh for every phrase, so each phrase is a
// recording of its own that can be heard from its first second. A phrase ends at the
// speaker's pause or at its limit, and its sound leaves for the board a second at a time,
// from the moment something is said: quiet before the first word is never sent.
//
// The shapes made or changed on the take's page while a phrase is the one being said are
// that phrase's. Paused, nothing is recorded and nothing drawn is tied. The take ends on
// Stop, when the page is left or hidden, when the recorder fails, or when the board cannot
// be reached: what was said until then is kept, and waits in the chat to be sent.

import { atom, type Editor, type TLRecord, type TLShape } from 'tldraw'
import { assert } from '../shared/assert'
import { board_query } from '../shared/board_session'
import { voice_bits_per_second } from '../shared/chat_voice'
import {
  phrase_cut,
  phrase_ids_max,
  phrase_ended,
  phrase_spoken,
  take_phrases_max,
  take_seconds_max,
  take_view_valid,
  type Phrase,
  type Piece,
  type TakeView,
} from '../shared/take'
import { whiteboard_path } from '../shared/whiteboard'
import { page_write } from './page_generation'
import { bytes_base64 } from './picture_attach'
import {
  formats,
  levels_per_second,
  meter,
  microphone_held,
  voice_ability,
  VoiceError,
} from './voice_record'

export type TalkPhase = 'idle' | 'starting' | 'running' | 'paused'

// A stopped take, waiting in the chat to be sent or thrown away.
export type TalkHeld = { readonly id: string; readonly length_ms: number }

// A phrase as this page knows it before the board says more: its number, times and shapes.
type Said = Pick<Phrase, 'n' | 'start_ms' | 'end_ms' | 'ids'>

type Segment = {
  readonly recorder: MediaRecorder
  readonly n: number
  readonly start_ms: number

  // Where in the loudness this recorder began, and when by the clock on the wall.
  readonly from: number
  readonly began_ms: number
  slices: Blob[]
  sent: number
  spoken: boolean
  close: { end_ms: number; ids: string[] } | null
  stopped: boolean
  done: boolean
  dropped: boolean
}

type Run = {
  readonly id: string
  readonly page: string
  readonly stream: MediaStream
  readonly format: string
  readonly levels: readonly number[]
  readonly release: () => void
  readonly ids: Set<string>
  segment: Segment | null
  closing: Segment | null
  spoken_ms: number
  live_since_ms: number | null
  window_start_ms: number
  n: number
  queue: Promise<void>
  queued: number
  failed: boolean

  // Set when the take has ended: how long it ran, and shapes drawn after its last words.
  ending: { length_ms: number; tail: Said | null } | null
}

const tick_ms = 100
const piece_timeout_ms = 10_000
const piece_tries = 4
const queued_max = 64
const view_retry_ms = 1000
const view_timeout_ms = 15_000

// How long without a loudness reading before the page takes it that it has no meter, and
// cuts by the clock alone.
const meterless_ms = 2000

const sorted = (ids: Iterable<string>) => [...ids].sort().slice(0, phrase_ids_max)
const rested = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms))

export class TalkTake {
  readonly ability = voice_ability()
  readonly phase = atom<TalkPhase>('talk phase', 'idle')
  readonly clock = atom('talk clock', { seconds: 0, level: 0 })

  // The phrases said so far, the shapes of the one being said, and the board's word on both.
  readonly said = atom<readonly Said[]>('talk said', [])
  readonly pending = atom<readonly string[]>('talk pending', [])
  readonly view = atom<TakeView | null>('talk view', null)
  readonly held = atom<TalkHeld | null>('talk held', null)
  readonly trouble = atom('talk trouble', '')
  private run: Run | null = null
  private watching: string | null = null
  private timer = 0
  private unlisten: () => void = () => undefined

  constructor(readonly session: string) {}

  private said_ms(run: Run): number {
    const live = run.live_since_ms === null ? 0 : performance.now() - run.live_since_ms
    return Math.min(take_seconds_max * 1000, Math.round(run.spoken_ms + live))
  }

  // Takes the microphone and begins. A take still waiting in the chat is sent or thrown away
  // first: a press on the rail never loses one.
  async start(editor: Editor): Promise<void> {
    if (this.phase.get() !== 'idle' || this.held.get() !== null) return

    if (this.ability !== 'ready') {
      this.trouble.set(
        this.ability === 'insecure'
          ? 'Talking needs a secure link. Open this board over https, or on the Mac.'
          : 'This browser cannot record.',
      )
      return
    }

    const format = formats.find((type) => MediaRecorder.isTypeSupported(type))
    assert(format !== undefined, 'a page that can record has a format')
    this.phase.set('starting')
    this.trouble.set('')

    try {
      const { stream, session_back } = await microphone_held()
      this.begin(editor, stream, format, session_back)
    } catch (error) {
      if (!(error instanceof VoiceError)) throw error

      this.phase.set('idle')
      this.trouble.set(error.message)
    }
  }

  private begin(editor: Editor, stream: MediaStream, format: string, session_back: () => void) {
    const live = () => this.phase.get() === 'running'
    const heard = meter(stream, live)
    const release = () => {
      heard.stop()

      for (const track of stream.getTracks()) track.stop()

      session_back()
    }
    const run: Run = {
      id: crypto.randomUUID(),
      page: editor.getCurrentPageId(),
      stream,
      format,
      levels: heard.levels,
      release,
      ids: new Set(),
      segment: null,
      closing: null,
      spoken_ms: 0,
      live_since_ms: performance.now(),
      window_start_ms: 0,
      n: 1,
      queue: Promise.resolve(),
      queued: 0,
      failed: false,
      ending: null,
    }
    this.run = run
    this.said.set([])
    this.pending.set([])
    this.view.set(null)
    this.clock.set({ seconds: 0, level: 0 })
    this.phase.set('running')
    this.segment_start(run)
    this.unlisten = this.listen(editor, run)
    this.timer = window.setInterval(() => this.tick(editor, run), tick_ms)

    for (const track of stream.getTracks()) track.addEventListener('ended', this.stop)

    document.addEventListener('visibilitychange', this.hidden)
    window.addEventListener('pagehide', this.stop)
  }

  // The shapes of the phrase being said: made or changed on the take's page while it runs.
  private listen(editor: Editor, run: Run): () => void {
    const on_page = (record: TLRecord) =>
      record.typeName === 'shape' && editor.getAncestorPageId(record as TLShape) === run.page
    return editor.store.listen(
      ({ changes }) => {
        if (this.run !== run || this.phase.get() !== 'running') return

        const touched = [
          ...Object.values(changes.added),
          ...Object.values(changes.updated).map(([, to]) => to),
        ]

        for (const record of touched) if (on_page(record)) run.ids.add(record.id)

        for (const record of Object.values(changes.removed)) run.ids.delete(record.id)

        this.pending.set(sorted(run.ids))
      },
      { source: 'user', scope: 'document' },
    )
  }

  private segment_start(run: Run): void {
    assert(run.segment === null, 'one recorder runs at a time')
    const options = { mimeType: run.format, audioBitsPerSecond: voice_bits_per_second }
    const segment: Segment = {
      recorder: new MediaRecorder(run.stream, options),
      n: run.n,
      start_ms: run.window_start_ms,
      from: run.levels.length,
      began_ms: performance.now(),
      slices: [],
      sent: 0,
      spoken: false,
      close: null,
      stopped: false,
      done: false,
      dropped: false,
    }
    segment.recorder.ondataavailable = (event) => {
      if (event.data.size > 0) segment.slices.push(event.data)

      this.flush(run, segment)
    }
    segment.recorder.onstop = () => {
      segment.stopped = true
      this.flush(run, segment)
    }
    segment.recorder.onerror = this.stop
    segment.recorder.start(1000)
    run.segment = segment
  }

  // The loudness this recorder has heard. A page with no meter is taken to hear speech
  // throughout, so its phrases are cut at their limit.
  private heard(run: Run, segment: Segment): readonly number[] {
    const age_ms = performance.now() - segment.began_ms

    if (run.levels.length > 0 || age_ms < meterless_ms) return run.levels.slice(segment.from)

    return Array<number>(Math.floor((age_ms / 1000) * levels_per_second)).fill(1)
  }

  private tick(editor: Editor, run: Run): void {
    const segment = run.segment

    if (this.run !== run || segment === null || this.phase.get() !== 'running') return

    const ms = this.said_ms(run)
    this.clock.set({ seconds: ms / 1000, level: run.levels.at(-1) ?? 0 })
    const full = ms >= take_seconds_max * 1000 || run.n > take_phrases_max

    if (full || run.failed || editor.getCurrentPageId() !== run.page) return this.stop()

    const levels = this.heard(run, segment)
    const cut = phrase_cut(levels, levels_per_second)

    if (cut === 'go') {
      // The first word sends what the recorder holds, without waiting for its next second.
      if (!segment.spoken && phrase_spoken(levels)) this.flush(run, segment)

      return
    }

    this.segment_end(run, cut !== 'quiet')
    this.segment_start(run)
  }

  // Ends the recorder in hand. What it heard is a phrase, or was only quiet and is let go.
  private segment_end(run: Run, phrase: boolean): void {
    const segment = run.segment
    assert(segment !== null, 'a recorder is in hand')
    run.segment = null

    if (phrase) {
      const end_ms = Math.max(this.said_ms(run), segment.start_ms)
      const ids = sorted(run.ids)
      segment.close = { end_ms, ids }
      segment.spoken = true
      this.said.set([...this.said.get(), { n: segment.n, start_ms: segment.start_ms, end_ms, ids }])
      run.ids.clear()
      this.pending.set([])
      run.window_start_ms = end_ms
      run.n += 1
      run.closing = segment
    } else {
      segment.dropped = true
    }

    if (segment.recorder.state !== 'inactive') return segment.recorder.stop()

    // A recorder that has already ended will say nothing more: what it gave is all of it.
    segment.stopped = true
    this.flush(run, segment)
  }

  // Sends what a recorder holds, once something has been said: each second as its own piece,
  // and the last of a closed phrase marked so. A phrase's pieces all go before the next's.
  private flush(run: Run, segment: Segment): void {
    if (segment.dropped || segment.done) return

    if (run.closing !== null && run.closing !== segment) return

    segment.spoken ||= phrase_spoken(this.heard(run, segment))

    if (!segment.spoken) return

    const ending = segment.stopped && segment.close !== null
    const slices = segment.slices
    segment.slices = []
    slices.forEach((slice, index) => {
      this.send(run, segment, slice, ending && index === slices.length - 1)
    })

    if (!ending) return

    if (slices.length === 0) this.send(run, segment, null, true)

    segment.done = true
    run.closing = null

    if (run.segment !== null) this.flush(run, run.segment)

    this.finish(run)
  }

  private send(run: Run, segment: Segment, slice: Blob | null, closed: boolean): void {
    const fields = {
      take: run.id,
      page: run.page,
      phrase: segment.n,
      piece: segment.sent,
      start_ms: segment.start_ms,
      end_ms: segment.close?.end_ms ?? Math.max(this.said_ms(run), segment.start_ms),
      ids: segment.close?.ids ?? sorted(run.ids),
      closed,
    }
    segment.sent += 1
    this.enqueue(run, async () => {
      const bytes = slice === null ? null : new Uint8Array(await slice.arrayBuffer())
      return { ...fields, audio: bytes === null ? '' : bytes_base64(bytes) }
    })
  }

  // One piece at a time, in order. A piece the board refuses, or cannot be given after a few
  // tries, ends the take with what the board has.
  private enqueue(run: Run, build: () => Promise<Piece | { take: string; length_ms: number }>) {
    if (run.failed) return

    if (run.queued >= queued_max) {
      run.failed = true
      this.trouble.set('The Mac is not keeping up. The take ended with what it has.')
      return
    }

    run.queued += 1
    run.queue = run.queue.then(async () => {
      const body = run.failed ? null : await build()
      const refusal = body === null ? null : await take_post(this.session, body)
      run.queued -= 1

      // The board has the take from its first piece: its words are read from then on.
      const shown = this.run === run || this.held.get()?.id === run.id

      if (refusal === null && shown && this.watching !== run.id) void this.watch(run.id)

      if (refusal === null || run.failed) return

      run.failed = true
      this.trouble.set(refusal)
    })
  }

  // A recorder ended by hand heard a phrase if its sound has begun to go to the board, or
  // if more than a knock was heard.
  private ended_phrase(run: Run, segment: Segment): boolean {
    return segment.sent > 0 || phrase_ended(this.heard(run, segment), levels_per_second)
  }

  pause = (): void => {
    const run = this.run

    if (run === null || run.segment === null || this.phase.get() !== 'running') return

    // What was being said is a phrase as it stands: nothing is recorded while paused.
    this.segment_end(run, this.ended_phrase(run, run.segment))
    run.spoken_ms = this.said_ms(run)
    run.live_since_ms = null
    this.phase.set('paused')
    this.clock.set({ seconds: run.spoken_ms / 1000, level: 0 })
  }

  resume = (): void => {
    const run = this.run

    if (run === null || this.phase.get() !== 'paused') return

    run.live_since_ms = performance.now()
    this.phase.set('running')
    this.segment_start(run)
  }

  private hidden = (): void => {
    if (document.visibilityState === 'hidden') this.stop()
  }

  // Ends the take, keeping what was said. Shapes drawn since the last phrase with nothing
  // said are a phrase of their own, without words.
  stop = (): void => {
    const run = this.run

    if (run === null) return

    this.run = null
    window.clearInterval(this.timer)
    this.unlisten()
    document.removeEventListener('visibilitychange', this.hidden)
    window.removeEventListener('pagehide', this.stop)

    for (const track of run.stream.getTracks()) track.removeEventListener('ended', this.stop)

    if (run.segment !== null) {
      this.segment_end(run, this.ended_phrase(run, run.segment))
    }

    const length_ms = this.said_ms(run)
    run.spoken_ms = length_ms
    run.live_since_ms = null
    const start_ms = run.window_start_ms
    const drawn = run.ids.size > 0
    const tail = drawn ? { n: run.n, start_ms, end_ms: length_ms, ids: sorted(run.ids) } : null
    assert(length_ms >= start_ms, 'a take is as long as its phrases')

    if (tail !== null) this.said.set([...this.said.get(), tail])

    run.release()
    this.phase.set('idle')
    this.pending.set([])
    this.clock.set({ seconds: length_ms / 1000, level: 0 })

    if (this.said.get().length === 0) return this.sent()

    run.ending = { length_ms, tail }
    this.finish(run)
    this.held.set({ id: run.id, length_ms })
  }

  // Tells the board the take has ended, after the last words have gone: a phrase whose final
  // second is still coming out of its recorder goes first.
  private finish(run: Run): void {
    const ending = run.ending

    if (ending === null || run.closing !== null) return

    run.ending = null
    const { tail, length_ms } = ending
    const piece = { take: run.id, page: run.page, piece: 0, closed: true, audio: '' }

    if (tail !== null) {
      const { n, start_ms, end_ms, ids } = tail
      this.enqueue(run, async () => ({ ...piece, phrase: n, start_ms, end_ms, ids: [...ids] }))
    }

    this.enqueue(run, async () => ({ take: run.id, length_ms }))
  }

  // Throws the held take away: the board lets go of it and of any sound still waiting.
  discard = (): void => {
    const held = this.held.get()
    this.sent()

    if (held !== null) void take_post(this.session, { take: held.id, discard: true })
  }

  // The held take has gone to the agent: the board keeps it, and this page lets it go.
  sent = (): void => {
    this.watching = null
    this.held.set(null)
    this.view.set(null)
    this.said.set([])
  }

  dispose(): void {
    this.stop()
    this.watching = null
  }

  // Reads the take from the board as its words come, for as long as this page shows it and
  // any phrase is still to be settled.
  private async watch(id: string): Promise<void> {
    this.watching = id
    let rev = -1

    while (this.watching === id) {
      const view = await take_view(this.session, id, rev)

      if (this.watching !== id) return

      if (view === null) {
        await rested(view_retry_ms)
        continue
      }

      rev = view.rev
      this.view.set(view)
      const settled = view.phrases.every((p) => p.state !== 'open' && p.state !== 'closed')

      if (view.stopped && settled) return
    }
  }
}

// Gives the board one piece, or the word to stop. Null once the board has it; otherwise why
// the take cannot go on.
async function take_post(session: string, body: object): Promise<string | null> {
  const action = 'audio' in body ? 'take/piece' : 'take/stop'
  const url = `${whiteboard_path}${action}?${board_query(session)}`

  for (let tries = 0; tries < piece_tries; tries += 1) {
    try {
      const response = await page_write(url, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json' },
        cache: 'no-store',
        signal: AbortSignal.timeout(piece_timeout_ms),
      })

      if (response.ok) return null

      if (response.status < 500) {
        const refusal = (await response.json()) as { message?: unknown }
        return `${String(refusal.message ?? 'The board refused the take.')} What was said is kept.`
      }
    } catch (error) {
      if (!(error instanceof Error)) throw error
    }

    await rested(view_retry_ms)
  }

  return 'Lost the Mac. The take ended with what it had heard.'
}

// The take as the board has it, held by the board until it differs from `rev`. Null when
// the board cannot be asked or does not have the take yet.
async function take_view(session: string, id: string, rev: number): Promise<TakeView | null> {
  const query = `${board_query(session)}&take=${id}&rev=${rev}&wait=1`

  try {
    const response = await fetch(`${whiteboard_path}take/view?${query}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(view_timeout_ms),
    })
    const view: unknown = response.ok ? await response.json() : null
    return take_view_valid(view, session) && view.id === id ? view : null
  } catch (error) {
    if (!(error instanceof Error)) throw error

    return null
  }
}

// A take as it is shown: each phrase said, with what the board knows of it.
export function talk_phrases(said: readonly Said[], view: TakeView | null): Phrase[] {
  const known = view?.phrases ?? []
  assert(said.every((phrase, index) => phrase.n === index + 1), 'phrases are numbered in order')
  const shown = said.map((phrase): Phrase => known[phrase.n - 1] ?? { ...phrase, state: 'closed' })
  return shown.length >= known.length ? shown : [...known]
}
