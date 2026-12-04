// The sound of scripts. Goal: nothing is heard before a press, a tone is one bounded
// oscillator that ends by itself, a script holds a bounded number, and stopping a script
// silences it at once. Method: a browser's audio that only records what is asked of it.

import { expect, test } from 'bun:test'
import { script_tones_max, type Tone } from '../shared/board_script'
import { session_say, Tones, type Audio } from './script_tones'

type Call = [string, ...unknown[]]

function audio_fake(state: AudioContextState = 'suspended') {
  const calls: Call[] = []
  const oscillators: { onended: (() => void) | null; stopped: number[] }[] = []
  const node = (name: string) => {
    const made = {
      gain: {
        value: 1,
        setValueAtTime: (value: number, at: number) => calls.push([`${name}.set`, value, at]),
        linearRampToValueAtTime: (value: number, at: number) =>
          calls.push([`${name}.ramp`, value, at]),
      },
      connect: (to: unknown) => (calls.push([`${name}.connect`]), to),
      disconnect: () => calls.push([`${name}.disconnect`]),
    }
    return made
  }
  const audio = {
    state,
    currentTime: 10,
    destination: node('destination'),
    resume: async () => {
      calls.push(['resume'])
      audio.state = 'running'
    },
    createGain: () => node('gain'),
    createDynamicsCompressor: () => node('limiter'),
    createOscillator: () => {
      const oscillator = {
        ...node('oscillator'),
        type: 'sine',
        frequency: { value: 0 },
        onended: null as (() => void) | null,
        stopped: [] as number[],
        start: (at: number) =>
          calls.push(['start', oscillator.type, oscillator.frequency.value, at]),
        stop: (at?: number) => oscillator.stopped.push(at ?? -1),
      }
      oscillators.push(oscillator)
      return oscillator
    },
  }
  return { audio, calls, oscillators, made: () => audio as unknown as Audio }
}

const tone = (change: Partial<Tone> = {}): Tone => ({
  hz: 440,
  at: 0,
  for: 1,
  gain: 0.5,
  wave: 'sine',
  ...change,
})

test('nothing sounds, and no audio exists, before a press', async () => {
  const fake = audio_fake()
  let made = 0
  const session = { type: 'auto' }
  const tones = new Tones(
    () => (made++, fake.made()),
    (sounding) => session_say(sounding, session),
  )
  expect(tones.play('a', tone())).toBe(false)
  expect(made).toBe(0)

  // A press makes the audio and asks the browser to be heard. What that press set off is
  // taken while the browser wakes, and sounds as it does.
  let woken = () => {}
  fake.audio.resume = () => {
    fake.calls.push(['resume'])
    return new Promise<void>((resolve) => (woken = resolve))
  }
  tones.wake()
  tones.wake()
  expect(made).toBe(1)
  expect(fake.calls.filter(([name]) => name === 'resume')).toHaveLength(1)

  // Sounding over an iPad's silent mode is said by a tone, and not by the press: a script
  // that makes no sound leaves the person's music playing.
  expect(session.type).toBe('auto')
  expect(tones.play('a', tone())).toBe(true)
  expect(session.type).toBe('playback')

  // The browser did not wake: with no press pending, a silent page takes no tone.
  woken()
  await Promise.resolve()
  expect(tones.play('a', tone())).toBe(false)
  expect(fake.oscillators).toHaveLength(1)

  fake.audio.state = 'running'
  expect(tones.play('a', tone())).toBe(true)

  // Regression: the page went on saying it plays sound after the last tone, and an iPad
  // gives such a page no microphone. It is taken back when the last tone ends or is hushed.
  fake.oscillators[0]!.onended?.()
  expect(session.type).toBe('playback')
  tones.hush('a')
  expect(session.type).toBe('auto')

  // A recording being made has said its own: a tone neither changes that nor takes it back.
  session.type = 'play-and-record'
  expect(tones.play('a', tone())).toBe(true)
  tones.hush('a')
  expect(session.type).toBe('play-and-record')
  expect(new Tones(() => null).wake()).toBeUndefined()
})

test('a tone is one oscillator that rises, holds, falls and ends by itself', () => {
  const fake = audio_fake('running')
  const tones = new Tones(fake.made)
  tones.wake()
  fake.calls.length = 0
  expect(tones.play('a', tone({ hz: 262, at: 2, for: 1, gain: 0.8, wave: 'square' }))).toBe(true)
  expect(fake.calls).toContainEqual(['start', 'square', 262, 12])
  expect(fake.oscillators[0]!.stopped).toEqual([13])
  expect(fake.calls.filter(([name]) => name.startsWith('gain.'))).toEqual([
    ['gain.set', 0, 12],
    ['gain.ramp', 0.8, 12.01],
    ['gain.set', 0.8, 12.97],
    ['gain.ramp', 0, 13],
    ['gain.connect'],
  ])
  expect(tones.held('a')).toBe(1)

  // Ended, it is let go: a long-running script holds only what still sounds or waits.
  fake.oscillators[0]!.onended!()
  expect(tones.held('a')).toBe(0)
})

test('a script holds a bounded number of tones, and is silenced alone and at once', () => {
  const fake = audio_fake('running')
  const tones = new Tones(fake.made)
  tones.wake()

  for (let n = 0; n < script_tones_max; n++) expect(tones.play('a', tone({ at: n }))).toBe(true)

  expect(tones.play('a', tone())).toBe(false)
  expect(tones.play('b', tone())).toBe(true)
  expect(fake.oscillators).toHaveLength(script_tones_max + 1)

  tones.hush('a')
  expect(tones.held('a')).toBe(0)
  expect(tones.held('b')).toBe(1)
  const stopped = fake.oscillators.filter((oscillator) => oscillator.stopped.includes(-1))
  expect(stopped).toHaveLength(script_tones_max)
  expect(tones.play('a', tone())).toBe(true)
  tones.hush('none')
})
