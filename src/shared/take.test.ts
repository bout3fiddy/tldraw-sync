import { expect, test } from 'bun:test'
import {
  pause_seconds,
  phrase_cut,
  phrase_ended,
  phrase_ids_max,
  phrase_seconds_max,
  phrase_words,
  phrase_words_code_points_max,
  piece_base64_max,
  piece_valid,
  quiet_restart_seconds,
  take_named,
  take_summary,
  take_text,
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
  expect(phrase_cut([], rate)).toBe('go')
  expect(phrase_cut(loud(2), rate)).toBe('go')
  expect(phrase_cut([...loud(2), ...hush(pause_seconds - 0.1)], rate)).toBe('go')
  expect(phrase_cut([...loud(2), ...hush(pause_seconds)], rate)).toBe('pause')
  expect(phrase_cut([...hush(3), ...loud(2), ...hush(pause_seconds)], rate)).toBe('pause')
})

test('a cough is not a phrase, and going on speaking takes the pause back', () => {
  expect(phrase_cut([...loud(0.1), ...hush(2)], rate)).toBe('go')
  expect(phrase_cut([...loud(2), ...hush(1), ...loud(0.5)], rate)).toBe('go')
})

test('a recorder ended by hand heard a phrase only if more than a knock was heard', () => {
  expect(phrase_ended([0, 0.9, 0.9, 0.9, 0], 20)).toBe(false)
  expect(phrase_ended([0, 0.9, 0.9, 0.9, 0.9], 20)).toBe(true)
  expect(phrase_ended([], 20)).toBe(false)
})

test('a phrase is cut at its limit, on both sides of it', () => {
  const under = loud(phrase_seconds_max).slice(1)
  expect(phrase_cut(under, rate)).toBe('go')
  expect(phrase_cut([...under, 0.6], rate)).toBe('limit')
})

test('a recorder that hears only quiet starts over, and never mid-phrase', () => {
  expect(phrase_cut(hush(quiet_restart_seconds).slice(1), rate)).toBe('go')
  expect(phrase_cut(hush(quiet_restart_seconds), rate)).toBe('quiet')
  expect(phrase_cut([...loud(0.2), ...hush(quiet_restart_seconds)], rate)).toBe('go')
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

test('a take is shown only when its phrases follow one another', () => {
  const phrase = { n: 1, start_ms: 0, end_ms: 900, ids: [], state: 'heard', text: 'here' }
  const view = { id, page: 'page:a', length_ms: 900, stopped: true, hearing: true, rev: 4 }
  const next = { n: 2, start_ms: 900, end_ms: 1800, ids: ['shape:a'], state: 'open' }
  expect(take_view_valid({ ...view, phrases: [phrase, next] })).toBe(true)
  expect(take_view_valid({ ...view, phrases: [phrase, { ...next, interim: 'and' }] })).toBe(true)
  expect(take_view_valid({ ...view, phrases: [phrase, { ...next, n: 3 }] })).toBe(false)
  expect(take_view_valid({ ...view, phrases: [phrase, { ...next, start_ms: 100 }] })).toBe(false)
  expect(take_view_valid({ ...view, phrases: [{ ...phrase, text: undefined }] })).toBe(false)
  expect(take_view_valid({ ...view, phrases: [{ ...phrase, interim: 'so' }] })).toBe(false)
  expect(take_view_valid({ ...view, phrases: null })).toBe(false)
  expect(take_summary(402_000, 14)).toBe('6:42 · 14 phrases')
  expect(take_summary(7000, 1)).toBe('0:07 · 1 phrase')
})
