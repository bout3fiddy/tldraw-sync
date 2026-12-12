// Talk while sketching, on the page that does it (`shared/take.ts`). One microphone is held
// for the whole take; a recorder is started afresh for every phrase, so each phrase is a
// recording of its own that can be heard from its first second. A phrase ends at the
// speaker's pause or at its limit, and its sound leaves for the board a second at a time,
// from the moment something is said: quiet before the first word is never sent.
//
// The shapes made or changed on the take's page while a phrase is the one being said are that
// phrase's, and a stroke is its phrase's that it began in. Words said long before the hand
// comes in are not what it draws (`lead_parted`): they are a phrase of their own, keeping only
// a drawing tapped before, and what is drawn begins the next. Paused, nothing is recorded and
// nothing drawn is tied. The take ends on Stop, when the page is left or hidden, when the
// recorder fails, or when the board cannot be reached: what was said until then is kept, and
// waits in the chat to be sent. A few stopped takes wait there together, and another may be
// recorded while they do.
//
// A drawing tapped while the take runs is given what is said from then on (`aim`): its shapes
// are each phrase's from the phrase's start, as if drawn again, until another drawing or the
// paper is tapped, or something new is drawn. A phrase is not ended sooner for them, nor is a
// take that stops with nothing said since given them as a phrase of its own.
//
// A press shows at once. The microphone is asked for as the press comes down (`prime`), and
// the take is starting from the press until sound is being recorded: its clock stands at
// nothing, what is drawn meanwhile is the first phrase's, and Stop lets it go.

import { atom, type Editor, type Signal, type TLRecord, type TLShape } from 'tldraw'
import { assert } from '../shared/assert'
import { board_query } from '../shared/board_session'
import { voice_bits_per_second } from '../shared/chat_voice'
import {
  lead_parted,
  phrase_cut,
  phrase_ids_max,
  phrase_spoken,
  take_phrases_max,
  take_seconds_max,
  take_view_valid,
  takes_held_max,
  type DrawnMs,
  type Phrase,
  type Piece,
  type TakeView,
} from '../shared/take'
import { whiteboard_path } from '../shared/whiteboard'
import { page_write } from './page_generation'
import { bytes_base64 } from './picture_attach'
import {
  dead_text,
  formats,
  levels_per_second,
  meter,
  microphone_prime,
  microphone_taken,
  microphone_unprime,
  voice_ability,
  VoiceError,
} from './voice_record'

export type TalkPhase = 'idle' | 'starting' | 'running' | 'paused'
export type TalkMode = 'sketch' | 'annotate'

// What was drawn for a phrase, as it is sent: its shapes in order, and when each was drawn.
type Drawn = { readonly ids: readonly string[]; readonly drawn_ms: readonly DrawnMs[] }

// A phrase as this page knows it before the board says more: its number, times and shapes.
export type Said = Pick<Phrase, 'n' | 'start_ms' | 'end_ms'> & Drawn

// What a screen shows of a take while it runs: the page recording it, or a screen watching the
// board's take (`talk_watch.tsx`), which cannot aim it.
export type TakeShown = {
  readonly phase: Signal<TalkPhase>
  readonly mode?: Signal<TalkMode>
  readonly hidden_phrases?: Signal<ReadonlySet<number>>
  readonly said: Signal<readonly Said[]>
  readonly pending: Signal<readonly string[]>
  readonly clock: Signal<{ readonly seconds: number; readonly level: number }>
  readonly aim?: (ids: readonly string[]) => void
  view_now(): TakeView | null
}

// A stopped take, waiting in the chat to be sent or thrown away.
export type TalkHeld = {
  readonly id: string
  readonly length_ms: number
  readonly said: readonly Said[]
}

// The shapes made or changed on the take's page since its last phrase, from the press on, and
// when each was first and last touched.
type Gather = {
  readonly page: string
  readonly shapes: Map<string, DrawnMs>
  readonly unlisten: () => void

  // When the hand last drew.
  drew_ms: number
}

type Segment = {
  readonly recorder: MediaRecorder
  readonly n: number
  readonly start_ms: number

  // Where in the loudness this recorder began, and when by the clock on the wall.
  readonly from: number
  readonly began_ms: number

  // Where in this recorder's loudness the hand first drew for its phrase, and what the phrase
  // had before then: only what was tapped and carried into it.
  hand_at: number | null
  before: readonly string[]
  slices: Blob[]
  sent: number
  spoken: boolean
  close: ({ readonly end_ms: number } & Drawn) | null
  stopped: boolean
  done: boolean
  dropped: boolean
}

type Run = {
  readonly id: string
  readonly mode: TalkMode
  readonly page: string
  readonly stream: MediaStream
  readonly format: string
  readonly levels: readonly number[]

  // Whether the microphone gives nothing, and whether the person has been told.
  readonly dead: () => boolean
  dead_said: boolean
  readonly release: () => void
  readonly gather: Gather
  readonly shapes: Map<string, DrawnMs>

  // Those of `shapes` that are there only because their drawing was tapped.
  readonly carried: Set<string>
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

function drawn_of(shapes: ReadonlyMap<string, DrawnMs>): Drawn {
  const ids = [...shapes.keys()].sort().slice(0, phrase_ids_max)
  return { ids, drawn_ms: ids.map((id) => shapes.get(id)!) }
}

const rested = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms))

const stroke_open = (record: TLRecord) =>
  record.typeName === 'shape' && record.type === 'draw' && !record.props.isComplete

export class TalkTake implements TakeShown {
  readonly ability = voice_ability()
  readonly phase = atom<TalkPhase>('talk phase', 'idle')
  readonly mode = atom<TalkMode>('talk mode', 'sketch')
  readonly hidden_phrases = atom<ReadonlySet<number>>('talk hidden phrases', new Set())
  readonly clock = atom('talk clock', { seconds: 0, level: 0 })

  // The take being recorded: its phrases so far and the shapes of the one being said.
  readonly now = atom<string | null>('talk now', null)
  readonly said = atom<readonly Said[]>('talk said', [])
  readonly pending = atom<readonly string[]>('talk pending', [])

  // The shapes of the drawing last tapped, given what is said until it is let go.
  readonly aimed = atom<readonly string[]>('talk aimed', [])

  // The stopped takes waiting to be sent, oldest first, and the board's word on every take
  // this page shows.
  readonly held = atom<readonly TalkHeld[]>('talk held', [])
  readonly views = atom<Readonly<Record<string, TakeView>>>('talk views', {})
  readonly trouble = atom('talk trouble', '')
  private run: Run | null = null
  private opening: Gather | null = null
  private readonly watching = new Set<string>()
  private readonly settling = new Set<string>()
  private timer = 0

  constructor(readonly session: string) {}

  private said_ms(run: Run): number {
    const live = run.live_since_ms === null ? 0 : performance.now() - run.live_since_ms
    return Math.min(take_seconds_max * 1000, Math.round(run.spoken_ms + live))
  }

  // Whether a press would start a take: none is running, and there is room to hold another.
  startable(mode: TalkMode = 'sketch'): boolean {
    return (
      this.phase.get() === 'idle' &&
      (mode === 'annotate' || this.held.get().length < takes_held_max)
    )
  }

  // The press is coming down on a control that starts a take: the microphone is asked for
  // now. `unprime` when that press is cancelled or leaves the control.
  prime = (): void => {
    if (this.startable() && this.ability === 'ready') microphone_prime()
  }

  unprime = (): void => {
    if (this.phase.get() === 'idle') microphone_unprime()
  }

  // Begins a take with the press: it is starting at once, and running when the microphone
  // has opened. Takes already waiting in the chat stay there.
  start(editor: Editor, mode: TalkMode = 'sketch'): void {
    if (this.phase.get() !== 'idle') return

    if (!this.startable(mode)) {
      this.trouble.set(`${takes_held_max} takes are waiting in the chat. Send them first.`)
      return
    }

    if (this.ability !== 'ready') {
      this.trouble.set(
        this.ability === 'insecure'
          ? 'Talking needs a secure link. Open this board over https, or on the computer.'
          : 'This browser cannot record.',
      )
      return
    }

    const format = formats.find((type) => MediaRecorder.isTypeSupported(type))
    assert(format !== undefined, 'a page that can record has a format')
    const gather = this.gather(editor, mode)
    this.opening = gather
    this.mode.set(mode)
    this.hidden_phrases.set(new Set())
    this.said.set([])
    this.pending.set([])
    this.aimed.set([])
    this.now.set(null)
    this.clock.set({ seconds: 0, level: 0 })
    this.trouble.set('')
    this.phase.set('starting')
    microphone_taken().then(
      (held) => {
        // Stopped, or the page left, before the microphone opened: it is closed again.
        if (this.opening !== gather) {
          for (const track of held.stream.getTracks()) track.stop()

          return held.session_back()
        }

        this.opening = null
        this.begin(editor, gather, held.stream, format, held.session_back, mode)
      },
      (error: unknown) => {
        if (!(error instanceof VoiceError)) throw error

        if (this.opening !== gather) return

        this.unopen()
        this.trouble.set(error.message)
      },
    )
  }

  // Folds a take that never began back to nothing.
  private unopen(): void {
    const gather = this.opening
    assert(gather !== null && this.run === null, 'only a take still starting is folded back')
    this.opening = null
    gather.unlisten()
    this.mode.set('sketch')
    this.hidden_phrases.set(new Set())
    this.pending.set([])
    this.aimed.set([])
    this.phase.set('idle')
  }

  // Notes the shapes made or changed on the page from the press on, while the take is
  // starting or running: paused, what is drawn is tied to nothing. Annotate takes gather
  // shapes only from ephemeral strokes (`aim`), never from permanent document ink.
  private gather(editor: Editor, mode: TalkMode): Gather {
    const page = editor.getCurrentPageId()
    const shapes = new Map<string, DrawnMs>()

    if (mode === 'annotate') return { page, shapes, unlisten: () => {}, drew_ms: 0 }
    const on_page = (record: TLRecord) =>
      record.typeName === 'shape' && editor.getAncestorPageId(record as TLShape) === page
    const gone = (id: string) => editor.store.get(id as TLShape['id']) === undefined
    const unlisten = editor.store.listen(
      ({ changes }) => {
        const phase = this.phase.get()
        const run = this.run?.gather === gather ? this.run : null
        const mine = this.opening === gather || run !== null

        if (!mine || (phase !== 'starting' && phase !== 'running')) return

        // A stroke still under way when its phrase ended goes on being that phrase's.
        const changed = Object.values(changes.updated).filter(
          ([from, to]) => shapes.has(to.id) || !stroke_open(from),
        )
        const touched = [...Object.values(changes.added), ...changed.map(([, to]) => to)]

        // What is drawn while the microphone opens is drawn as the take's clock starts.
        const ms = run === null ? 0 : this.said_ms(run)

        for (const { id } of touched.filter(on_page)) {
          shapes.set(id, [shapes.get(id)?.[0] ?? ms, ms])
          run?.carried.delete(id)
        }

        for (const record of Object.values(changes.removed)) {
          shapes.delete(record.id)
          run?.carried.delete(record.id)
        }

        // Something new drawn takes the words back from the drawing tapped. The phrase being
        // said keeps it, beside what is new.
        if (Object.values(changes.added).some(on_page) || this.aimed.get().some(gone)) {
          this.aimed.set([])
          run?.carried.clear()
        }

        gather.drew_ms = performance.now()
        this.pending.set(drawn_of(shapes).ids)
      },
      { source: 'user', scope: 'document' },
    )
    const gather: Gather = { page, shapes, unlisten, drew_ms: 0 }
    return gather
  }

  private begin(
    editor: Editor,
    gather: Gather,
    stream: MediaStream,
    format: string,
    session_back: () => void,
    mode: TalkMode,
  ): void {
    const live = () => this.phase.get() === 'running'
    const heard = meter(stream, live)
    const release = () => {
      heard.stop()

      for (const track of stream.getTracks()) track.stop()

      session_back()
    }
    const run: Run = {
      id: crypto.randomUUID(),
      mode,
      page: gather.page,
      stream,
      format,
      levels: heard.levels,
      dead: heard.dead,
      dead_said: false,
      release,
      gather,
      shapes: gather.shapes,
      carried: new Set(),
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
    this.now.set(run.id)
    this.phase.set('running')
    this.segment_start(run)
    this.timer = window.setInterval(() => this.tick(editor, run), tick_ms)

    for (const track of stream.getTracks()) track.addEventListener('ended', this.stop)

    document.addEventListener('visibilitychange', this.hidden)
    window.addEventListener('pagehide', this.stop)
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
      hand_at: null,
      before: [],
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
    this.carry(run)
  }

  // The drawing tapped is the coming phrase's too, from its start.
  private carry(run: Run): void {
    const ms = this.said_ms(run)

    for (const id of this.aimed.get()) {
      if (run.shapes.has(id)) continue

      run.shapes.set(id, [ms, ms])
      run.carried.add(id)
    }

    this.pending.set(drawn_of(run.shapes).ids)
  }

  // A drawing tapped while the take runs: what is said from now on is its, and the phrase being
  // said lets go of the one tapped before. None lets go. Also records an aim made while the
  // microphone is still opening, so the first phrase starts with it.
  aim = (ids: readonly string[]): void => {
    const capped = ids.slice(0, phrase_ids_max)
    const run = this.run

    if (run === null) {
      if (this.opening !== null) {
        this.aimed.set(capped)
        this.pending.set(capped)
      }

      return
    }

    for (const id of run.carried) run.shapes.delete(id)

    run.carried.clear()
    this.aimed.set(capped)

    if (run.mode === 'annotate' && capped.length > 0) run.gather.drew_ms = performance.now()

    if (this.phase.get() === 'running') return this.carry(run)

    this.pending.set(drawn_of(run.shapes).ids)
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

    const dead = run.dead()

    if (dead && !run.dead_said) this.trouble.set(dead_text)

    run.dead_said = dead
    const levels = this.heard(run, segment)
    const rested = (performance.now() - run.gather.drew_ms) / 1000
    const drawn = run.shapes.size === run.carried.size ? null : rested

    if (drawn === null) segment.before = [...run.shapes.keys()]
    else segment.hand_at ??= levels.length

    if (segment.hand_at !== null && lead_parted(levels, levels_per_second, segment.hand_at)) {
      this.segment_end(run, true, segment.before)
      return this.segment_start(run)
    }

    const active_stroke = editor.isIn('draw.drawing') || editor.isIn('comment_lasso.stroking')
    const hand_rest = run.mode === 'annotate' && run.shapes.size > 0 ? rested : drawn
    const cut = phrase_cut(levels, levels_per_second, active_stroke ? 0 : hand_rest)

    if (cut === 'go') {
      // The first word sends what the recorder holds, without waiting for its next second.
      const spoken = phrase_spoken(levels, levels_per_second)

      if (!segment.spoken && spoken) this.flush(run, segment)

      return
    }

    this.segment_end(run, cut !== 'quiet')
    this.segment_start(run)
  }

  // Ends the recorder in hand. What it heard is a phrase, or was only quiet and is let go.
  // Parted from what the hand has begun, the phrase keeps only `before` of what is drawn, and
  // the rest goes on to the next.
  private segment_end(run: Run, phrase: boolean, before: readonly string[] | null = null): void {
    const segment = run.segment
    assert(segment !== null, 'a recorder is in hand')
    run.segment = null

    if (phrase) {
      const end_ms = Math.max(this.said_ms(run), segment.start_ms)
      const { n, start_ms } = segment
      const kept = [...run.shapes].filter(([id]) => before === null || before.includes(id))
      segment.close = { end_ms, ...drawn_of(new Map(kept)) }
      segment.spoken = true
      this.said.set([...this.said.get(), { n, start_ms, ...segment.close }])

      for (const [id] of kept) run.shapes.delete(id)

      run.carried.clear()

      if (run.mode === 'annotate') this.aimed.set([])

      this.pending.set(drawn_of(run.shapes).ids)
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

    segment.spoken ||= phrase_spoken(this.heard(run, segment), levels_per_second)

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
      ...(segment.close ?? {
        end_ms: Math.max(this.said_ms(run), segment.start_ms),
        ...drawn_of(run.shapes),
      }),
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
      this.trouble.set('The computer is not keeping up. The take ended with what it has.')
      return
    }

    run.queued += 1
    run.queue = run.queue.then(async () => {
      const body = run.failed ? null : await build()
      const refusal = body === null ? null : await take_post(this.session, body)
      run.queued -= 1

      // The board has the take from its first piece: its words are read from then on.
      const shown =
        this.run === run ||
        this.settling.has(run.id) ||
        this.held.get().some((held) => held.id === run.id)

      if (refusal === null && shown && !this.watching.has(run.id)) void this.watch(run.id)

      if (refusal === null || run.failed) return

      run.failed = true
      this.trouble.set(refusal)
    })
  }

  // A recorder ended by hand heard a phrase if its sound has begun to go to the board, or
  // if something was said.
  private ended_phrase(run: Run, segment: Segment): boolean {
    return segment.sent > 0 || phrase_spoken(this.heard(run, segment), levels_per_second)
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

    if (this.opening !== null) return this.unopen()

    if (run === null) return

    this.run = null
    window.clearInterval(this.timer)
    run.gather.unlisten()
    document.removeEventListener('visibilitychange', this.hidden)
    window.removeEventListener('pagehide', this.stop)

    for (const track of run.stream.getTracks()) track.removeEventListener('ended', this.stop)

    if (run.segment !== null) {
      this.segment_end(run, this.ended_phrase(run, run.segment))
    }

    for (const id of run.carried) run.shapes.delete(id)

    const length_ms = this.said_ms(run)
    run.spoken_ms = length_ms
    run.live_since_ms = null
    const start_ms = run.window_start_ms
    const drawn = { n: run.n, start_ms, end_ms: length_ms, ...drawn_of(run.shapes) }
    const tail = run.mode === 'sketch' && drawn.ids.length > 0 ? drawn : null
    assert(length_ms >= start_ms, 'a take is as long as its phrases')

    const said = tail === null ? this.said.get() : [...this.said.get(), tail]
    run.release()
    this.phase.set('idle')
    this.mode.set('sketch')
    this.hidden_phrases.set(new Set())
    this.now.set(null)
    this.said.set([])
    this.pending.set([])
    this.aimed.set([])
    this.clock.set({ seconds: length_ms / 1000, level: 0 })

    if (said.length === 0) return this.forget([run.id])

    if (run.mode === 'annotate') {
      this.settling.add(run.id)
      run.ending = { length_ms, tail: null }
      return this.finish(run)
    }

    assert(this.held.get().length < takes_held_max, 'a take starts only with room to hold it')
    run.ending = { length_ms, tail }
    this.finish(run)
    this.held.set([...this.held.get(), { id: run.id, length_ms, said }])
  }

  // Hides a committed annotate phrase from live threads as its comment marker appears.
  annotate_hide(n: number): void {
    const prev = this.hidden_phrases.get()

    if (prev.has(n)) return

    const next = new Set(prev)
    next.add(n)
    this.hidden_phrases.set(next)
  }

  // Discards a finished temporary annotate take once all its phrases have settled into comments.
  annotate_done(id: string): void {
    this.settling.delete(id)
    this.forget([id])
    void take_post(this.session, { take: id, discard: true })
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
      const { n, ...drawn } = tail
      this.enqueue(run, async () => ({ ...piece, phrase: n, ...drawn }))
    }

    this.enqueue(run, async () => ({ take: run.id, length_ms }))
  }

  // Throws one held take away: the board lets go of it and of any sound still waiting.
  discard = (id: string): void => {
    if (!this.held.get().some((held) => held.id === id)) return

    this.forget([id])
    void take_post(this.session, { take: id, discard: true })
  }

  // Held takes have gone to the agent: the board keeps them, and this page lets them go.
  sent = (ids: readonly string[]): void => this.forget(ids)

  private forget(ids: readonly string[]): void {
    for (const id of ids) this.watching.delete(id)

    this.held.set(this.held.get().filter((held) => !ids.includes(held.id)))
    this.views.set(
      Object.fromEntries(Object.entries(this.views.get()).filter(([id]) => !ids.includes(id))),
    )
  }

  // The take being recorded, as the board has it so far.
  view_now(): TakeView | null {
    const id = this.now.get()
    return id === null ? null : (this.views.get()[id] ?? null)
  }

  dispose(): void {
    this.stop()
    microphone_unprime()
    this.watching.clear()
    this.settling.clear()
  }

  // Reads a take from the board as its words come, for as long as this page shows it and
  // any phrase is still to be settled: the one being recorded, and each one held.
  private async watch(id: string): Promise<void> {
    this.watching.add(id)
    let rev = -1

    while (this.watching.has(id)) {
      const view = await take_view(this.session, id, rev)

      if (!this.watching.has(id)) return

      if (view === null) {
        await rested(view_retry_ms)
        continue
      }

      rev = view.rev
      this.views.set({ ...this.views.get(), [id]: view })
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

  return 'Lost the computer. The take ended with what it had heard.'
}

// The take as the board has it, held by the board until it differs from `rev`. Null when
// the board cannot be asked or does not have the take yet.
export async function take_view(
  session: string,
  id: string,
  rev: number,
): Promise<TakeView | null> {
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
