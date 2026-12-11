import { expect, test } from 'bun:test'
import {
  hearer_fresh_ms,
  phrase_bytes_max,
  piece_bytes_max,
  take_backlog_bytes_max,
  take_live_quiet_ms,
  takes_kept_max,
} from '../shared/take'
import { SimulatedCrash, SimulatedDisk } from '../simulation/simulated_disk'
import type { Time } from '../shared/time'
import { BoardTakes } from './board_takes'
import { BoardEvents } from './board_events'
import { take_text } from '../shared/take'

const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
const sound = (bytes = 14) => Buffer.concat([webm, Buffer.alloc(bytes - webm.length, 7)])
const id = (n: number) => `0190f3a2-7c1e-7b0a-9d3e-${String(n).padStart(12, '0')}`

function board() {
  const disk = new SimulatedDisk()
  let now_ms = 1_000_000
  const time = { now_ms: () => now_ms } as Time
  const open = () => new BoardTakes(disk, time)
  return { disk, open, pass: (ms: number) => (now_ms += ms) }
}

const piece = (phrase: number, at: number, rest: Record<string, unknown> = {}) => ({
  take: id(1),
  page: 'page:page',
  phrase,
  piece: at,
  start_ms: (phrase - 1) * 3000,
  end_ms: (phrase - 1) * 3000 + (at + 1) * 1000,
  ids: [`shape:s${phrase}`],
  closed: false,
  audio: (at === 0 ? sound() : Buffer.from('more')).toString('base64'),
  ...rest,
})

test('a phrase is heard as it grows, then whole, and its sound is let go', () => {
  const { open } = board()
  const takes = open()
  expect(takes.hear_next()).toBeNull()
  expect(takes.piece(piece(1, 0))).toBe('kept')
  const first = takes.hear_next()!
  expect(first).toMatchObject({ take: id(1), phrase: 1, pieces: 1, whole: false })
  expect(first.type).toBe('audio/webm')
  expect(takes.heard(id(1), 1, 1, 'so the', false)).toBe('kept')
  expect(takes.view(id(1))!.phrases[0]).toMatchObject({ state: 'open', interim: 'so the' })

  // Nothing new to hear until another piece comes.
  expect(takes.hear_next()).toBeNull()
  expect(takes.piece(piece(1, 1, { closed: true }))).toBe('kept')
  const whole = takes.hear_next()!
  expect(whole).toMatchObject({ pieces: 2, whole: true })
  expect(Buffer.from(whole.bytes).equals(Buffer.concat([sound(), Buffer.from('more')]))).toBe(true)
  expect(takes.view(id(1))!.phrases[0]).toMatchObject({ state: 'closed', interim: 'so the' })
  expect(takes.heard(id(1), 1, 2, ' so the request\ncomes in ', true)).toBe('kept')
  const heard = takes.view(id(1))!.phrases[0]!
  expect(heard).toEqual({
    n: 1,
    start_ms: 0,
    end_ms: 2000,
    ids: ['shape:s1'],
    state: 'heard',
    text: 'so the request comes in',
  })
  expect(takes.hear_next()).toBeNull()
  expect(takes.read(id(1))).toEqual({
    id: id(1),
    page: 'page:page',
    seconds: 2,
    phrases: [
      { n: 1, start_ms: 0, end_ms: 2000, ids: ['shape:s1'], text: 'so the request comes in' },
    ],
  })
})

test('when each shape was drawn is kept, and a page that does not say is still heard', () => {
  const { open } = board()
  const takes = open()
  expect(takes.piece(piece(1, 0, { drawn_ms: [[200, 600]] }))).toBe('kept')
  expect(takes.piece(piece(1, 1, { closed: true, drawn_ms: [[200, 1800]] }))).toBe('kept')
  expect(takes.piece(piece(2, 0, { closed: true }))).toBe('kept')
  const [said, unsaid] = open().read(id(1))!.phrases
  expect(said).toMatchObject({ ids: ['shape:s1'], drawn_ms: [[200, 1800]] })
  expect(unsaid).not.toHaveProperty('drawn_ms')
})

test('words for the sound so far never settle a phrase that ends while they are being made', () => {
  const { open } = board()
  const takes = open()
  takes.hear_next()
  expect(takes.piece(piece(1, 0))).toBe('kept')
  expect(takes.hear_next()).toMatchObject({ pieces: 1, whole: false })

  // It ends with no more sound than the listener was given.
  expect(takes.piece(piece(1, 1, { closed: true, audio: '' }))).toBe('kept')
  expect(takes.heard(id(1), 1, 1, 'so quick', false)).toBe('kept')
  expect(takes.view(id(1))!.phrases[0]).toMatchObject({ state: 'closed', interim: 'so quick' })
  expect(takes.hear_next()).toMatchObject({ pieces: 1, whole: true })
  expect(takes.heard(id(1), 1, 1, 'so well', true)).toBe('kept')
  expect(takes.view(id(1))!.phrases[0]).toMatchObject({ state: 'heard', text: 'so well' })
  expect(takes.hear_next()).toBeNull()
})

// Found on the Mechanics board, with two agents' listeners on it: an iPad ends every phrase
// with a piece that carries no sound, so the sound so far is all of it. The quick model failed
// and its nothing, told after the other listener was given the whole, settled the phrase as
// "Not heard".
test('words for the sound so far never settle a phrase another listener was given whole', () => {
  const { open } = board()
  const takes = open()
  takes.hear_next()
  expect(takes.piece(piece(1, 0))).toBe('kept')
  expect(takes.piece(piece(1, 1, { audio: Buffer.from('more').toString('base64') }))).toBe('kept')

  // Both listeners are given the sound so far, and the phrase ends with nothing more.
  expect(takes.hear_next()).toMatchObject({ pieces: 2, whole: false })
  expect(takes.hear_next()).toMatchObject({ pieces: 2, whole: false })
  expect(takes.piece(piece(1, 2, { closed: true, audio: '' }))).toBe('kept')

  // One says its quick words and is given the whole; the other's quick model heard nothing.
  expect(takes.heard(id(1), 1, 2, 'so quick', false)).toBe('kept')
  expect(takes.hear_next()).toMatchObject({ pieces: 2, whole: true })
  expect(takes.heard(id(1), 1, 2, '', false)).toBe('kept')
  expect(takes.view(id(1))!.phrases[0]).toMatchObject({ state: 'closed', interim: 'so quick' })

  expect(takes.heard(id(1), 1, 2, 'so well said', true)).toBe('kept')
  expect(takes.view(id(1))!.phrases[0]).toMatchObject({ state: 'heard', text: 'so well said' })
  expect(takes.hear_next()).toBeNull()

  // A listener cannot settle a phrase by saying it heard the whole before it was given it.
  expect(takes.piece(piece(2, 0, { closed: true }))).toBe('kept')
  expect(takes.heard(id(1), 2, 1, 'so sure', true)).toBe('kept')
  expect(takes.view(id(1))!.phrases[1]).toMatchObject({ state: 'closed', interim: 'so sure' })
})

test('a take is on disk before it is acknowledged, and a failed write changes nothing', () => {
  const { disk, open } = board()
  const takes = open()
  takes.hear_next()
  expect(takes.piece(piece(1, 0))).toBe('kept')
  expect(open().view(id(1))!.phrases).toHaveLength(1)
  disk.write_fault_armed = true
  expect(() => takes.piece(piece(1, 1))).toThrow(SimulatedCrash)
  expect(takes.hear_next()!.pieces).toBe(1)
  expect(open().hear_next()!.pieces).toBe(1)

  // The same piece is sent again and kept; sent a third time it is kept already.
  expect(takes.piece(piece(1, 1))).toBe('kept')
  const saved = disk.read('takes.state')
  expect(takes.piece(piece(1, 1))).toBe('kept')
  expect(disk.read('takes.state')).toEqual(saved)
  expect(open().hear_next()!.pieces).toBe(2)
})

test('a piece that does not follow is refused and nothing changes', () => {
  const { disk, open } = board()
  const takes = open()
  takes.hear_next()
  expect(takes.piece(piece(2, 0))).toBe('gone')
  expect(takes.piece(piece(1, 1))).toBe('gone')
  expect(disk.read('takes.state')).toBeNull()
  expect(takes.piece(piece(1, 0))).toBe('kept')
  const saved = disk.read('takes.state')

  for (const [bad, why] of [
    [piece(1, 2), 'order'],
    [piece(2, 0), 'order'],
    [piece(1, 1, { start_ms: 5 }), 'order'],
    [piece(1, 1, { end_ms: 500 }), 'order'],
    [piece(1, 1, { page: 'page:other' }), 'invalid'],
    [piece(1, 1, { audio: 'AAA' }), 'invalid'],
    [{ ...piece(1, 1), more: true }, 'invalid'],
    [piece(1, 1, { audio: Buffer.alloc(phrase_bytes_max).toString('base64') }), 'invalid'],
  ] as const) {
    expect(takes.piece(bad)).toBe(why)
    expect(disk.read('takes.state')).toEqual(saved)
  }

  // A first piece that is no recording is refused; a phrase begins only where the last ended.
  expect(takes.piece(piece(1, 1, { closed: true }))).toBe('kept')
  const noise = Buffer.from('not a recording!').toString('base64')
  expect(takes.piece(piece(2, 0, { audio: noise }))).toBe('invalid')
  expect(takes.piece(piece(2, 0, { start_ms: 1000, end_ms: 1500 }))).toBe('order')
  expect(takes.piece(piece(2, 0))).toBe('kept')
  expect(takes.stop(id(1), 9000)).toBe('kept')
  expect(takes.piece(piece(2, 1))).toBe('stopped')
  expect(takes.stop(id(1), -1)).toBe('invalid')
  expect(takes.stop(id(9), 10)).toBe('gone')
  expect(takes.view(id(1))).toMatchObject({ stopped: true, length_ms: 9000 })
  expect(takes.view(id(1))!.phrases[1]!.state).toBe('closed')
})

test('a phrase is bounded in bytes, on both sides of the bound', () => {
  const { open } = board()
  const takes = open()
  takes.hear_next()
  const big = piece_bytes_max
  expect(takes.piece(piece(1, 0, { audio: sound(big).toString('base64') }))).toBe('kept')
  let at = 1

  for (; (at + 1) * big <= phrase_bytes_max; at += 1) {
    const audio = Buffer.alloc(big, 1).toString('base64')
    expect(takes.piece(piece(1, at, { audio }))).toBe('kept')
  }

  const room = phrase_bytes_max - at * big
  const fits = Buffer.alloc(room, 1).toString('base64')
  const over = Buffer.alloc(room + 1, 1).toString('base64')
  expect(takes.piece(piece(1, at, { audio: over }))).toBe('full')
  expect(takes.piece(piece(1, at, { audio: fits }))).toBe('kept')
})

test('with nobody hearing a take keeps its time and shapes and no sound', () => {
  const { open, pass } = board()
  const takes = open()
  expect(takes.piece(piece(1, 0))).toBe('kept')
  expect(takes.view(id(1))!.hearing).toBe(false)
  expect(takes.hear_next()).toBeNull()
  expect(takes.piece(piece(1, 1, { closed: true }))).toBe('kept')
  expect(takes.view(id(1))!.phrases[0]).toMatchObject({ state: 'unheard', ids: ['shape:s1'] })

  // A listener that has come hears what is said from then on, while it stays.
  expect(takes.view(id(1))!.hearing).toBe(true)
  expect(takes.piece(piece(2, 0, { closed: true }))).toBe('kept')
  expect(takes.hear_next()).toMatchObject({ phrase: 2, whole: true })
  pass(hearer_fresh_ms + 1)
  expect(takes.view(id(1))!.hearing).toBe(false)

  // Drawn and not said: a phrase with no sound is silent, and has nothing to hear.
  expect(takes.piece(piece(3, 0, { audio: '', closed: true }))).toBe('kept')
  expect(takes.view(id(1))!.phrases[2]!.state).toBe('silent')
  expect(takes.heard(id(1), 2, 1, '', true)).toBe('kept')
  expect(takes.view(id(1))!.phrases[1]!.state).toBe('unheard')
  expect(takes.read(id(1))!.phrases.map((phrase) => phrase.text)).toEqual([
    undefined,
    undefined,
    undefined,
  ])
})

test('sound waiting to be heard is bounded: the oldest is settled unheard', () => {
  const { open } = board()
  const takes = open()
  takes.hear_next()
  const audio = sound(piece_bytes_max).toString('base64')
  const count = Math.floor(take_backlog_bytes_max / piece_bytes_max)

  for (let n = 1; n <= count; n += 1) {
    expect(takes.piece(piece(n, 0, { audio, closed: true }))).toBe('kept')
  }

  const states = () => takes.view(id(1))!.phrases.map((phrase) => phrase.state)
  expect(states().every((state) => state === 'closed')).toBe(true)
  expect(takes.piece(piece(count + 1, 0, { audio, closed: true }))).toBe('kept')
  expect(states().slice(0, 2)).toEqual(['unheard', 'closed'])
  expect(takes.hear_next()!.phrase).toBe(2)
})

test('a board keeps its newest takes, and a draft thrown away is gone', () => {
  const { open } = board()
  const takes = open()

  for (let n = 1; n <= takes_kept_max + 1; n += 1) {
    expect(takes.piece(piece(1, 0, { take: id(n), audio: '', closed: true }))).toBe('kept')
  }

  expect(takes.view(id(1))).toBeNull()
  expect(takes.view(id(2))).not.toBeNull()
  expect(takes.drop(id(2))).toBe('kept')
  expect(takes.drop(id(2))).toBe('kept')
  expect(open().view(id(2))).toBeNull()
  expect(open().view(id(takes_kept_max + 1))).not.toBeNull()
  expect(takes.drop('nothing')).toBe('invalid')
})

test('a reader waiting on a take is told when it changes', () => {
  const { open } = board()
  const takes = open()
  takes.hear_next()
  takes.piece(piece(1, 0))
  const rev = takes.view(id(1))!.rev
  let told = 0
  takes.watch(() => (told += 1))
  expect(takes.heard(id(1), 1, 1, 'so', false)).toBe('kept')
  expect(told).toBe(1)
  expect(takes.view(id(1))!.rev).toBeGreaterThan(rev)
  expect(takes.heard(id(1), 7, 1, 'so', false)).toBe('gone')
  expect(takes.heard('x', 1, 1, 'so', false)).toBe('invalid')
})

test('the take being recorded is the newest whose page still sends, until it stops', () => {
  const { open, pass } = board()
  const takes = open()
  expect(takes.now().take).toBeNull()
  takes.piece(piece(1, 0))
  takes.piece({ ...piece(1, 0), take: id(2) })
  const first = takes.now()
  expect(first.take?.id).toBe(id(2))
  expect(first.take?.phrases.map((phrase) => phrase.ids)).toEqual([['shape:s1']])

  // A watcher is told of a piece, and the newest stopped gives way to the one still going.
  let told = 0
  takes.watch(() => (told += 1))
  expect(takes.stop(id(2), 1000)).toBe('kept')
  expect(told).toBe(1)
  expect(takes.now()).toMatchObject({ take: { id: id(1), stopped: false } })
  expect(takes.now().rev).toBeGreaterThan(first.rev)

  // A page that lost the board never says it stopped: its take fades once it has sent
  // nothing for a while, and is back with its next piece.
  pass(take_live_quiet_ms)
  expect(takes.now().take?.id).toBe(id(1))
  pass(1)
  expect(takes.now().take).toBeNull()
  takes.piece(piece(1, 1))
  expect(takes.now().take?.id).toBe(id(1))

  // After a restart nothing is being recorded until a page sends again.
  expect(open().now().take).toBeNull()
})

test('a take says what was said once it has stopped and every phrase is settled', () => {
  const { open } = board()
  const takes = open()
  expect(takes.hear_next()).toBeNull()
  expect(takes.said(id(1))).toBeNull()
  expect(takes.piece(piece(1, 0, { closed: true }))).toBe('kept')
  expect(takes.piece(piece(2, 0, { closed: true }))).toBe('kept')
  expect(takes.stop(id(1), 6000)).toBe('kept')
  expect(takes.said(id(1))).toBeNull()
  takes.hear_next()
  expect(takes.heard(id(1), 1, 1, 'this box', true)).toBe('kept')
  expect(takes.said(id(1))).toBeNull()
  takes.hear_next()
  expect(takes.heard(id(1), 2, 1, 'goes here', true)).toBe('kept')
  expect(takes.said(id(1))).toBe('this box goes here')
})

test('a request that sends a take keeps its words once, and they last', () => {
  const disk = new SimulatedDisk()
  const events = BoardEvents.open(disk)
  const hash = 'f'.repeat(16)
  const event = 'e'.repeat(36)
  const text = `@Hazel ${take_text(id(1))}`
  const request = { request_id: '00000000-0001-7000-8000-000000000000', text }
  expect(events.queue('sketch_notify', hash, 1000, event, request)).toMatchObject({ id: event })
  expect(events.takes_unheard().map((one) => one.id)).toEqual([event])
  expect(events.takes_heard(event, 'this box goes here')).toMatchObject({
    heard: 'this box goes here',
  })
  expect(events.takes_heard(event, 'again')).toBe('kept')
  expect(events.takes_unheard()).toEqual([])
  expect(BoardEvents.open(disk).chat().events[0]).toMatchObject({ heard: 'this box goes here' })

  const plain = 'd'.repeat(36)
  const words = { request_id: '00000000-0002-7000-8000-000000000000', text: 'Words alone' }
  expect(events.queue('sketch_notify', hash, 1001, plain, words)).toMatchObject({ id: plain })
  expect(events.takes_heard(plain, 'said')).toBe('missing')
})
