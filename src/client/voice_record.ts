// Recording what the person says, with the browser's own recorder. A page may use the
// microphone only where the browser calls it secure: on the Mac itself, or over https. The
// recording is kept as the browser wrote it, bounded in length and in bytes. Its sound also
// goes to the board a second at a time as it is recorded, so the agent's ear can hear it
// before it is sent (`server/voice_early.ts`); the message is the whole of it, sent once. It
// may be paused and gone on with: every part is the one recording, and only the time spoken
// counts toward its length.

import type { PointerEvent } from 'react'
import {
  voice_bits_per_second,
  voice_bytes_max,
  voice_container,
  voice_draft_valid,
  voice_peaks,
  voice_seconds_max,
  type VoiceDraft,
} from '../shared/chat_voice'
import { piece_bytes_max } from '../shared/take'
import { board_query } from '../shared/board_session'
import { whiteboard_path } from '../shared/whiteboard'
import { page_write } from './page_generation'
import { bytes_base64 } from './picture_attach'

// Written for the person recording: each says what to do next.
export class VoiceError extends Error {}

const opus = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus']
export const formats = [...opus, 'audio/webm']

// Whether this page can record here: it can, it could over a secure link, or it cannot.
export type VoiceAbility = 'ready' | 'insecure' | 'none'

export function voice_ability(): VoiceAbility {
  if (!window.isSecureContext) return 'insecure'

  const recorder = typeof MediaRecorder !== 'undefined'
  const format = recorder && formats.some((type) => MediaRecorder.isTypeSupported(type))
  return format && navigator.mediaDevices?.getUserMedia !== undefined ? 'ready' : 'none'
}

export type Recording = {
  // How loud it has been so far, each from 0 to 1, twenty to the second. It grows as the
  // person speaks, for drawing; it is empty where the browser cannot measure.
  levels: readonly number[]

  // Where in `levels` the person paused and went on.
  pauses: readonly number[]

  // How long has been said so far, not counting pauses.
  seconds: () => number

  // Whether the microphone has given nothing at all for a while.
  dead: () => boolean

  // Holds the recording where it is, and goes on with it.
  pause: () => void
  resume: () => void

  // Ends the recording and gives what was said.
  finish: () => Promise<VoiceDraft>

  // Ends it and keeps nothing.
  cancel: () => void
}

export const levels_per_second = 20

// A device can hand over a microphone that gives nothing. Its sound is not quiet but nought,
// which no open microphone gives for long. Seen on an iPad, on a page that had been open for
// hours: each microphone it opened was silent until the page was opened again. An iPad mutes
// a microphone the page holds when Siri, dictation, a call or another tab takes it, and may
// never give it back (`microphone_taken` opens a new one in its place).
const dead_seconds = 2
export const dead_text = 'The microphone gives no sound. Start again, or reload if it stays silent.'

// Listens beside the recorder to how loud the microphone is. Nothing here is kept but numbers.
export function meter(stream: MediaStream, live: () => boolean) {
  const levels: number[] = []
  const Context =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext

  if (Context === undefined) return { levels, stop: () => undefined, dead: () => false }

  const context = new Context()
  const analyser = context.createAnalyser()
  analyser.fftSize = 1024
  context.createMediaStreamSource(stream).connect(analyser)
  void context.resume()
  const wave = new Float32Array(analyser.fftSize)
  let nought = 0
  const timer = window.setInterval(() => {
    // A page may be refused sound until it is pressed again: until then nothing is measured.
    if (context.state !== 'running') return void context.resume()

    if (!live()) return

    analyser.getFloatTimeDomainData(wave)
    let peak = 0

    for (const sample of wave) peak = Math.max(peak, Math.abs(sample))

    nought = peak === 0 ? nought + 1 : 0

    // The root lifts ordinary speech, which sits well below full scale, into view.
    levels.push(Math.sqrt(Math.min(1, peak)))
  }, 1000 / levels_per_second)
  const stop = () => {
    window.clearInterval(timer)
    void context.close()
  }
  return { levels, stop, dead: () => nought >= dead_seconds * levels_per_second }
}

// An iPad gives no microphone to a page that has said it only plays sound, as a script's tone
// makes this page say (`script_tones.ts`). While recording the page says it does both, so a
// tone cannot take the microphone away; afterwards it says nothing, and the next tone speaks
// for itself. Returns the way back. One microphone may be let go while the next is already
// recording, as when a press slides off its button and comes again: only the last says nothing.
let sessions = 0

function session_record(): () => void {
  const session = (navigator as { audioSession?: { type: string } }).audioSession

  if (session === undefined) return () => undefined

  sessions += 1
  session.type = 'play-and-record'
  return () => {
    sessions -= 1

    if (sessions === 0) session.type = 'auto'
  }
}

// Whether asking for the microphone would show the person nothing: this page has had it, or
// its browser says it is allowed. No answer from an earlier load counts: an iPad keeps none for
// a board saved to the Home Screen, nor may Chrome there, and a page that went by one asked the
// person each time it was opened, as soon as the chat was, before anything was pressed. Where
// the browser may ask, nothing is opened before the press is a click; the browser asks then,
// and the recording starts with the answer.
let opened = false
let permission: PermissionStatus | null = null

const microphone_allowed = () => opened || permission?.state === 'granted'

// Asks the browser once how it stands. One that cannot say is taken not to allow it.
export async function microphone_permission_read(): Promise<void> {
  if (permission !== null || voice_ability() !== 'ready') return

  const name = 'microphone' as PermissionName
  permission = (await navigator.permissions?.query({ name }).catch(() => null)) ?? null
}

// An iPad may never answer a page that asks for the microphone before the page is on screen
// again, as the chat does the moment it is shown: a press waited on that answer for good, and
// the button stayed off until the page was loaded again. Where the person is asked nothing, an
// answer is waited for this long; one that comes later is closed.
export const opening_ms_max = 3000
export const late_text = 'The microphone did not start. Press again.'

const stream_stop = (stream: MediaStream) => {
  for (const track of stream.getTracks()) track.stop()
}

function in_time(asked: Promise<MediaStream>): Promise<MediaStream | null> {
  let timer = 0
  const late = new Promise<null>((resolve) => {
    timer = window.setTimeout(() => resolve(null), opening_ms_max)
  })
  return Promise.race([asked, late]).finally(() => window.clearTimeout(timer))
}

async function microphone(): Promise<MediaStream> {
  const unasked = microphone_allowed()
  const asked = navigator.mediaDevices.getUserMedia({ audio: true })

  try {
    const stream = unasked ? await in_time(asked) : await asked

    if (stream === null) {
      asked.then(stream_stop, () => undefined)
      throw new VoiceError(late_text)
    }

    opened = true
    return stream
  } catch (error) {
    if (error instanceof VoiceError) throw error

    const name = error instanceof DOMException ? error.name : ''

    if (name === 'NotFoundError') throw new VoiceError('No microphone found on this device.')

    if (name === 'NotAllowedError' || name === 'SecurityError') {
      opened = false
      throw new VoiceError('Allow the microphone for this page, then record again.')
    }

    // Allowed, and still not given: something else holds it, or the device refused.
    throw new VoiceError('The microphone did not start. Close what else uses it and try again.')
  }
}

// The microphone, with the way back to what the page said of its sound before. A recording
// that is done with it gives it back that way, and a microphone is kept open again for the
// next press where the chat asks for one (`microphone_keep`).
export async function microphone_held() {
  const session_back = session_record()

  try {
    const stream = await microphone()
    return {
      stream,
      session_back: () => {
        session_back()

        if (kept) microphone_prime()
      },
    }
  } catch (error) {
    session_back()
    throw error
  }
}

type Held = Awaited<ReturnType<typeof microphone_held>>

// A press is felt before it is a click. The microphone is asked for as the finger or the
// Pencil comes down on a button that records, so it is open, or nearly, by the time the
// press is a press. One is primed at a time; the recording that starts takes it over, and
// one that no recording takes is closed: when the press is cancelled or leaves its button,
// or after a moment with no start. Where the browser would first ask the person, nothing is
// primed: its question would take the press away.
const primed_ms_max = 4000

// A press that has lifted is a click at once or never. A finger may lift a little off its
// button and still click it, since the browser aims the click where the finger came down:
// the click takes the microphone, and a press that was no click lets it go a moment later.
const lifted_ms = 500
let primed: { opening: Promise<Held>; timer: number } | null = null

// An iPad takes most of a second to open its microphone, and a press can hide only the part
// of that it lasts. While the chat is open on a touch screen it holds one open, primed with no
// moment to end it, so a press records as it lands; one that a recording takes is opened
// again once that recording is done with it. Nothing is kept once the chat closes or the page
// is hidden.
let kept = false

const held_release = ({ stream, session_back }: Held) => {
  stream_stop(stream)
  session_back()
}

export function microphone_prime(): void {
  if (primed !== null || voice_ability() !== 'ready' || !microphone_allowed()) return

  const opening = microphone_held()
  const mine = { opening, timer: kept ? 0 : window.setTimeout(microphone_unprime, primed_ms_max) }
  primed = mine

  // A microphone refused here is said by the start that asks for it, or by nobody: none
  // stays primed, and the next press asks again.
  opening.catch(() => {
    if (primed !== mine) return

    window.clearTimeout(mine.timer)
    primed = null
  })
}

function microphone_lifted(): void {
  if (primed === null || kept) return

  window.clearTimeout(primed.timer)
  primed.timer = window.setTimeout(microphone_unprime, lifted_ms)
}

export function microphone_unprime(): void {
  const let_go = primed

  if (let_go === null || kept) return

  primed = null
  window.clearTimeout(let_go.timer)
  void let_go.opening.then(held_release, () => undefined)
}

// Keeps a microphone open for the next press, or no longer.
export function microphone_keep(on: boolean): void {
  if (kept === on) return

  kept = on

  if (!on) return microphone_unprime()

  if (primed !== null) window.clearTimeout(primed.timer)

  microphone_prime()
}

// The microphone for a recording that is starting: the one its press primed, or a new one.
// One kept open may since have been taken from the page: ended, or muted, as an iPad mutes it
// for Siri, dictation, a call or another tab, and may never give it back. One that never
// opened, as when it was asked for before the page was on screen, is asked for again by the
// press. In each a new one opens.
const sounding = ({ stream }: Held) =>
  stream.getAudioTracks().some((track) => track.readyState === 'live' && !track.muted)

export function microphone_taken(): Promise<Held> {
  const taken = primed

  if (taken === null) return microphone_held()

  primed = null
  window.clearTimeout(taken.timer)
  const taken_again = (held: Held) => {
    if (sounding(held)) return held

    held_release(held)
    const again = primed

    if (again === null) return microphone_held()

    primed = null
    window.clearTimeout(again.timer)
    return again.opening
  }
  return taken.opening.then(taken_again, () => microphone_held())
}

// On a button whose press starts a recording. By touch a browser says the pointer has left
// as the finger lifts, before it says click: only a pointer still pressed has left its button.
// Where it lifts is no guide to whether it clicks (`lifted_ms`).
export const prime_events = {
  onPointerDown: microphone_prime,
  onPointerLeave: ({ buttons }: PointerEvent) => {
    if (buttons !== 0) microphone_unprime()
  },
  onPointerUp: microphone_lifted,
  onPointerCancel: microphone_unprime,
} as const

// The recording's sound, sent to the board piece by piece as it is recorded, in order and one
// at a time. A piece the board does not take ends the sending: the message is then heard
// whole once it is sent, as it always could be.
function voice_early(session: string) {
  const draft = crypto.randomUUID()
  const url = `${whiteboard_path}voice/early?${board_query(session)}`
  let count = 0
  let broken = false
  let chain = Promise.resolve()
  const send = async (blob: Blob, n: number) => {
    if (broken) return

    const audio = bytes_base64(new Uint8Array(await blob.arrayBuffer()))
    const response = await page_write(url, {
      method: 'POST',
      body: JSON.stringify({ draft, n, audio }),
      headers: { 'content-type': 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    }).catch(() => null)
    broken ||= response?.ok !== true
  }
  return {
    add(blob: Blob) {
      if (broken || blob.size === 0 || blob.size > piece_bytes_max) return

      const n = count++
      chain = chain.then(() => send(blob, n))
    },
    // The draft a message names, when the board has had some of it.
    named: () => (count > 0 && !broken ? draft : undefined),
  }
}

// What was recorded, as the draft a message carries, or why it cannot be one.
async function voice_draft(
  session: string,
  parts: Blob[],
  seconds: number,
  levels: number[],
  early: string | undefined,
) {
  const data = new Uint8Array(await new Blob(parts).arrayBuffer())
  const type = voice_container(data)

  if (type === null || data.length === 0) throw new VoiceError('Nothing was recorded. Try again.')

  if (data.length > voice_bytes_max) {
    throw new VoiceError('This recording is too long to send. Record a shorter one.')
  }

  const length = Math.min(Math.max(seconds, 0.1), voice_seconds_max)
  const drawn = levels.length > 0 && { peaks: voice_peaks(levels) }
  const heard = early !== undefined && { early }
  const draft = { session, type, seconds: length, audio: bytes_base64(data), ...drawn, ...heard }

  if (!voice_draft_valid(draft, session)) throw new VoiceError('Cannot send this recording.')

  return draft as VoiceDraft
}

// Time spoken: it runs while the recording is live and stands still while it is paused.
function spoken_clock() {
  let spoken_ms = 0
  let live_since_ms: number | null = performance.now()
  const said_ms = () =>
    spoken_ms + (live_since_ms === null ? 0 : performance.now() - live_since_ms)
  return {
    said_ms,
    live: () => live_since_ms !== null,
    hold() {
      spoken_ms = said_ms()
      live_since_ms = null
    },
    go() {
      live_since_ms = performance.now()
    },
  }
}

// Starts recording. `full` is called when the recording has reached its length or size, for
// its holder to finish it.
export async function voice_record(session: string, full: () => void): Promise<Recording> {
  const format = formats.find((type) => MediaRecorder.isTypeSupported(type))

  if (format === undefined) {
    microphone_unprime()
    throw new VoiceError('This browser cannot record.')
  }

  const { stream, session_back } = await microphone_taken()
  const options = { mimeType: format, audioBitsPerSecond: voice_bits_per_second }
  const recorder = new MediaRecorder(stream, options)
  const [parts, pauses, early] = [[] as Blob[], [] as number[], voice_early(session)]
  let bytes = 0
  const clock = spoken_clock()
  const { levels, dead, stop } = meter(stream, clock.live)
  const said_ms = clock.said_ms
  const release = () => {
    window.clearInterval(limit)
    stop()

    for (const track of stream.getTracks()) track.stop()

    session_back()
  }
  const limit = window.setInterval(() => {
    if (said_ms() >= voice_seconds_max * 1000) full()
  }, 250)
  const pause = () => {
    if (!clock.live() || recorder.state !== 'recording') return

    clock.hold()
    recorder.pause()
    pauses.push(levels.length)
  }
  const resume = () => {
    if (clock.live() || recorder.state !== 'paused') return

    clock.go()
    recorder.resume()
  }
  recorder.ondataavailable = (event) => {
    parts.push(event.data)
    bytes += event.data.size
    early.add(event.data)

    // Stop while what is recorded still fits, with a second's worth to spare.
    if (bytes > voice_bytes_max - 2 * (voice_bits_per_second / 8)) full()
  }
  recorder.start(1000)

  const finish = async (): Promise<VoiceDraft> => {
    const seconds = Math.round(said_ms() / 100) / 10
    const ended = new Promise<void>((resolve) => (recorder.onstop = () => resolve()))

    if (recorder.state !== 'inactive') recorder.stop()

    await ended
    release()
    return voice_draft(session, parts, seconds, levels, early.named())
  }
  const cancel = () => {
    recorder.ondataavailable = null

    if (recorder.state !== 'inactive') recorder.stop()

    release()
  }
  const seconds = () => said_ms() / 1000
  return { levels, pauses, seconds, dead, pause, resume, finish, cancel }
}
