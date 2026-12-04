// A take: a stretch of time on one page in which a person talks while they draw. It holds
// phrases, in order. A phrase is what was said between two pauses, with when it began and
// ended, its words once somebody has heard them, and the shapes made or changed on that page
// while it was the phrase being said. Time in a take is running time: it stands still while
// the take is paused, so phrases follow one another without a gap.
//
// The sound of a phrase leaves the page in pieces, a second or so each, as it is recorded.
// The board keeps them for the agent's own listener, which turns them into words: first the
// phrase as far as it has got, about once a second, and then the whole of it. The board
// itself hears nothing and calls no model.

import { assert } from './assert'
import { board_id_pattern } from './board_session'
import { voice_length } from './chat_voice'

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

// Cutting. Loudness is measured from 0 to 1 (`voice_record.ts`). A phrase ends at the first
// pause once something has been said, or at its limit. A recorder that has heard only quiet
// for a while starts over, so a phrase never opens with a long silence.
export const speech_level_min = 0.2
export const pause_seconds = 0.7
export const phrase_spoken_seconds_min = 0.6
export const quiet_restart_seconds = 6

export const take_id_pattern = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/
const shape_id_pattern = /^shape:[\w.-]{1,128}$/
const page_id_pattern = /^page:[\w.-]{1,128}$/
const controls = /[\x00-\x1f\x7f\ud800-\udfff]+/gu

// Where a phrase stands: being said; said and waiting to be heard; heard, with its words;
// said with nobody to hear it; or nothing said at all, only drawn.
export const phrase_states = ['open', 'closed', 'heard', 'unheard', 'silent'] as const
export type PhraseState = (typeof phrase_states)[number]

export type Phrase = {
  readonly n: number
  readonly start_ms: number
  readonly end_ms: number
  readonly ids: readonly string[]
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
  readonly closed: boolean
  readonly audio: string
}

// What the cutting rule says of the sound heard since the recorder last started.
export type Cut = 'go' | 'pause' | 'limit' | 'quiet'

export function phrase_cut(levels: readonly number[], per_second: number): Cut {
  assert(Number.isInteger(per_second) && per_second > 0, 'loudness is sampled at a known rate')
  assert(levels.every((level) => level >= 0 && level <= 1), 'loudness is from 0 to 1')
  const first = levels.findIndex((level) => level >= speech_level_min)

  if (first < 0) return levels.length >= quiet_restart_seconds * per_second ? 'quiet' : 'go'

  if (levels.length >= phrase_seconds_max * per_second) return 'limit'

  let last = levels.length - 1

  while (levels[last]! < speech_level_min) last -= 1

  const quiet = levels.length - 1 - last
  const spoken = last - first + 1
  assert(quiet >= 0 && spoken >= 1, 'speech began before it paused')
  const paused = quiet >= pause_seconds * per_second
  return paused && spoken >= phrase_spoken_seconds_min * per_second ? 'pause' : 'go'
}

// Whether anything has been said since the recorder last started: sound is sent from then.
export const phrase_spoken = (levels: readonly number[]) =>
  levels.some((level) => level >= speech_level_min)

// Whether a recorder ended by hand, at a pause or the stop, heard a phrase: a knock or the
// last of a sound is not one.
export const phrase_ended_seconds_min = 0.2
export const phrase_ended = (levels: readonly number[], per_second: number) =>
  levels.filter((level) => level >= speech_level_min).length >=
  phrase_ended_seconds_min * per_second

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

export function piece_valid(value: unknown): value is Piece {
  const p = value as Partial<Piece> | null
  assert(value !== undefined, 'a piece to check is given')
  assert(piece_base64_max % 4 === 0, 'base64 is whole in fours')

  if (p === null || typeof p !== 'object' || Object.keys(p).length !== 9) return false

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

// A sent take is an ordinary message whose first line names it, perhaps after the name of
// the agent it is for. Words that only resemble the line stay words: it is a take only where
// the board holds one of that name.
//
//   Talked while sketching: take 0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55
const take_line = /^(?:@[^\n]{1,64} )?Talked while sketching: take ([\da-f-]{36})$/

export function take_text(id: string, words = ''): string {
  assert(take_id_pattern.test(id), 'a take is named by its id')
  const line = `Talked while sketching: take ${id}`
  const text = words.trim() === '' ? line : `${line}\n\n${words.trim()}`
  assert(take_named(text) === id, 'a written take is read back')
  return text
}

// The take a message names, and the words the person added under it.
export function take_named(text: string | null | undefined): string | null {
  const first = (text ?? '').split('\n', 1)[0]!
  const id = take_line.exec(first)?.[1] ?? null
  assert(id === null || id.length === 36, 'a take id is a uuid')
  assert(first.length <= (text ?? '').length, 'the first line is of the message')
  return id !== null && take_id_pattern.test(id) ? id : null
}

export function take_words(text: string): string {
  assert(take_named(text) !== null, 'only a take has words under its line')
  const rest = text.split('\n').slice(1).join('\n').trim()
  assert(rest.length < text.length, 'the words are the rest of the message')
  return rest
}

// "6:42 · 14 phrases", as the draft and the chat say it.
export function take_summary(length_ms: number, phrases_count: number): string {
  assert(length_ms >= 0 && phrases_count >= 0, 'a take has a length and a count')
  const count = phrases_count === 1 ? '1 phrase' : `${phrases_count} phrases`
  const summary = `${voice_length(length_ms / 1000)} · ${count}`
  assert(summary.includes(' · '), 'the length and the count are both said')
  return summary
}
