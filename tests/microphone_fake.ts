// A make-believe microphone for a page under test: a tone the test turns on and off, which
// can be made slow to open, and which counts the tracks it has handed out that are still
// live. Nothing is recorded from the machine.

import type { Page } from '@playwright/test'

type Voice = {
  open_ms: number
  asked: number
  say: (on: boolean) => void
  dead: (on: boolean) => void
  mute: () => void
  wake: () => Promise<void>
  live: () => number
}

export async function microphone_fake(page: Page) {
  await page.evaluate(() => {
    const context = new AudioContext()
    const out = context.createMediaStreamDestination()
    const gain = context.createGain()
    const tone = context.createOscillator()
    const given: MediaStreamTrack[] = []

    // An open microphone is never without sound: the room is there, far below a voice.
    const room = context.createGain()
    room.gain.value = 0.001
    tone.connect(room).connect(out)
    gain.gain.value = 0
    tone.frequency.value = 220
    tone.connect(gain).connect(out)
    tone.start()
    const voice: Voice = {
      open_ms: 0,
      asked: 0,
      say: (on) => {
        gain.gain.value = on ? 0.5 : 0
      },
      dead: (on) => {
        room.gain.value = on ? 0 : 0.001
      },
      // As an iPad mutes what the page holds when something else takes the microphone.
      mute: () => {
        for (const track of given) Object.defineProperty(track, 'muted', { get: () => true })
      },
      wake: () => context.resume(),
      live: () => given.filter((track) => track.readyState === 'live').length,
    }
    navigator.mediaDevices.getUserMedia = async () => {
      voice.asked += 1
      await new Promise((resolve) => setTimeout(resolve, voice.open_ms))
      const stream = out.stream.clone()
      given.push(...stream.getTracks())
      return stream
    }
    Object.assign(window, { voice })
  })
}

export const say = (page: Page, on: boolean) =>
  page.evaluate((loud) => (window as unknown as { voice: Voice }).voice.say(loud), on)

// A microphone that is handed over and gives nothing, as one muted at the headphones.
export const microphone_dead = (page: Page, on: boolean) =>
  page.evaluate((mute) => (window as unknown as { voice: Voice }).voice.dead(mute), on)

// Every microphone handed out so far is muted by the device, though still live.
export const microphone_muted = (page: Page) =>
  page.evaluate(() => (window as unknown as { voice: Voice }).voice.mute())

// After a press: the tone may sound. Not waited for, since it can take longer than a press.
export const microphone_wake = (page: Page) =>
  page.evaluate(() => {
    void (window as unknown as { voice: Voice }).voice.wake()
  })

// How long the make-believe microphone takes to open from now on.
export const microphone_slow = (page: Page, open_ms: number) =>
  page.evaluate((ms) => {
    ;(window as unknown as { voice: Voice }).voice.open_ms = ms
  }, open_ms)

// Tracks handed out and not yet stopped, and how often the microphone has been asked for.
export const microphone_state = (page: Page) =>
  page.evaluate(() => {
    const { live, asked } = (window as unknown as { voice: Voice }).voice
    return { live: live(), asked }
  })

// Presses `press` and gives the milliseconds from the press coming down to `selector` being
// on the page, measured in the page.
export async function press_to_shown(page: Page, selector: string, press: () => Promise<void>) {
  await page.evaluate((shown) => {
    const timed = new Promise<number>((resolve) => {
      let down_ms = 0
      const seen = new MutationObserver(() => {
        if (down_ms === 0 || document.querySelector(shown) === null) return

        seen.disconnect()
        resolve(performance.now() - down_ms)
      })
      seen.observe(document.body, { subtree: true, childList: true, attributes: true })
      const down = () => {
        down_ms = performance.now()
      }
      addEventListener('pointerdown', down, { capture: true, once: true })
    })
    Object.assign(window, { press_timed: timed })
  }, selector)
  await press()
  return page.evaluate(() => (window as unknown as { press_timed: Promise<number> }).press_timed)
}
