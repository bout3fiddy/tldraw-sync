// Voice in the composer. The microphone stands beside Send. Pressed, a row opens above the
// field and moves with the person's voice; the field, the attachment and Send stay where they
// are, so a picture can be attached and words typed while speaking. The same button pauses
// the recording and goes on with it: every part is one recording. Send takes it with
// whatever else is held, as one message, and the row's own cross lets only the recording go.
// The microphone is shown where this page can record, and where it could over a secure
// link, to say so; elsewhere Send stays alone.

import { useEffect, useMemo, useRef, useState } from 'react'
import { AssertionError } from '../shared/assert'
import { voice_length, voice_peak_max, voice_peaks_max } from '../shared/chat_voice'
import type { ChatProps } from './chat_pane'
import { icon_close_small, icon_microphone, icon_pause } from './icons'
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

type Phase = 'idle' | 'starting' | 'recording' | 'paused'

export function use_voice({ composer, composer_props }: ChatProps) {
  const ability = useMemo(voice_ability, [])
  const [phase, phase_set] = useState<Phase>('idle')
  const [seconds, seconds_set] = useState(0)
  const [trouble, trouble_set] = useState('')
  const recording = useRef<Recording | null>(null)
  const finish = useRef<(send?: boolean) => void>(() => undefined)
  const attached = composer.voice ?? composer.pending?.voice
  const blocked =
    !composer.readable || composer.busy || !!composer.pending || !composer_props.linked

  // The recording is ended and becomes the composer's: sent at once when that was asked.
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

    if (phase === 'idle' && !attached) void start()

    if (phase !== 'recording' && phase !== 'paused') return

    // The same press holds the recording where it is, and goes on with it.
    recording.current?.[phase === 'recording' ? 'pause' : 'resume']()
    phase_set(phase === 'recording' ? 'paused' : 'recording')
  }
  const discard = () => {
    recording.current?.cancel()
    recording.current = null
    phase_set('idle')
  }
  const open = phase === 'recording' || phase === 'paused'

  use_elapsed(open, () => seconds_set(recording.current?.seconds() ?? 0))
  useEffect(() => () => recording.current?.cancel(), [])

  const controls = { ability, phase, open, press, discard, send: () => finish.current(true) }
  return {
    ...controls,
    blocked,
    held: attached,
    sending: composer.busy || !!composer.pending,
    remove: () => composer.voice_set(undefined),
    said: voice_length(seconds),
    levels: () => recording.current?.levels ?? no_levels,
    pauses: () => recording.current?.pauses ?? no_levels,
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
      composer.voice_set(voice)

      // Where it cannot go now, it is held like any stopped recording.
      if (send) composer.send()
    },
    (error) => {
      if (!(error instanceof VoiceError)) throw error

      trouble_set(error.message)
    },
  )
}

// The time said so far, read from the recording while its row is open.
function use_elapsed(running: boolean, read: () => void) {
  const latest = useRef(read)
  latest.current = read
  useEffect(() => {
    if (!running) return

    const timer = window.setInterval(() => latest.current(), 250)
    return () => window.clearInterval(timer)
  }, [running])
}

const voice_names = {
  idle: 'Record a voice message',
  starting: 'Record a voice message',
  recording: 'Pause recording',
  paused: 'Continue recording',
} as const

// One button: it starts a recording, pauses it, and goes on with it.
export function VoiceButton({ voice }: { voice: Voice }) {
  return (
    <button
      type="button"
      className="chat__voice"
      aria-label={voice_names[voice.phase]}
      data-open={voice.open}
      disabled={voice.blocked || voice.phase === 'starting'}
      onClick={voice.press}
    >
      {voice.phase === 'recording' ? icon_pause : icon_microphone}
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

// The row while recording: the newest sound enters at the right and walks left, a small gap
// stands where the person paused, and a line stands at the end while sound is still coming.
function LiveWave({ voice }: { voice: Voice }) {
  const [, redraw] = useState(0)
  const live = voice.phase === 'recording'

  useEffect(() => {
    if (!live) return

    const timer = window.setInterval(() => redraw((n) => n + 1), 1000 / levels_per_second)
    return () => window.clearInterval(timer)
  }, [live])

  const levels = voice.levels()
  const pauses = new Set(voice.pauses())
  const first = Math.max(0, levels.length - live_bars)
  const waiting = Array.from({ length: Math.max(0, live_bars - levels.length) }, (_, index) =>
    bar(0, -1 - index),
  )
  return (
    <span className="chat__wave" data-live="true" data-paused={!live} aria-hidden="true">
      {waiting}
      {levels.slice(first).flatMap((level, index) => {
        const at = first + index
        const gap = pauses.has(at) && at > first
        return gap ? [<b key={`p${at}`} />, bar(level, at)] : [bar(level, at)]
      })}
      {live && <em />}
    </span>
  )
}

const flat = Array.from({ length: voice_peaks_max }, () => 0)

// What is being said, or was, in its own row above the field until it is sent.
export function VoiceTake({ voice }: { voice: Voice }) {
  if (voice.open) return <VoiceLive voice={voice} />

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

function VoiceLive({ voice }: { voice: Voice }) {
  const paused = voice.phase === 'paused'
  const name = paused ? `Recording paused at ${voice.said}` : `Recording ${voice.said}`
  return (
    <div className="chat__take" role="group" aria-label="Recording" data-paused={paused}>
      <LiveWave voice={voice} />
      <span className="chat__voice-time" role="timer" aria-label={name}>
        {paused ? `Paused · ${voice.said}` : voice.said}
      </span>
      <button
        type="button"
        className="chat__voice chat__voice--quiet"
        aria-label="Discard recording"
        onClick={voice.discard}
      >
        {icon_close_small}
      </button>
    </div>
  )
}
