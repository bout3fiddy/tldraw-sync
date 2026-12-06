import { expect, test } from 'bun:test'
import {
  hand_rest_seconds,
  lead_in_seconds,
  lead_parted,
  lead_wait_seconds,
  pause_seconds,
  pause_undrawn_seconds,
  phrase_cut,
  phrase_spoken,
  phrase_ids_max,
  phrase_seconds_long,
  phrase_seconds_max,
  phrase_words,
  phrase_words_code_points_max,
  piece_base64_max,
  piece_valid,
  quiet_restart_seconds,
  speech_of,
  speech_run_seconds_min,
  take_named,
  take_seconds_max,
  take_text,
  takes_held_max,
  takes_named,
  takes_text,
  take_view_valid,
  take_words,
} from './take'

const rate = 20
const loud = (seconds: number) => Array<number>(Math.round(seconds * rate)).fill(0.6)
const hush = (seconds: number) => Array<number>(Math.round(seconds * rate)).fill(0.02)
const id = '0190f3a2-7c1e-7b0a-9d3e-2f6a4c8b1e55'
const piece = {
  take: id,
  page: 'page:page',
  phrase: 1,
  piece: 0,
  start_ms: 0,
  end_ms: 1000,
  ids: ['shape:a', 'shape:b'],
  closed: false,
  audio: 'GkXfow==',
}

test('a phrase is cut at the first pause after something was said', () => {
  expect(phrase_cut([], rate, 9)).toBe('go')
  expect(phrase_cut(loud(2), rate, 9)).toBe('go')
  expect(phrase_cut([...loud(2), ...hush(pause_seconds - 0.1)], rate, 9)).toBe('go')
  expect(phrase_cut([...loud(2), ...hush(pause_seconds)], rate, 9)).toBe('pause')
  expect(phrase_cut([...hush(3), ...loud(2), ...hush(pause_seconds)], rate, 9)).toBe('pause')
})

test('a knock is not speech, and going on speaking takes the pause back', () => {
  expect(phrase_cut([...loud(0.1), ...hush(2)], rate, 9)).toBe('go')
  expect(phrase_spoken([...loud(0.1), ...hush(2)], rate)).toBe(false)
  expect(phrase_cut([...loud(2), ...hush(1), ...loud(0.5)], rate, 9)).toBe('go')
})

test('words said long before the hand comes in are parted from what it draws', () => {
  const at = (seconds: number) => Math.round(seconds * rate)

  // A moment's lead into the stroke stays with it, however long the voice then goes on.
  const short = lead_in_seconds - 0.5
  expect(lead_parted([...loud(short), ...hush(0.1)], rate, at(short))).toBe(false)
  expect(lead_parted(loud(short + 3), rate, at(short))).toBe(false)

  // A long lead is parted between words, never inside one, and at the latest a second on.
  const long = lead_in_seconds + 1
  expect(lead_parted(loud(long), rate, at(long))).toBe(false)
  expect(lead_parted([...loud(long), ...hush(0.1)], rate, at(long))).toBe(true)
  expect(lead_parted(loud(long + lead_wait_seconds - 0.1), rate, at(long))).toBe(false)
  expect(lead_parted(loud(long + lead_wait_seconds), rate, at(long))).toBe(true)

  // Quiet before the first word is no lead, nor is a knock.
  expect(lead_parted([...hush(long), ...loud(1), ...hush(0.1)], rate, at(long + 1))).toBe(false)
  expect(lead_parted([...loud(0.1), ...hush(long), ...hush(0.1)], rate, at(long))).toBe(false)
})

// A Pencil on the glass: one loud sample, or two, at each tap.
const taps = (seconds: number, every = 0.4, width = 2) =>
  hush(seconds).map((quiet, index) => ((index + 5) % (every * rate) < width ? 0.9 : quiet))

test('taps on the glass never open a phrase, however long they go on', () => {
  for (const width of [1, 2]) {
    const tapped = taps(quiet_restart_seconds, 0.4, width)
    expect(speech_of(tapped, rate).includes(true)).toBe(false)
    expect(phrase_spoken(tapped, rate)).toBe(false)
    expect(phrase_cut(tapped.slice(1), rate, 9)).toBe('go')
    expect(phrase_cut(tapped, rate, 9)).toBe('quiet')
  }
})

test('speech with taps in its pause still ends at the pause', () => {
  const tapped = [...loud(2), ...taps(pause_seconds)]
  expect(tapped.slice(2 * rate).some((level) => level > 0.5)).toBe(true)
  expect(phrase_cut(tapped.slice(0, -1), rate, 9)).toBe('go')
  expect(phrase_cut(tapped, rate, 9)).toBe('pause')
  expect(phrase_cut([...loud(2), ...taps(3)], rate, 9)).toBe('pause')
})

test('a short word is a phrase: the shortest is one run, on both sides of it', () => {
  const run = speech_run_seconds_min * rate
  expect(run).toBe(3)
  expect(phrase_spoken(loud(0.1), rate)).toBe(false)
  expect(phrase_spoken(loud(0.15), rate)).toBe(true)
  const short = [...hush(1), ...loud(0.3), ...hush(pause_seconds)]
  expect(phrase_cut(short, rate, 9)).toBe('pause')
  expect(phrase_cut([...loud(0.15), ...hush(pause_seconds)], rate, 9)).toBe('pause')
  expect(phrase_cut([...loud(0.1), ...hush(pause_seconds)], rate, 9)).toBe('go')
  expect(speech_of([0.9, 0.9, 0, 0.9, 0.9, 0.9, 0], rate)).toEqual(
    [false, false, false, true, true, true, false],
  )
})

test('a phrase ends when the voice and the hand have both rested', () => {
  const said = (quiet: number) => [...loud(2), ...hush(quiet)]
  const before = pause_seconds - 0.05
  expect(phrase_cut(said(pause_seconds), rate, hand_rest_seconds)).toBe('pause')
  expect(phrase_cut(said(before), rate, hand_rest_seconds)).toBe('go')
  expect(phrase_cut(said(pause_seconds), rate, hand_rest_seconds - 0.05)).toBe('go')

  // A scribble is done soon after the pen lifts: the hand rests for less than the voice.
  expect(hand_rest_seconds).toBeLessThan(pause_seconds)
  expect(phrase_cut(said(6), rate, hand_rest_seconds)).toBe('pause')

  // The strokes of one thing, with the pen lifted between them, and a pen that is down.
  expect(phrase_cut(said(6), rate, 0.4)).toBe('go')
  expect(phrase_cut(said(6), rate, 0)).toBe('go')
})

test('before anything is drawn the voice may rest for longer', () => {
  const said = (quiet: number) => [...loud(2), ...hush(quiet)]
  expect(phrase_cut(said(pause_undrawn_seconds - 0.05), rate, null)).toBe('go')
  expect(phrase_cut(said(pause_undrawn_seconds), rate, null)).toBe('pause')
})

test('a long phrase ends at the next rest of the voice, whatever the hand is doing', () => {
  const talk = phrase_seconds_long - pause_seconds
  const long = [...loud(talk), ...hush(pause_seconds)]

  for (const hand of [0, 0.2, null]) {
    expect(phrase_cut(long.slice(1), rate, hand)).toBe('go')
    expect(phrase_cut(long, rate, hand)).toBe('pause')
    expect(phrase_cut([...long, ...loud(1)], rate, hand)).toBe('go')
  }
})

test('a phrase is cut at its limit, on both sides of it', () => {
  const under = loud(phrase_seconds_max).slice(1)
  expect(phrase_cut(under, rate, 9)).toBe('go')
  expect(phrase_cut([...under, 0.6], rate, 9)).toBe('limit')
})

test('a recorder that hears only quiet starts over, and never mid-phrase', () => {
  expect(phrase_cut(hush(quiet_restart_seconds).slice(1), rate, 9)).toBe('go')
  expect(phrase_cut(hush(quiet_restart_seconds), rate, 9)).toBe('quiet')
  expect(phrase_cut([...loud(0.1), ...hush(quiet_restart_seconds)], rate, 9)).toBe('quiet')
  expect(phrase_cut([...hush(quiet_restart_seconds), ...loud(0.2)], rate, 9)).toBe('go')
})

test('what was heard is kept as one bounded line, or not at all', () => {
  expect(phrase_words('  so the\nrequest\tcomes  in ')).toBe('so the request comes in')
  expect(phrase_words(' \n ')).toBeNull()
  expect([...phrase_words('é'.repeat(2000))!].length).toBe(phrase_words_code_points_max)
})

test('a piece is refused unless every field is in its bounds', () => {
  expect(piece_valid(piece)).toBe(true)
  expect(piece_valid({ ...piece, audio: '' })).toBe(true)
  expect(piece_valid(null)).toBe(false)
  expect(piece_valid({ ...piece, extra: 1 })).toBe(false)
  expect(piece_valid({ ...piece, take: 'x' })).toBe(false)
  expect(piece_valid({ ...piece, page: 'shape:a' })).toBe(false)
  expect(piece_valid({ ...piece, phrase: 0 })).toBe(false)
  expect(piece_valid({ ...piece, end_ms: -1 })).toBe(false)
  expect(piece_valid({ ...piece, start_ms: 2000 })).toBe(false)
  expect(piece_valid({ ...piece, ids: ['shape:b', 'shape:a'] })).toBe(false)
  expect(piece_valid({ ...piece, ids: ['shape:a', 'shape:a'] })).toBe(false)
  expect(piece_valid({ ...piece, audio: 'not base64!' })).toBe(false)

  for (const drawn_ms of [[[0, 400], [300, 300]], [[0, 0], [0, take_seconds_max * 1000]]]) {
    expect(piece_valid({ ...piece, drawn_ms })).toBe(true)
  }

  for (const drawn_ms of [null, [], [[0, 400]], [[0, 400], [300, 200]], [[0, 400], [0.5, 1]],
    [[0, 400], [-1, 1]], [[0, 400], [1]], [[0, 400], [1, 2, 3]]]) {
    expect(piece_valid({ ...piece, drawn_ms })).toBe(false)
  }

  const many = Array.from({ length: phrase_ids_max + 1 }, (_, n) => `shape:${1000 + n}`)
  expect(piece_valid({ ...piece, ids: many.slice(1) })).toBe(true)
  expect(piece_valid({ ...piece, ids: many })).toBe(false)
  expect(piece_valid({ ...piece, audio: 'A'.repeat(piece_base64_max) })).toBe(true)
  expect(piece_valid({ ...piece, audio: 'A'.repeat(piece_base64_max + 4) })).toBe(false)
})

test('a sent take is a message whose first line names it', () => {
  expect(take_text(id)).toBe(`Talked while sketching: take ${id}`)
  expect(take_named(take_text(id, 'and a line'))).toBe(id)
  expect(take_words(take_text(id, ' and a line '))).toBe('and a line')
  expect(take_words(take_text(id))).toBe('')
  expect(take_named(`@scout ${take_text(id)}`)).toBe(id)
  expect(take_named(`I ${take_text(id)}`)).toBeNull()
  expect(take_named(`first\n${take_text(id)}`)).toBeNull()
  expect(take_named('Talked while sketching: take soon')).toBeNull()
  expect(take_named(null)).toBeNull()
})

test('a message may send several takes, each named on its own line, in order', () => {
  const other = id.replace(/^./, id.startsWith('f') ? 'e' : 'f')
  const text = takes_text([id, other], 'both of these')
  expect(text.split('\n').slice(0, 2)).toEqual([take_text(id), take_text(other)])
  expect(takes_named(text)).toEqual([id, other])
  expect(take_named(text)).toBe(id)
  expect(take_words(text)).toBe('both of these')
  expect(takes_named(`@scout ${text}`)).toEqual([id, other])
  expect(takes_named(`${take_text(id)}\n@scout ${take_text(other)}`)).toEqual([id])
  expect(takes_named(`${take_text(id)}\n${take_text(id)}`)).toEqual([id])
  expect(takes_named(`${take_text(id)}\n\n${take_text(other)}`)).toEqual([id])
  expect(take_words(`${take_text(id)}\n\n${take_text(other)}`)).toBe(take_text(other))
  const many = Array.from({ length: takes_held_max + 1 }, (_, n) => id.replace(/.$/, String(n)))
  expect(takes_named(many.map((one) => take_text(one)).join('\n'))).toHaveLength(takes_held_max)
  expect(takes_named('no take')).toEqual([])
})

test('a take is shown only when its phrases follow one another', () => {
  const phrase = { n: 1, start_ms: 0, end_ms: 900, ids: [], state: 'heard', text: 'here' }
  const view = { id, page: 'page:a', length_ms: 900, stopped: true, hearing: true, rev: 4 }
  const next = { n: 2, start_ms: 900, end_ms: 1800, ids: ['shape:a'], state: 'open' }
  expect(take_view_valid({ ...view, phrases: [phrase, next] })).toBe(true)
  expect(take_view_valid({ ...view, phrases: [phrase, { ...next, interim: 'and' }] })).toBe(true)
  expect(take_view_valid({ ...view, phrases: [{ ...phrase, drawn_ms: [[0, 1]] }] })).toBe(false)
  expect(take_view_valid({ ...view, phrases: [phrase, { ...next, n: 3 }] })).toBe(false)
  expect(take_view_valid({ ...view, phrases: [phrase, { ...next, start_ms: 100 }] })).toBe(false)
  expect(take_view_valid({ ...view, phrases: [{ ...phrase, text: undefined }] })).toBe(false)
  expect(take_view_valid({ ...view, phrases: [{ ...phrase, interim: 'so' }] })).toBe(false)
  expect(take_view_valid({ ...view, phrases: null })).toBe(false)
})
