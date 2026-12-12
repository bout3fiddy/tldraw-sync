import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { script_tones_max } from '../shared/board_script'
import { cast_voices } from './cast'
import { cast_art } from './cast_art'

const site = readFileSync(join(import.meta.dir, '../../site/index.html'), 'utf8')

// The art breaks long lines at a space inside a tag, so the two are compared by their words and
// marks, with each run of white space as one.
const spaced = (markup: string) => markup.replace(/\s+/g, ' ').trim()

test('the door draws the cast the landing page draws', () => {
  for (const [who, art] of Object.entries(cast_art)) {
    const found = site.match(
      new RegExp(`<svg class="cast cast--${who}" viewBox="([^"]+)">([\\s\\S]*?)\\n\\s*</svg>`),
    )
    expect(found, who).not.toBeNull()
    expect(art.view_box).toBe(found![1]!)
    expect(spaced(art.inner)).toBe(spaced(found![2]!))
  }
})

test('each figure that can be tapped has a voice, and every voice can sound', () => {
  const markup = Object.values(cast_art)
    .map((art) => art.inner)
    .join('')
  const voiced = [...markup.matchAll(/data-voice="(\w+)"/g)]
  expect(voiced.length).toBe(4)

  for (const [, voice] of voiced) {
    const tones = cast_voices[voice!]
    expect(tones?.length, voice).toBeGreaterThan(0)
    expect(tones!.length).toBeLessThanOrEqual(script_tones_max)

    for (const tone of tones!) {
      expect(tone.for).toBeGreaterThan(0)
      expect(tone.gain).toBeGreaterThan(0)
      expect(tone.gain).toBeLessThanOrEqual(1)
      expect(tone.at).toBeGreaterThanOrEqual(0)
    }
  }
})
