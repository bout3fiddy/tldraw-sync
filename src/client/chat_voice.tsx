// Voice in the composer. The microphone stands where Send is while there is nothing to send.
// Pressed, the field becomes a strip that moves with the person's voice until they send it,
// stop or discard it. Sent from the strip it goes in one touch. Stopped, what was said is
// held in its own row above the field, drawn whole, to have words put beside it and be sent,
// or let go, from there. The microphone is shown where this page can record, and
// where it could over a secure link, to say so; elsewhere Send stays.

import { useEffect, useMemo, useRef, useState } from 'react'
import { AssertionError } from '../shared/assert'
import { voice_length, voice_peak_max, voice_peaks_max } from '../shared/chat_voice'
import type { ChatProps } from './chat_pane'
import { icon_close_small, icon_microphone, icon_send, icon_stop } from './icons'
import {
  levels_per_second,
  voice_ability,
  voice_record,
  VoiceError,
  type Recording,
} from './voice_record'

export type Voice = ReturnType<typeof use_voice>

const no_levels: readonly number[] = []
const insecure_text = 'Voice needs a secure link. Open this board over https, or on the Mac.'

export function use_voice({ composer, composer_props }: ChatProps) {
  const ability = useMemo(voice_ability, [])
  const [phase, phase_set] = useState<'idle' | 'starting' | 'recording'>('idle')
  const [seconds, seconds_set] = useState(0)
  const [trouble, trouble_set] = useState('')
  const recording = useRef<Recording | null>(null)
  const finish = useRef<(send?: boolean) => void>(() => undefined)
  const attached = composer.voice ?? composer.pending?.voice
  const blocked =
    !composer.readable || composer.busy || !!composer.pending || !composer_props.linked

  finish.current = (send = false) => {
    const held = recording.current
    recording.current = null
    phase_set('idle')

    if (held !== null) recording_keep(held, composer, send, trouble_set)
  }
  const start = async () => {
    phase_set('starting')
    trouble_set('')

    try {
      recording.current = await voice_record(composer_props.session, () => finish.current())
      seconds_set(0)
      phase_set('recording')
    } catch (error) {
      if (error instanceof AssertionError || !(error instanceof VoiceError)) throw error

      phase_set('idle')
      trouble_set(error.message)
    }
  }
  const press = () => {
    if (ability === 'insecure') return trouble_set(insecure_text)

    if (phase === 'recording') return finish.current()

    if (phase === 'idle' && !attached) void start()
  }
  const discard = () => {
    recording.current?.cancel()
    recording.current = null
    phase_set('idle')
  }

  use_elapsed(phase === 'recording', seconds_set)
  useEffect(() => () => recording.current?.cancel(), [])

  const controls = { ability, phase, press, discard, send: () => finish.current(true) }
  return {
    ...controls,
    blocked,
    held: attached,
    sending: composer.busy || !!composer.pending,
    remove: () => composer.attach({}),
    said: voice_length(seconds),
    levels: () => recording.current?.levels ?? no_levels,
    caption: trouble || null,
  }
}

// A stopped recording becomes the composer's, and is sent at once when that was asked.
function recording_keep(
  held: Recording,
  composer: ChatProps['composer'],
  send: boolean,
  trouble_set: (text: string) => void,
) {
  held.finish().then(
    (voice) => {
      composer.attach({ voice })

      // Where it cannot go now, it is held like any stopped recording.
      if (send) composer.send()
    },
    (error) => {
      if (!(error instanceof VoiceError)) throw error

      trouble_set(error.message)
    },
  )
}

// The time said so far, while recording.
function use_elapsed(running: boolean, show: (seconds: number) => void) {
  useEffect(() => {
    if (!running) return

    const began_ms = performance.now()
    const timer = window.setInterval(() => show((performance.now() - began_ms) / 1000), 500)
    return () => window.clearInterval(timer)
  }, [running, show])
}

export function VoiceButton({ voice }: { voice: Voice }) {
  const recording = voice.phase === 'recording'
  return (
    <button
      type="button"
      className="chat__voice"
      aria-label={recording ? 'Stop recording' : 'Record a voice message'}
      aria-pressed={recording}
      disabled={voice.blocked || voice.phase === 'starting'}
      onClick={voice.press}
    >
      {recording ? icon_stop : icon_microphone}
    </button>
  )
}

// One bar for each step of loudness, as tall as it was loud. Quiet is a dot, not a gap, so
// a pause still reads as time.
const bar = (level: number, key: number) => (
  <i key={key} data-quiet={level < 0.06} style={{ height: `${Math.round(level * 100)}%` }} />
)

// A whole recording, drawn from the steps kept with it.
export function Wave({ peaks }: { peaks: readonly number[] }) {
  return (
    <span className="chat__wave" aria-hidden="true">
      {peaks.map((peak, index) => bar(peak / voice_peak_max, index))}
    </span>
  )
}

// More bars than the widest composer shows: the strip is cut at its left edge.
const live_bars = 160

// The strip while recording: the newest sound enters at the right and walks left.
function LiveWave({ voice }: { voice: Voice }) {
  const [, redraw] = useState(0)

  useEffect(() => {
    const timer = window.setInterval(() => redraw((n) => n + 1), 1000 / levels_per_second)
    return () => window.clearInterval(timer)
  }, [])

  const levels = voice.levels()
  const first = Math.max(0, levels.length - live_bars)
  const waiting = Array.from({ length: Math.max(0, live_bars - levels.length) }, (_, index) =>
    bar(0, -1 - index),
  )
  return (
    <span className="chat__wave" data-live="true" aria-hidden="true">
      {waiting}
      {levels.slice(first).map((level, index) => bar(level, first + index))}
    </span>
  )
}

// The composer while recording: let it go, watch it, stop and keep it, or send it as it is.
export function VoiceStrip({ voice }: { voice: Voice }) {
  return (
    <>
      <button
        type="button"
        className="chat__voice chat__voice--quiet"
        aria-label="Discard recording"
        onClick={voice.discard}
      >
        {icon_close_small}
      </button>
      <LiveWave voice={voice} />
      <span className="chat__voice-time" role="timer" aria-label={`Recording ${voice.said}`}>
        {voice.said}
      </span>
      <VoiceButton voice={voice} />
      <button
        type="button"
        className="chat__send"
        aria-label="Send recording"
        disabled={voice.blocked}
        onClick={voice.send}
      >
        <span className="chat__send-plate">{icon_send}</span>
      </button>
    </>
  )
}

const flat = Array.from({ length: voice_peaks_max }, () => 0)

// What was said, held above the field until it is sent.
export function VoiceTake({ voice }: { voice: Voice }) {
  if (!voice.held) return null

  const length = voice_length(voice.held.seconds)
  return (
    <div className="chat__take" role="group" aria-label={`Voice message ${length}`}>
      <Wave peaks={voice.held.peaks ?? flat} />
      <span className="chat__voice-time">{length}</span>
      <button
        type="button"
        className="chat__voice chat__voice--quiet"
        aria-label={`Remove voice message ${length}`}
        disabled={voice.sending}
        onClick={voice.remove}
      >
        {icon_close_small}
      </button>
    </div>
  )
}
