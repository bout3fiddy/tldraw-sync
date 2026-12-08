// The sound of a board's scripts on this page (`shared/board_script.ts`). A script asks for a
// tone and the page makes it: one oscillator, shaped so that it neither clicks nor exceeds
// the loudness all scripts share. Nothing is loaded or sent, and nothing exists until the
// person here has pressed something while a script runs: a browser gives a page no sound
// before that. A tone asked for while the page cannot be heard is dropped, not kept for
// later, except in the moment a press is still waking the sound: that press is answered.

import { assert } from '../shared/assert'
import { script_tones_max, type Tone } from '../shared/board_script'

// What a tone needs of the browser. A test gives its own.
export type Audio = Pick<
  AudioContext,
  | 'state'
  | 'currentTime'
  | 'destination'
  | 'resume'
  | 'createGain'
  | 'createOscillator'
  | 'createDynamicsCompressor'
>

type Voice = { readonly oscillator: OscillatorNode; readonly level: GainNode }

// Every script's tones pass one level and one limiter: many at once grow no louder than one.
const level_all = 0.5
const attack_seconds = 0.01
const release_seconds = 0.03

function audio_make(): Audio | null {
  const Context =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  return Context === undefined ? null : new Context()
}

// An iPad in silent mode mutes a page's tones unless the page says that it plays sound. Said
// while a tone is held and taken back when none is: a page that says so stops music the
// person has playing, and is given no microphone. What another part of the page has said,
// such as a recording being made, is left as it is.
type Session = { type: string }
const session_now = (): Session | undefined =>
  (globalThis.navigator as { audioSession?: Session } | undefined)?.audioSession

export function session_say(sounding: boolean, session = session_now()): void {
  if (session === undefined) return

  if (sounding && session.type === 'auto') session.type = 'playback'

  if (!sounding && session.type === 'playback') session.type = 'auto'
}

export class Tones {
  private audio: Audio | null = null
  private out: AudioNode | null = null
  private waking = false
  private readonly voices = new Map<string, Set<Voice>>()

  constructor(
    private readonly make: () => Audio | null = audio_make,
    private readonly say: (sounding: boolean) => void = session_say,
  ) {}

  // Called from a press, which is what lets a page be heard.
  wake(): void {
    if (this.audio === null) {
      this.audio = this.make()

      if (this.audio === null) return

      const limiter = this.audio.createDynamicsCompressor()
      const level = this.audio.createGain()
      level.gain.value = level_all
      level.connect(limiter).connect(this.audio.destination)
      this.out = level
    }

    if (this.audio.state !== 'suspended' || this.waking) return

    const woken = () => {
      this.waking = false
    }
    this.waking = true
    this.audio.resume().then(woken, woken)
  }

  // Sounds a tone for its owner, or does not: false when this page cannot be heard yet or
  // the owner already holds all the tones it may. A fade, in seconds, lets the tone die away
  // like a struck bell instead of ending at once.
  play(owner: string, tone: Tone, fade?: number): boolean {
    const audio = this.audio
    const held = this.voices.get(owner) ?? new Set<Voice>()
    assert(tone.for > 0 && tone.gain >= 0 && tone.gain <= 1, 'a tone is checked before it sounds')
    assert(fade === undefined || fade > 0, 'a fade takes time')

    if (audio === null || this.out === null) return false

    if (audio.state !== 'running' && !this.waking) return false

    if (held.size >= script_tones_max) return false

    this.say(true)
    const begin = audio.currentTime + tone.at
    const end = begin + tone.for
    const edge = Math.min(tone.for / 4, attack_seconds)
    const tail = Math.min(tone.for - edge, fade ?? Math.min(tone.for / 4, release_seconds))
    const oscillator = audio.createOscillator()
    const level = audio.createGain()
    const voice = { oscillator, level }
    oscillator.type = tone.wave
    oscillator.frequency.value = tone.hz
    level.gain.setValueAtTime(0, begin)
    level.gain.linearRampToValueAtTime(tone.gain, begin + edge)
    level.gain.setValueAtTime(tone.gain, end - tail)
    level.gain.linearRampToValueAtTime(0, end)
    oscillator.connect(level).connect(this.out)
    oscillator.onended = () => this.ended(owner, voice)
    oscillator.start(begin)
    oscillator.stop(end)
    this.voices.set(owner, held.add(voice))
    assert(held.size <= script_tones_max, 'a script holds a bounded number of tones')
    return true
  }

  // Silences a script at once: what sounds stops, and what waited never begins.
  hush(owner: string): void {
    for (const voice of this.voices.get(owner) ?? []) {
      voice.oscillator.onended = null
      voice.level.disconnect()
      voice.oscillator.stop()
    }

    this.voices.delete(owner)
    assert(!this.voices.has(owner), 'a hushed script holds no tone')

    if (this.voices.size === 0) this.say(false)
  }

  held(owner: string): number {
    return this.voices.get(owner)?.size ?? 0
  }

  private ended(owner: string, voice: Voice): void {
    voice.level.disconnect()
    const held = this.voices.get(owner)
    held?.delete(voice)

    if (held?.size === 0) this.voices.delete(owner)

    if (this.voices.size === 0) this.say(false)
  }
}
