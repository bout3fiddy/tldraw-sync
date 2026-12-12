// The landing page's cast, in the app: the fern, the bird, and the cat with the person. Each
// figure plays its loop and answers a tap in its own voice, as on the site (site/site.js), the
// voices sounded by the board's own tone maker. They stand at the guest's door.

import type { KeyboardEvent } from 'react'
import { assert } from '../shared/assert'
import { script_tones_max, type Tone } from '../shared/board_script'
import { cast_art } from './cast_art'
import { Tones } from './script_tones'
import './cast.css'

export type CastWho = keyof typeof cast_art

// The site's voices as notes: a glide is a run of short steps between its two pitches.
const note = (hz: number, at: number, length: number, gain: number): Tone => ({
  hz,
  at,
  for: length,
  gain,
  wave: 'sine',
})
const glide = (from: number, to: number, length: number, at: number): Tone[] => {
  const steps = 5
  return Array.from({ length: steps }, (_, step) =>
    note(
      from * (to / from) ** (step / (steps - 1)),
      at + (length * step) / steps,
      length / steps,
      0.07,
    ),
  )
}
const chord = (notes: readonly number[], gap: number, length: number, gain: number) =>
  notes.map((hz, step) => note(hz, step * gap, length, gain))

export const cast_voices: Readonly<Record<string, readonly Tone[]>> = {
  plant: chord([440, 554.37, 659.25, 880, 1108.73], 0.065, 0.12, 0.16),
  bird: [...glide(1500, 2300, 0.12, 0), ...glide(1700, 2600, 0.12, 0.15)],
  cat: [...glide(760, 1180, 0.16, 0), ...glide(1180, 820, 0.24, 0.15)],
  person: chord([523.25, 659.25, 783.99, 1046.5], 0.08, 0.55, 0.11),
}

// One per page: its audio is made at the first tap, which is what lets a page be heard.
const cast_tones = new Tones()

function poke(target: EventTarget | null): void {
  const figure = target instanceof Element ? target.closest<SVGGElement>('.cast__who') : null

  if (figure === null) return

  const voice = figure.dataset.voice ?? ''
  const tones = cast_voices[voice] ?? []
  assert(tones.length <= script_tones_max, 'a voice is a bounded number of tones')
  figure.classList.remove('poke')
  void figure.getBoundingClientRect()
  figure.classList.add('poke')
  cast_tones.wake()

  for (const tone of tones) cast_tones.play(`cast ${voice}`, tone)
}

export function Cast({ who, className }: { who: CastWho; className?: string }) {
  const art = cast_art[who]
  const key_down = (event: KeyboardEvent<SVGSVGElement>) => {
    if (event.key !== 'Enter' && event.key !== ' ') return

    event.preventDefault()
    poke(event.target)
  }
  return (
    <svg
      className={['cast', `cast--${who}`, className].filter(Boolean).join(' ')}
      viewBox={art.view_box}
      onPointerDown={(event) => poke(event.target)}
      onKeyDown={key_down}
      onAnimationEnd={(event) => {
        if (event.animationName === 'cast-poke' && event.target instanceof Element)
          event.target.classList.remove('poke')
      }}
      dangerouslySetInnerHTML={{ __html: art.inner }}
    />
  )
}
