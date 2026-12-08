// The board's chimes. Goal: an answer arriving and an agent asking are each heard once, what a
// page finds when it opens is not, and a chime never takes the page out of silent mode or stops
// the person's music. Method: the chat as a page reads it, through an audio that only records.

import { afterEach, expect, test } from 'bun:test'
import type { ChatItem } from '../shared/board_chat'
import type { Tone } from '../shared/board_script'
import { chime_due, chime_notes, chime_tones, Chimes, heard_of } from './chime'
import type { Tones } from './script_tones'

const item = (id: string, question?: string): ChatItem =>
  ({
    id,
    state: 'working',
    ...(question && { question: { key: question, text: 'Draw it here?', choices: ['Yes'] } }),
  }) as unknown as ChatItem

function sound_fake() {
  const played: Tone[] = []
  let woken = 0
  const tones = {
    wake: () => void woken++,
    play: (owner: string, tone: Tone, fade?: number) => {
      expect(owner).toBe('chime')
      expect(fade).toBeGreaterThan(0)
      played.push(tone)
      return true
    },
  } as unknown as Tones
  return { tones, played, woken: () => woken }
}

const falls = (tones: readonly Tone[]) => tones[0]!.hz > tones[1]!.hz && tones[0]!.at < tones[1]!.at

test('what a page finds when it opens is history, not news', () => {
  const fake = sound_fake()
  const chimes = new Chimes(fake.tones)
  expect(chimes.read(7, [item('a', 'k')])).toBeNull()
  expect(fake.played).toEqual([])
  expect(chimes.read(7, [item('a', 'k')])).toBeNull()
  expect(fake.played).toEqual([])
})

test('an answer arriving is a falling chime, heard once', () => {
  const fake = sound_fake()
  const chimes = new Chimes(fake.tones)
  chimes.read(0, [item('a')])
  expect(chimes.read(1, [item('a')])).toBe('answered')
  expect(fake.played).toEqual([...chime_notes.answered])
  expect(falls(fake.played)).toBe(true)
  expect(chimes.read(1, [item('a')])).toBeNull()
  expect(fake.played).toHaveLength(2)

  // Several answers at once are one chime.
  expect(chimes.read(4, [item('a')])).toBe('answered')
  expect(fake.played).toHaveLength(4)
})

test('an agent asking is a rising chime; the person answering it is silent', () => {
  const fake = sound_fake()
  const chimes = new Chimes(fake.tones)
  chimes.read(3, [item('a')])
  expect(chimes.read(3, [item('a', 'k1')])).toBe('asks')
  expect(fake.played).toEqual([...chime_notes.asks])
  expect(falls(fake.played)).toBe(false)
  expect(chimes.read(3, [item('a', 'k1')])).toBeNull()
  expect(chimes.read(3, [item('a')])).toBeNull()

  // The same request asking again is asking anew.
  expect(chimes.read(3, [item('a', 'k2')])).toBe('asks')
  expect(fake.played).toHaveLength(4)
})

test('a question outranks an answer that came with it', () => {
  expect(chime_due(heard_of(1, []), heard_of(2, [item('b', 'k')]))).toBe('asks')
  expect(chime_due(heard_of(2, [item('b', 'k')]), heard_of(1, []))).toBeNull()
  expect(chime_due(null, heard_of(2, [item('b', 'k')]))).toBeNull()
})

test('a press is what wakes the sound', () => {
  const fake = sound_fake()
  const chimes = new Chimes(fake.tones)
  chimes.wake()
  expect(fake.woken()).toBe(1)
})

const navigator_kept = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
afterEach(() => {
  if (navigator_kept) Object.defineProperty(globalThis, 'navigator', navigator_kept)
})

test('a chime leaves silent mode, and the music playing, as they are', async () => {
  const session = { type: 'auto' }
  Object.defineProperty(globalThis, 'navigator', {
    value: { audioSession: session },
    configurable: true,
  })
  const calls: string[] = []
  const node = () => ({
    gain: {
      value: 1,
      setValueAtTime: () => undefined,
      linearRampToValueAtTime: () => undefined,
    },
    connect: (to: unknown) => to,
    disconnect: () => undefined,
  })
  const audio = {
    state: 'suspended',
    currentTime: 0,
    destination: node(),
    resume: async () => void (audio.state = 'running'),
    createGain: node,
    createDynamicsCompressor: node,
    createOscillator: () => ({
      ...node(),
      type: 'sine',
      frequency: { value: 0 },
      onended: null,
      start: () => calls.push('start'),
      stop: () => undefined,
    }),
  }
  const chimes = new Chimes(chime_tones(() => audio as never))
  chimes.wake()
  await Promise.resolve()
  chimes.read(0, [])
  expect(chimes.read(1, [])).toBe('answered')
  expect(calls).toEqual(['start', 'start'])
  expect(session.type).toBe('auto')
})
