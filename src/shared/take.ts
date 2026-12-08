// A take: a stretch of time on one page in which a person talks while they draw. It holds
// phrases, in order. A phrase is what was said between two pauses, with when it began and
// ended, its words once somebody has heard them, and the shapes made, changed or tapped on that
// page while it was the phrase being said. Time in a take is running time: it stands still while
// the take is paused, so phrases follow one another without a gap.
//
// The sound of a phrase leaves the page in pieces, a second or so each, as it is recorded.
// The board keeps them for the agent's own listener, which turns them into words: first the
// phrase as far as it has got, about once a second, and then the whole of it. The board
// itself hears nothing and calls no model.

import { assert } from './assert'
import { board_id_pattern } from './board_session'

export const take_seconds_max = 30 * 60
export const phrase_seconds_max = 20
export const take_phrases_max = 600
export const phrase_ids_max = 64
export const phrase_words_code_points_max = 600

// A second of speech is a few kilobytes; a recorder that ignores the asked bit rate, and the
// first piece with its container's header, are several times that.
export const piece_bytes_max = 96 * 1024
export const phrase_bytes_max = 640 * 1024
export const phrase_pieces_max = 48
export const piece_base64_max = Math.ceil(piece_bytes_max / 3) * 4

// One take's phrases, words and shape ids as JSON, without sound. A take that would outgrow
// it is full, and ends with what it holds.
export const take_bytes_max = 512 * 1024

// A board keeps its newest takes, and the sound of phrases nobody has heard yet up to this.
export const takes_kept_max = 8
export const take_backlog_bytes_max = 2 * 1024 * 1024

// A listener that asked for something to hear this lately is hearing now.
export const hearer_fresh_ms = 30_000

// Cutting. Loudness is measured from 0 to 1 (`voice_record.ts`). A sample is speech only
// inside a run of them over the level: a voice holds its sound, and a Pencil tapping the glass
// beside the microphones, a knock or a click is one sample or two and is never speech. A
// phrase opens at the first speech, ends at a pause after it or at its limit, and a recorder
// that has heard no speech for a while starts over, so a phrase never opens with a long
// silence. The shortest word that counts is as long as the shortest run.
//
// A phrase is something said together with what was drawn for it, so it ends when the voice
// and the hand have both rested. People fall quiet while they draw, lift the pen between the
// strokes of one thing, and stop for breath before they begin: with nothing drawn yet the
// voice may rest for longer. The hand's rest is shorter than the voice's, for a scribble is
// seen to be done soon after the pen lifts. A long phrase ends at the next rest of the voice,
// whatever the hand is doing, rather than at the limit in the middle of a word.
export const speech_level_min = 0.2
export const speech_run_seconds_min = 0.15
export const pause_seconds = 0.9
export const hand_rest_seconds = 0.6
export const pause_undrawn_seconds = 2
export const phrase_seconds_long = 12
export const quiet_restart_seconds = 6

// Words said before the hand comes in lead into what it draws when they began only a moment
// before it, as "this one here" does. Said for longer with nothing drawn, they were said apart
// from it, and are a phrase of their own: the phrase is parted at the first gap between words
// after the hand came in, or a second after it, so no word is cut, and the drawing begins the
// next phrase.
export const lead_in_seconds = 3
export const lead_wait_seconds = 1

// A page holds this many stopped takes to send together. The board keeps more than these
// and the one being recorded, so it never lets go of a take a page still holds unsent.
export const takes_held_max = 4

export const take_id_pattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/
const shape_id_pattern = /^shape:[\w.-]{1,128}$/
export const page_id_pattern = /^page:[\w.-]{1,128}$/
const controls = /[\x00-\x1f\x7f\ud800-\udfff]+/gu

// Where a phrase stands: being said; said and waiting to be heard; heard, with its words;
// said with nobody to hear it; or nothing said at all, only drawn.
export const phrase_states = ['open', 'closed', 'heard', 'unheard', 'silent'] as const
export type PhraseState = (typeof phrase_states)[number]

// When a shape was drawn, by the take's clock: from its first change to its last.
export type DrawnMs = readonly [number, number]

export type Phrase = {
  readonly n: number
  readonly start_ms: number
  readonly end_ms: number
  readonly ids: readonly string[]

  // One for each id, in the same order. A take from before these were kept has none.
  readonly drawn_ms?: readonly DrawnMs[]
  readonly state: PhraseState
  readonly text?: string

  // The words so far, while the phrase is still being said or its whole is being heard.
  readonly interim?: string
}

// What a page is shown of a take. `rev` changes whenever anything shown does.
export type TakeView = {
  readonly id: string
  readonly page: string
  readonly length_ms: number
  readonly stopped: boolean
  readonly hearing: boolean
  readonly rev: number
  readonly phrases: readonly Phrase[]
}

// One piece from the page. Every piece says the whole of what the page knows of its phrase
// so far, so the newest is always enough: when it began and has got to, and its shapes.
export type Piece = {
  readonly take: string
  readonly page: string
  readonly phrase: number
  readonly piece: number
  readonly start_ms: number
  readonly end_ms: number
  readonly ids: readonly string[]
  readonly drawn_ms?: readonly DrawnMs[]
  readonly closed: boolean
  readonly audio: string
}

// What the cutting rule says of the sound heard since the recorder last started.
export type Cut = 'go' | 'pause' | 'limit' | 'quiet'

// Which samples are speech: those in a run over the level at least as long as the shortest.
export function speech_of(levels: readonly number[], per_second: number): boolean[] {
  assert(Number.isInteger(per_second) && per_second > 0, 'loudness is sampled at a known rate')
  assert(levels.every((level) => level >= 0 && level <= 1), 'loudness is from 0 to 1')
  const run_min = Math.max(1, Math.round(speech_run_seconds_min * per_second))
  const speech = levels.map(() => false)
  let begun = 0

  for (let index = 0; index <= levels.length; index += 1) {
    if (index < levels.length && levels[index]! >= speech_level_min) continue

    if (index - begun >= run_min) speech.fill(true, begun, index)

    begun = index + 1
  }

  return speech
}

// `hand` is how many seconds ago the hand last drew for the phrase being said: none while the
// pen is down, and null when nothing has been drawn for it.
export function phrase_cut(
  levels: readonly number[],
  per_second: number,
  hand: number | null,
): Cut {
  const speech = speech_of(levels, per_second)
  const last = speech.lastIndexOf(true)
  const quiet = levels.length - 1 - last
  assert(quiet >= 0 && quiet <= levels.length, 'the quiet since the last word is of this sound')
  assert(speech.length === levels.length, 'every sample is speech or it is not')

  if (last < 0) return levels.length >= quiet_restart_seconds * per_second ? 'quiet' : 'go'

  if (levels.length >= phrase_seconds_max * per_second) return 'limit'

  const long = levels.length >= phrase_seconds_long * per_second

  if (!long && hand !== null && hand < hand_rest_seconds) return 'go'

  const pause = long || hand !== null ? pause_seconds : pause_undrawn_seconds
  return quiet >= pause * per_second ? 'pause' : 'go'
}

// Whether the phrase being said is parted from what the hand began to draw `hand_at` samples
// into it: its words began long before that, and now falls between words, or the hand has been
// in for a while.
export function lead_parted(
  levels: readonly number[],
  per_second: number,
  hand_at: number,
): boolean {
  assert(hand_at >= 0 && hand_at <= levels.length, 'the hand came in during this sound')
  const first = speech_of(levels, per_second).indexOf(true)

  if (first < 0 || hand_at - first < lead_in_seconds * per_second) return false

  const waited = levels.length - hand_at >= lead_wait_seconds * per_second
  return waited || (levels.at(-1) ?? 0) < speech_level_min
}

// Whether anything has been said since the recorder last started: sound is sent from then,
// and a recorder ended by hand, at a pause or the stop, has heard a phrase.
export const phrase_spoken = (levels: readonly number[], per_second: number) =>
  speech_of(levels, per_second).includes(true)

// What a transcriber printed, as a phrase keeps it: one line, bounded. Null for nothing.
export function phrase_words(raw: string): string | null {
  assert(typeof raw === 'string', 'what was heard is text')
  const plain = raw.replace(controls, ' ').replace(/\s+/gu, ' ').trim()
  const words = [...plain].slice(0, phrase_words_code_points_max).join('').trim()
  assert([...words].length <= phrase_words_code_points_max, 'a phrase is bounded')
  return words === '' ? null : words
}

const whole = (value: unknown, min: number, max: number): value is number =>
  Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max

export function ids_valid(ids: unknown): ids is string[] {
  if (!Array.isArray(ids) || ids.length > phrase_ids_max) return false

  assert(ids.length <= phrase_ids_max, 'a phrase names a bounded number of shapes')
  assert(shape_id_pattern.test('shape:a'), 'a shape id is a shape id')
  return ids.every(
    (id, index) =>
      typeof id === 'string' && shape_id_pattern.test(id) && (index === 0 || ids[index - 1] < id),
  )
}

const take_ms_max = take_seconds_max * 1000

// A page left open from before strokes had times sends none.
function drawn_valid(drawn: unknown, ids: unknown): boolean {
  assert(take_ms_max > 0, 'a take has a length')

  if (drawn === undefined) return true

  if (!Array.isArray(drawn) || !Array.isArray(ids) || drawn.length !== ids.length) return false

  assert(drawn.length === ids.length, 'each shape has its own times')
  return drawn.every(
    (ms) =>
      Array.isArray(ms) &&
      ms.length === 2 &&
      whole(ms[0], 0, take_ms_max) &&
      whole(ms[1], ms[0], take_ms_max),
  )
}

export function piece_valid(value: unknown): value is Piece {
  const p = value as Partial<Piece> | null
  assert(value !== undefined, 'a piece to check is given')
  assert(piece_base64_max % 4 === 0, 'base64 is whole in fours')

  if (p === null || typeof p !== 'object') return false

  if (Object.keys(p).length !== (p.drawn_ms === undefined ? 9 : 10)) return false

  return (
    typeof p.take === 'string' &&
    take_id_pattern.test(p.take) &&
    typeof p.page === 'string' &&
    page_id_pattern.test(p.page) &&
    whole(p.phrase, 1, take_phrases_max) &&
    whole(p.piece, 0, phrase_pieces_max - 1) &&
    whole(p.start_ms, 0, take_ms_max) &&
    whole(p.end_ms, p.start_ms as number, take_ms_max) &&
    ids_valid(p.ids) &&
    drawn_valid(p.drawn_ms, p.ids) &&
    typeof p.closed === 'boolean' &&
    typeof p.audio === 'string' &&
    p.audio.length <= piece_base64_max &&
    /^[A-Za-z0-9+/]*={0,2}$/.test(p.audio) &&
    p.audio.length % 4 === 0
  )
}

function phrase_valid(value: unknown, n: number, from_ms: number): value is Phrase {
  const p = value as Partial<Phrase> | null
  assert(n >= 1 && from_ms >= 0, 'a phrase has a place in its take')

  if (p === null || typeof p !== 'object') return false

  const said = (words: unknown) =>
    typeof words === 'string' && words !== '' && phrase_words(words) === words
  assert(!said(''), 'no words are not words')
  return (
    p.n === n &&
    whole(p.start_ms, from_ms, take_ms_max) &&
    whole(p.end_ms, p.start_ms as number, take_ms_max) &&
    ids_valid(p.ids) &&
    drawn_valid(p.drawn_ms, p.ids) &&
    phrase_states.includes(p.state as PhraseState) &&
    (p.text === undefined ? p.state !== 'heard' : p.state === 'heard' && said(p.text)) &&
    (p.interim === undefined || ((p.state === 'open' || p.state === 'closed') && said(p.interim)))
  )
}

// Read by the page from the network: every field is checked before it is shown.
export function take_view_valid(value: unknown, session?: string): value is TakeView {
  const v = value as Partial<TakeView> | null
  assert(session === undefined || board_id_pattern.test(session), 'a take is of a board')

  if (v === null || typeof v !== 'object' || !Array.isArray(v.phrases)) return false

  assert(Array.isArray(v.phrases), 'the phrases are listed')
  const { phrases } = v
  return (
    typeof v.id === 'string' &&
    take_id_pattern.test(v.id) &&
    typeof v.page === 'string' &&
    page_id_pattern.test(v.page) &&
    whole(v.length_ms, 0, take_ms_max) &&
    typeof v.stopped === 'boolean' &&
    typeof v.hearing === 'boolean' &&
    whole(v.rev, 0, Number.MAX_SAFE_INTEGER) &&
    phrases.length <= take_phrases_max &&
    phrases.every((p, i) => phrase_valid(p, i + 1, i === 0 ? 0 : (phrases[i - 1]!.end_ms ?? 0)))
  )
}

// A take still being recorded fades from the board's other screens once its page has sent
// nothing for this long: a page that lost the board never says that it stopped.
export const take_live_quiet_ms = 5 * 60_000

// The take being recorded on a board, for a screen that watches it, and the change it is as of.
export type TakeNow = { readonly rev: number; readonly take: TakeView | null }

export function take_now_valid(value: unknown, session?: string): value is TakeNow {
  const v = value as Partial<TakeNow> | null

  if (v === null || typeof v !== 'object' || !whole(v.rev, 0, Number.MAX_SAFE_INTEGER)) return false

  return v.take === null || (take_view_valid(v.take, session) && !v.take.stopped)
}

// A message that sends takes is an ordinary message whose first lines name them, one to a
// line in the order they were made, the first perhaps after the name of the agent it is for.
// Words that only resemble a line stay words: it is a take only where the board holds one of
// that name.
//
//   Talked while sketching: take 0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55
const take_line = /^(?:@[^\n]{1,64} )?Talked while sketching: take ([\da-f-]{36})$/
const take_line_next = /^Talked while sketching: take ([\da-f-]{36})$/

export function takes_text(ids: readonly string[], words = ''): string {
  assert(ids.length >= 1 && ids.length <= takes_held_max, 'a message sends a bounded few takes')
  assert(ids.every((id) => take_id_pattern.test(id)), 'a take is named by its id')
  const lines = ids.map((id) => `Talked while sketching: take ${id}`).join('\n')
  const text = words.trim() === '' ? lines : `${lines}\n\n${words.trim()}`
  assert(takes_named(text).join() === ids.join(), 'written takes are read back')
  return text
}

export const take_text = (id: string, words = '') => takes_text([id], words)

// The takes a message names, in order: none for any other message.
export function takes_named(text: string | null | undefined): string[] {
  const lines = (text ?? '').split('\n')
  const ids: string[] = []

  for (const line of lines.slice(0, takes_held_max)) {
    const id = (ids.length === 0 ? take_line : take_line_next).exec(line)?.[1]

    if (id === undefined || !take_id_pattern.test(id) || ids.includes(id)) break

    ids.push(id)
  }

  assert(ids.length <= takes_held_max, 'a message names a bounded few takes')
  assert(ids.length <= lines.length, 'each take has its own line')
  return ids
}

// The first take a message names.
export const take_named = (text: string | null | undefined): string | null =>
  takes_named(text)[0] ?? null

// The words the person added under the takes.
export function take_words(text: string): string {
  const count = takes_named(text).length
  assert(count > 0, 'only a take has words under its line')
  const rest = text.split('\n').slice(count).join('\n').trim()
  assert(rest.length < text.length, 'the words are the rest of the message')
  return rest
}
