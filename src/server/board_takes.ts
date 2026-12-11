// The takes one board keeps (`shared/take.ts`): a bounded number of them, newest kept, each
// with its phrases, their words and their shapes. A piece from the page is on disk before
// the page is told it was kept, and a piece that does not fit where its take has got to is
// refused with nothing changed.
//
// Sound is kept only to be heard. A phrase's pieces are kept while a listener is hearing, and
// let go the moment its words are kept. With nobody hearing, a phrase keeps its time and its
// shapes and no sound: it is settled unheard, and a listener that comes later hears what is
// said from then on. Sound waiting to be heard is bounded; past the bound the oldest waiting
// phrase is settled unheard.
//
// The words so far of a phrase still being said are not durable: they are the listener's
// passing guess, shown and replaced. A restart loses them and nothing else.

import { assert } from '../shared/assert'
import { chat_waiters_max } from '../shared/constants'
import { voice_container, type VoiceType } from '../shared/chat_voice'
import {
  hearer_fresh_ms,
  phrase_bytes_max,
  phrase_states,
  phrase_words,
  piece_valid,
  take_backlog_bytes_max,
  take_bytes_max,
  take_id_pattern,
  take_phrases_max,
  take_seconds_max,
  take_view_valid,
  take_live_quiet_ms,
  takes_kept_max,
  type Phrase,
  type Piece,
  type TakeNow,
  type TakeView,
} from '../shared/take'
import type { Time } from '../shared/time'
import { envelope_decode, envelope_encode, StorageError, type Disk } from './storage'

const file = 'takes.state'

// Eight takes at their largest, and the sound waiting to be heard as base64.
export const takes_file_bytes_max = 8 * 1024 * 1024

type Kept = Omit<Phrase, 'interim'> & {
  // The container the recorder wrote, told by the first piece's first bytes.
  readonly type?: VoiceType

  // The pieces kept to be heard, as they came. Empty once heard, or when nobody was hearing.
  readonly audio: readonly string[]

  // How many pieces came, how many bytes of sound in all, and the last piece's length as it
  // was sent, by which the same piece sent again is known.
  readonly pieces: number
  readonly bytes: number
  readonly last: number
  readonly deaf: boolean
}
type TakeKept = {
  readonly id: string
  readonly page: string
  readonly length_ms: number
  readonly stopped: boolean
  readonly phrases: readonly Kept[]
}

export type PieceOutcome = 'kept' | 'invalid' | 'gone' | 'stopped' | 'order' | 'full'

// Something for a listener to hear: a phrase's sound so far, and whether that is all of it.
export type Hearing = {
  readonly take: string
  readonly phrase: number
  readonly pieces: number
  readonly whole: boolean
  readonly type: VoiceType
  readonly bytes: Uint8Array<ArrayBuffer>
}

// What an agent is given of a take a person sent: the phrases in order, each with its words
// where they were heard, and the shapes drawn with it and when.
export type TakeRead = {
  readonly id: string
  readonly page: string
  readonly seconds: number
  readonly phrases: readonly Omit<Phrase, 'state' | 'interim'>[]
}

const key = (take: string, phrase: number) => `${take}/${phrase}`
const kept_bytes = (phrase: Kept) => phrase.audio.reduce((sum, piece) => sum + piece.length, 0)
const quiet = ({ type: _t, audio: _a, pieces: _p, bytes: _b, last: _l, deaf: _d, ...p }: Kept) =>
  p
const take_json_bytes = (take: TakeKept) => JSON.stringify(take.phrases.map(quiet)).length

// The take with this piece in its place, or why it has none. A piece begins the next phrase
// or goes on with the one being said; the piece just kept, sent again, is kept already.
function piece_placed(take: TakeKept, p: Piece, bytes: Uint8Array, hearing: boolean) {
  assert(take.id === p.take, 'a piece is placed in its own take')
  const last = take.phrases.at(-1)
  const open = last?.state === 'open'

  if (take.stopped) return 'stopped'

  if (p.page !== take.page) return 'invalid'

  const again = last && p.phrase === last.n && p.piece === last.pieces - 1
  assert(!again || last !== undefined, 'only a piece that came is sent again')

  if (again && p.audio.length === last!.last && p.closed === !open) return 'kept'

  const begins = p.phrase === (last?.n ?? 0) + 1 && !open && p.piece === 0
  const goes_on = open && p.phrase === last!.n && p.piece === last!.pieces

  if (!begins && !goes_on) return 'order'

  const from_ms = begins ? (last?.end_ms ?? 0) : last!.start_ms

  if (begins ? p.start_ms < from_ms : p.start_ms !== from_ms || p.end_ms < last!.end_ms) {
    return 'order'
  }

  const phrase = phrase_grown(begins ? null : last!, p, bytes, hearing)

  if (typeof phrase === 'string') return phrase

  const phrases = begins ? [...take.phrases, phrase] : [...take.phrases.slice(0, -1), phrase]
  return { ...take, length_ms: Math.max(take.length_ms, p.end_ms), phrases }
}

// A phrase with one more piece. Sound is kept from a phrase's first piece or not at all: the
// first holds what makes the rest a recording.
function phrase_grown(prior: Kept | null, p: Piece, bytes: Uint8Array, hearing: boolean) {
  assert(prior === null || prior.state === 'open', 'only a phrase being said grows')
  const first = prior === null || prior.bytes === 0
  const type = first && bytes.length > 0 ? voice_container(bytes) : prior?.type

  if (bytes.length > 0 && (type === null || type === undefined || (first && p.piece !== 0))) {
    return 'invalid'
  }

  const total = (prior?.bytes ?? 0) + bytes.length

  if (total > phrase_bytes_max) return 'full'

  const deaf = prior === null ? !hearing : prior.deaf
  const before = prior?.audio ?? []
  const audio = deaf || bytes.length === 0 ? before : [...before, p.audio]
  const waiting = audio.length > 0 ? 'closed' : total > 0 ? 'unheard' : 'silent'
  const grown: Kept = {
    n: p.phrase,
    start_ms: p.start_ms,
    end_ms: p.end_ms,
    ids: [...p.ids],
    ...(p.drawn_ms && { drawn_ms: p.drawn_ms }),
    state: p.closed ? waiting : 'open',
    ...(type && { type }),
    audio,
    pieces: p.piece + 1,
    bytes: total,
    last: p.audio.length,
    deaf,
  }
  assert(grown.audio.length <= grown.pieces, 'no more sound is kept than came')
  return grown
}

// The takes with no more sound waiting than the board keeps: the oldest waiting phrases are
// settled unheard, and one still being said goes on without its sound.
function backlog_trimmed(takes: readonly TakeKept[]): TakeKept[] {
  let over = takes.flatMap((t) => t.phrases).reduce((sum, p) => sum + kept_bytes(p), 0)
  over -= Math.ceil(take_backlog_bytes_max / 3) * 4
  assert(takes.length <= takes_kept_max + 1, 'the takes are bounded')
  const trimmed = takes.map((take) => {
    const phrases = take.phrases.map((phrase): Kept => {
      if (over <= 0 || phrase.audio.length === 0) return phrase

      over -= kept_bytes(phrase)
      const state = phrase.state === 'closed' ? 'unheard' : phrase.state
      return { ...phrase, audio: [], deaf: true, state }
    })
    return { ...take, phrases }
  })
  assert(over <= 0, 'the sound still waiting fits its bound')
  return trimmed
}

function kept_valid(value: unknown): value is Kept {
  const p = value as Partial<Kept> | null
  assert(phrase_states.length === 5, 'a phrase stands in one of five places')

  if (p === null || typeof p !== 'object' || !Array.isArray(p.audio)) return false

  assert(Array.isArray(p.audio), 'kept sound is listed')
  return (
    p.audio.every((piece) => typeof piece === 'string') &&
    (p.audio.length === 0 || p.state === 'open' || p.state === 'closed') &&
    (p.audio.length === 0 || p.type !== undefined) &&
    Number.isSafeInteger(p.pieces) &&
    Number.isSafeInteger(p.bytes) &&
    Number.isSafeInteger(p.last) &&
    typeof p.deaf === 'boolean'
  )
}

// What was saved, checked whole. A file that cannot be trusted stops the takes, not the board.
function takes_read(bytes: Uint8Array | null): TakeKept[] {
  if (bytes === null) return []

  if (bytes.length > takes_file_bytes_max) throw new StorageError('Oversized takes file.')

  const decoded = envelope_decode(bytes, 'takes')

  if (!decoded.ok) throw new StorageError('Damaged takes file.')

  let saved: unknown

  try {
    saved = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(decoded.envelope.payload))
  } catch {
    throw new StorageError('Takes file is not JSON.')
  }

  const takes = (saved as { takes?: unknown } | null)?.takes

  if (!Array.isArray(takes) || takes.length > takes_kept_max) {
    throw new StorageError('Takes file lists no takes.')
  }

  const sound = takes.every(
    (take: TakeKept) =>
      take_view_valid({ ...take, phrases: take.phrases?.map?.(quiet), hearing: false, rev: 0 }) &&
      take.phrases.every(kept_valid),
  )

  if (!sound) throw new StorageError('Takes file holds a take that is not one.')

  assert(new Set(takes.map((take: TakeKept) => take.id)).size === takes.length, 'each take once')
  return takes as TakeKept[]
}

export class BoardTakes {
  // Read from disk the first time a take is asked about: most boards never hold one.
  private takes: readonly TakeKept[] | null = null

  // Not durable: the listener's words so far for phrases still waiting, how much of each it
  // has heard, which it was given as whole, when it last asked, and who is waiting to be told
  // of a change.
  private readonly interim = new Map<string, string>()
  private readonly heard_pieces = new Map<string, number>()
  private readonly given_whole = new Set<string>()
  private hearer_seen_ms = Number.NEGATIVE_INFINITY
  private readonly watchers = new Set<() => void>()

  // Not durable: when each take's page last sent a piece. After a restart no take is being
  // recorded until its page sends again.
  private readonly pieced_ms = new Map<string, number>()
  private rev: number

  constructor(
    private readonly disk: Disk,
    private readonly time: Time,
  ) {
    // Counted from the clock, so a page that waited through a restart sees a change.
    this.rev = Math.max(0, Math.floor(time.now_ms()))
    assert(Number.isSafeInteger(this.rev), 'changes are counted exactly')
  }

  private load(): readonly TakeKept[] {
    this.takes ??= takes_read(this.disk.read(file))
    assert(this.takes.length <= takes_kept_max, 'a board keeps a few takes')
    assert(this.takes.every((take) => take_id_pattern.test(take.id)), 'a take has its id')
    return this.takes
  }

  // On disk first, then in hand, then told: a failed write changes nothing here.
  private commit(next: readonly TakeKept[]): void {
    assert(next.length <= takes_kept_max, 'a board keeps a few takes')
    const payload = new TextEncoder().encode(JSON.stringify({ takes: next }))
    assert(payload.length <= takes_file_bytes_max - 1024, 'the takes fit their file')
    this.disk.write_atomic(file, envelope_encode({ kind: 'takes', label: '-', payload }))
    this.takes = next
    const waiting = new Set(
      next.flatMap((take) =>
        take.phrases.flatMap((p) => (p.audio.length > 0 ? [key(take.id, p.n)] : [])),
      ),
    )

    for (const kept of [this.interim, this.heard_pieces, this.given_whole]) {
      for (const name of [...kept.keys()]) if (!waiting.has(name)) kept.delete(name)
    }

    for (const id of [...this.pieced_ms.keys()]) {
      if (!next.some((take) => take.id === id)) this.pieced_ms.delete(id)
    }

    this.changed()
  }

  private hearing(): boolean {
    const since_ms = this.time.now_ms() - this.hearer_seen_ms
    assert(hearer_fresh_ms > 0, 'a listener is fresh for a while')
    assert(!Number.isNaN(since_ms), 'the clock reads a time')
    return since_ms <= hearer_fresh_ms
  }

  piece(value: unknown): PieceOutcome {
    if (!piece_valid(value)) return 'invalid'

    const bytes = Buffer.from(value.audio, 'base64')

    if (bytes.toString('base64') !== value.audio) return 'invalid'

    const takes = this.load()
    const at = takes.findIndex((take) => take.id === value.take)
    const begun = value.phrase === 1 && value.piece === 0

    if (at < 0 && !begun) return 'gone'

    const fresh = { id: value.take, page: value.page, length_ms: 0, stopped: false, phrases: [] }
    const placed = piece_placed(takes[at] ?? fresh, value, bytes, this.hearing())

    if (typeof placed === 'string') return placed

    if (placed.phrases.length > take_phrases_max || take_json_bytes(placed) > take_bytes_max) {
      return 'full'
    }

    // A new take takes the place of the oldest when the board holds as many as it keeps.
    const others = at < 0 ? takes.slice(-(takes_kept_max - 1)) : takes
    const next = at < 0 ? [...others, placed] : takes.map((take, i) => (i === at ? placed : take))
    assert(next.filter((take) => take.id === value.take).length === 1, 'the take is kept once')
    this.pieced_ms.set(value.take, this.time.now_ms())
    this.commit(backlog_trimmed(next))
    return 'kept'
  }

  // Ends a take where it has got to. A phrase still open is closed as it stands.
  stop(id: string, length_ms: number): 'kept' | 'gone' | 'invalid' {
    assert(typeof id === 'string', 'a take is named')
    const limit_ms = take_seconds_max * 1000

    if (!take_id_pattern.test(id) || !Number.isSafeInteger(length_ms)) return 'invalid'

    if (length_ms < 0 || length_ms > limit_ms) return 'invalid'

    const takes = this.load()
    const take = takes.find((candidate) => candidate.id === id)

    if (take === undefined) return 'gone'

    if (take.stopped) return 'kept'

    const phrases = take.phrases.map((phrase): Kept => {
      if (phrase.state !== 'open') return phrase

      const state = phrase.audio.length > 0 ? 'closed' : phrase.bytes > 0 ? 'unheard' : 'silent'
      return { ...phrase, state }
    })
    const length = Math.max(take.length_ms, length_ms)
    const stopped = { ...take, phrases, stopped: true, length_ms: length }
    assert(stopped.phrases.every((phrase) => phrase.state !== 'open'), 'a stopped take is said')
    this.commit(takes.map((candidate) => (candidate.id === id ? stopped : candidate)))
    return 'kept'
  }

  // Lets a take go, with its sound: the person threw the draft away.
  drop(id: string): 'kept' | 'invalid' {
    assert(typeof id === 'string', 'a take is named')

    if (!take_id_pattern.test(id)) return 'invalid'

    const takes = this.load()
    const rest = takes.filter((take) => take.id !== id)
    assert(rest.length >= takes.length - 1, 'one take is let go')

    if (rest.length < takes.length) this.commit(rest)

    return 'kept'
  }

  view(id: string): TakeView | null {
    const take = this.load().find((candidate) => candidate.id === id)

    if (take === undefined) return null

    const phrases = take.phrases.map((phrase) => {
      const interim = this.interim.get(key(take.id, phrase.n))
      return { ...quiet(phrase), ...(interim !== undefined && { interim }) }
    })
    const { page, length_ms, stopped } = take
    const view = { id, page, length_ms, stopped, hearing: this.hearing(), rev: this.rev, phrases }
    assert(take_view_valid(view), 'the board serves only what a page accepts')
    assert(view.phrases.length === take.phrases.length, 'every phrase is shown')
    return view
  }

  // What was said in a take, once it has stopped and every phrase is settled: the words of
  // those heard, in order. Null while it is still said or heard, and once it is gone.
  said(id: string): string | null {
    const take = this.load().find((candidate) => candidate.id === id)

    if (take === undefined || !take.stopped) return null

    if (take.phrases.some((p) => p.state === 'open' || p.state === 'closed')) return null

    const worded = take.phrases.every((p) => p.state !== 'heard' || p.text !== undefined)
    assert(worded, 'a phrase heard has its words')
    return take.phrases.flatMap((p) => (p.text === undefined ? [] : [p.text])).join(' ')
  }

  // The take a page is recording, as it stands: the newest not stopped whose page has sent a
  // piece lately (`take_live_quiet_ms`).
  now(): TakeNow {
    const now_ms = this.time.now_ms()
    const recording = this.load().filter((take) => {
      const since_ms = now_ms - (this.pieced_ms.get(take.id) ?? Number.NEGATIVE_INFINITY)
      return !take.stopped && since_ms <= take_live_quiet_ms
    })
    const newest = recording.at(-1)
    const take = newest === undefined ? null : this.view(newest.id)
    assert(take === null || !take.stopped, 'a take being recorded has not stopped')
    assert(this.pieced_ms.size <= takes_kept_max, 'only kept takes are timed')
    return { rev: this.rev, take }
  }

  read(id: string): TakeRead | null {
    const take = this.load().find((candidate) => candidate.id === id)

    if (take === undefined) return null

    const phrases = take.phrases.map(({ n, start_ms, end_ms, ids, drawn_ms, text }) => ({
      n,
      start_ms,
      end_ms,
      ids,
      ...(drawn_ms && { drawn_ms }),
      ...(text !== undefined && { text }),
    }))
    assert(phrases.every((phrase, index) => phrase.n === index + 1), 'phrases are in order')
    assert(take.length_ms >= 0, 'a take has a length')
    return { id, page: take.page, seconds: Math.round(take.length_ms / 100) / 10, phrases }
  }

  // The oldest phrase with something new to hear: one said and waiting whole, or the one
  // being said, as far as it has got since it was last heard. Asking is being here to hear.
  hear_next(): Hearing | null {
    this.hearer_seen_ms = this.time.now_ms()

    for (const take of this.load()) {
      for (const phrase of take.phrases) {
        const heard = this.heard_pieces.get(key(take.id, phrase.n)) ?? 0
        const whole = phrase.state === 'closed'

        if (phrase.audio.length === 0 || (!whole && phrase.audio.length <= heard)) continue

        assert(phrase.type !== undefined, 'kept sound is of a known kind')
        assert(phrase.state === 'open' || whole, 'only a waiting phrase keeps sound')
        const sound = phrase.audio.map((piece) => Buffer.from(piece, 'base64'))
        const bytes = new Uint8Array(Buffer.concat(sound))
        const pieces = phrase.audio.length

        if (whole) this.given_whole.add(key(take.id, phrase.n))

        return { take: take.id, phrase: phrase.n, pieces, whole, type: phrase.type, bytes }
      }
    }

    return null
  }

  // What the listener made of the sound it was given, and whether it was given that as whole.
  // The whole of a phrase settles it: its words are kept and its sound let go. Less than the
  // whole is the words so far, and so is all of the sound when it was given before the phrase
  // had ended: a listener may hear that quickly and the whole well. A page's last piece of a
  // phrase often carries no sound, so the sound so far can be all of it: with two listeners,
  // words for it can come after the other was given the whole, and only `whole` tells them
  // apart.
  heard(
    id: string,
    n: number,
    pieces: number,
    raw: string,
    whole: boolean,
  ): 'kept' | 'gone' | 'invalid' {
    assert(typeof raw === 'string', 'what was heard is text')
    assert(typeof whole === 'boolean', 'the listener says whether it heard the whole')

    if (!take_id_pattern.test(id) || !Number.isSafeInteger(n) || !Number.isSafeInteger(pieces)) {
      return 'invalid'
    }

    const takes = this.load()
    const take = takes.find((candidate) => candidate.id === id)
    const phrase = take?.phrases[n - 1]

    if (take === undefined || phrase === undefined) return 'gone'

    if (phrase.audio.length === 0 || pieces < 1 || pieces > phrase.audio.length) return 'kept'

    const words = phrase_words(raw)
    assert(phrase.state === 'open' || phrase.state === 'closed', 'a waiting phrase is heard')

    if (whole && this.given_whole.has(key(id, n)) && pieces === phrase.audio.length) {
      assert(phrase.state === 'closed', 'only a phrase that has ended is given as whole')
      const settled: Kept = {
        ...phrase,
        audio: [],
        state: words === null ? 'unheard' : 'heard',
        ...(words !== null && { text: words }),
      }
      const phrases = take.phrases.map((p) => (p.n === n ? settled : p))
      this.commit(takes.map((t) => (t.id === id ? { ...take, phrases } : t)))
      return 'kept'
    }

    this.heard_pieces.set(key(id, n), pieces)

    if (words !== null) this.interim.set(key(id, n), words)

    this.changed()
    return 'kept'
  }

  // Tells `wake`, once, when a take next changes or has something new to hear. Returns a way
  // to stop waiting, or null when as many are waiting as one board holds.
  watch(wake: () => void): (() => void) | null {
    assert(typeof wake === 'function', 'a watcher is told by a call')
    assert(this.watchers.size <= chat_waiters_max, 'watchers are bounded')

    if (this.watchers.size === chat_waiters_max) return null

    this.watchers.add(wake)
    return () => void this.watchers.delete(wake)
  }

  private changed(): void {
    assert(this.watchers.size <= chat_waiters_max, 'watchers are bounded')
    this.rev += 1
    const told = [...this.watchers]
    this.watchers.clear()

    for (const wake of told) wake()

    assert(Number.isSafeInteger(this.rev), 'changes are counted exactly')
  }
}
