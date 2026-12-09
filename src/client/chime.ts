// The board's two sounds, and nothing else on it makes one: a soft fall of two notes when an
// agent's answer arrives, and a soft rise when an agent asks the person something before it
// goes on. Both say "look at the board", since an agent works while the person looks away.
// They pass the board's tone maker (`script_tones.ts`), quietly, and follow silent mode: unlike
// a script, a chime never says the page plays sound, so it stops no music and a silent iPad
// stays silent. A page is heard only once the person has touched it, and only while it is open.
// A device may turn them off for itself, in Settings.

import type { ChatItem } from '../shared/board_chat'
import type { Tone } from '../shared/board_script'
import { Tones, type Audio } from './script_tones'

export type Chime = 'answered' | 'asks'

// What a page has heard of its board: how many answers, and which questions are open.
export type Heard = { readonly answers: number; readonly questions: ReadonlySet<string> }

export function heard_of(answers: number, items: readonly ChatItem[]): Heard {
  const questions = new Set<string>()

  for (const item of items) {
    if (item.question) questions.add(`${item.id} ${item.question.key}`)
  }

  return { answers, questions }
}

// The chime a change calls for. The first read is what was already there, not news. A question
// outranks an answer that came with it: the question waits on the person.
export function chime_due(before: Heard | null, now: Heard): Chime | null {
  if (before === null) return null

  for (const key of now.questions) {
    if (!before.questions.has(key)) return 'asks'
  }

  return now.answers > before.answers ? 'answered' : null
}

// Two notes a fourth apart, each dying away: falling, a matter settles; rising, a question.
const low_hz = 659.25
const high_hz = 880
const fade_seconds = 0.4
const note = (hz: number, at: number): Tone => ({ hz, at, for: 0.45, gain: 0.18, wave: 'sine' })
export const chime_notes: Readonly<Record<Chime, readonly Tone[]>> = {
  answered: [note(high_hz, 0), note(low_hz, 0.14)],
  asks: [note(low_hz, 0), note(high_hz, 0.14)],
}

// A tone maker that never says the page plays sound.
export const chime_tones = (make?: () => Audio | null) => new Tones(make, () => undefined)

const chime_key = 'tldraw-sync.chime'

// The chime sounds unless this device has turned it off. A browser that keeps nothing chimes.
export function chime_on(): boolean {
  try {
    return window.localStorage.getItem(chime_key) !== 'off'
  } catch {
    return true
  }
}

export function chime_set(on: boolean): void {
  try {
    if (on) window.localStorage.removeItem(chime_key)
    else window.localStorage.setItem(chime_key, 'off')
  } catch {
    // Nothing is kept: the chime stays as it was.
  }
}

// One per page, whichever board it shows: its audio is made at the first touch and kept.
const page_tones = chime_tones()

export class Chimes {
  private heard: Heard | null = null

  constructor(private readonly tones: Tones = page_tones) {}

  // Called from a press, which is what lets a page be heard.
  wake(): void {
    this.tones.wake()
  }

  // Reads the board's chat as the page holds it, and sounds what has changed, if it calls for
  // a chime. Several answers at once are one chime.
  read(answers: number, items: readonly ChatItem[]): Chime | null {
    const now = heard_of(answers, items)
    const due = chime_due(this.heard, now)
    this.heard = now

    if (due === null || !chime_on()) return null

    for (const tone of chime_notes[due]) this.tones.play('chime', tone, fade_seconds)

    return due
  }
}
