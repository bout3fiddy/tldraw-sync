// Voice in the composer. The microphone stands beside Send. Pressed, a row opens above the
// field and moves with the person's voice; the field, the attachment and Send stay where they
// are, so a picture can be attached and words typed while speaking. The same button pauses
// the recording and goes on with it: every part is one recording. Send takes it with
// whatever else is held, as one message, and the row's own cross lets only the recording go.
// No clock is shown, recording or after: the wave is the recording.
// The microphone is shown where this page can record, and where it could over a secure
// link, to say so; elsewhere Send stays alone.
// On a page that sketches the microphone is the pen's (`talk_take.ts`): it starts the page's
// take, pauses it and goes on with it, and the row moves with the take's sound, whichever of
// the two began it. What is said here is tied to what is drawn meanwhile, and the chat writes
// it along (`talk_card.tsx`). Send ends the take and sends it with all else held. A page with
// no take, the Mac's, records a voice message of its own.

import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { useValue } from 'tldraw'
import { AssertionError } from '../shared/assert'
import { voice_peak_max, voice_peaks_max } from '../shared/chat_voice'
import type { ChatProps } from './chat_pane'
import { icon_close_small, icon_microphone, icon_pause } from './icons'
import { TalkBoard, type TalkBoardValue } from './talk_board'
import { talk_start } from './tool_strip'
import {
  dead_text,
  levels_per_second,
  microphone_permission_read,
  prime_events,
  voice_ability,
  voice_record,
  VoiceError,
  type Recording,
} from './voice_record'

export type Voice = ReturnType<typeof use_voice>

const no_levels: readonly number[] = []
const insecure_text = 'Voice needs a secure link. Open this board over https, or on the Mac.'

type Phase = 'idle' | 'starting' | 'recording' | 'paused'

// One recording at a time, from the press that starts it to the end that keeps it or
// throws it away. The row opens with the press: its bars move once the microphone has opened
// and sound is being recorded.
function use_recorder({ composer, composer_props }: ChatProps) {
  const [phase, phase_set] = useState<Phase>('idle')
  const [trouble, trouble_set] = useState('')
  const [dead, dead_set] = useState(false)
  const recording = useRef<Recording | null>(null)
  const finish = useRef<(then?: () => void) => void>(() => undefined)

  // Counts the starts and the endings: a microphone that opens after its recording was
  // ended or thrown away finds the count moved on, and is closed.
  const turn = useRef(0)
  const ended = () => {
    const held = recording.current
    recording.current = null
    turn.current += 1
    phase_set('idle')
    dead_set(false)
    return held
  }

  // The recording is ended and becomes the composer's, and `then` follows, as a send does.
  finish.current = (then) => {
    const held = ended()

    if (held !== null) recording_keep(held, composer, then, trouble_set)
    // Sent before the microphone had opened: the rest goes, with nothing recorded.
    else then?.()
  }
  const start = async () => {
    const mine = (turn.current += 1)
    phase_set('starting')
    trouble_set('')

    try {
      const begun = await voice_record(composer_props.session, () => finish.current())

      if (turn.current !== mine) return begun.cancel()

      recording.current = begun
      phase_set('recording')
    } catch (error) {
      if (error instanceof AssertionError || !(error instanceof VoiceError)) throw error

      if (turn.current !== mine) return

      phase_set('idle')
      trouble_set(error.message)
    }
  }
  const discard = () => ended()?.cancel()

  use_watched(phase !== 'idle', () => dead_set(recording.current?.dead() ?? false))
  useEffect(() => discard, [])
  const said = trouble || (dead ? dead_text : null)
  const state = { phase, phase_set, said, trouble_set, recording }
  return { ...state, start, discard, finish: (then: () => void) => finish.current(then) }
}

const voice_names = {
  idle: 'Record a voice message',
  starting: 'Record a voice message',
  recording: 'Pause recording',
  paused: 'Continue recording',
} as const

const live_names = {
  idle: 'Recording',
  starting: 'Starting to record',
  recording: 'Recording',
  paused: 'Recording paused',
} as const

type Names = { readonly button: Record<Phase, string>; readonly row: Record<Phase, string> }

// The pen's microphone is named for talking while sketching, as the rail's cell is.
const pen_names: Names = {
  button: {
    idle: 'Talk while sketching',
    starting: 'Talk while sketching',
    recording: 'Pause talking',
    paused: 'Carry on talking',
  },
  row: { idle: 'Talking', starting: 'Starting to talk', recording: 'Talking', paused: 'Paused' },
}

const pen_phases = {
  idle: 'idle',
  starting: 'starting',
  running: 'recording',
  paused: 'paused',
} as const

// The microphone of a page that sketches: the take's controls, as the row and the button read
// them, and the pen taken up as its hold would. Null on a page with no take.
function use_pen(board: TalkBoardValue | null) {
  const take = board?.take ?? null
  const editor = board?.editor ?? null
  const talk = useValue('talk phase', () => take?.phase.get() ?? 'idle', [take])

  if (take === null || editor === null) return null

  const press = () => {
    if (talk === 'idle') talk_start(editor, take)
    else if (talk === 'running') take.pause()
    else if (talk === 'paused') take.resume()
  }
  return {
    phase: pen_phases[talk],
    names: pen_names,
    open: talk !== 'idle',
    press,
    discard: null,
    send: take.stop,
    // Ends the take, which then waits with the others, and sends them as `send` would.
    kept_then: (send: () => void) => {
      take.stop()
      send()
    },
    primes: { ...prime_events, onPointerDown: take.prime },
    levels: take.levels,
    pauses: take.pauses,
  }
}

export function use_voice(props: ChatProps) {
  const pen = use_pen(useContext(TalkBoard))
  const voice = use_recording(props)

  if (pen === null) return voice

  const { primes, ...controls } = pen
  const press = voice.ability === 'insecure' ? voice.press : pen.press
  const primed = voice.ability === 'ready' && !pen.open && !voice.blocked ? primes : {}
  return { ...voice, ...controls, press, primed }
}

function use_recording(props: ChatProps) {
  const { composer, composer_props } = props
  const ability = useMemo(voice_ability, [])
  useEffect(() => void microphone_permission_read(), [])
  const recorder = use_recorder(props)
  const { phase, recording } = recorder
  const attached = composer.voice ?? composer.pending?.voice
  const blocked =
    !composer.readable || composer.busy || !!composer.pending || !composer_props.linked
  const press = () => {
    if (ability === 'insecure') return recorder.trouble_set(insecure_text)

    if (phase === 'idle' && !attached) void recorder.start()

    if (phase !== 'recording' && phase !== 'paused') return

    // The same press holds the recording where it is, and goes on with it.
    recording.current?.[phase === 'recording' ? 'pause' : 'resume']()
    recorder.phase_set(phase === 'recording' ? 'paused' : 'recording')
  }

  // The microphone is asked for as a press that will start a recording comes down.
  const primes = ability === 'ready' && phase === 'idle' && !attached && !blocked
  const names: Names = { button: voice_names, row: live_names }
  const open = phase !== 'idle'
  const controls = { ability, phase, names, open, press, discard: recorder.discard }
  return {
    ...controls,
    send: () => recorder.finish(composer.send),
    // Ends the recording and keeps it with the message, then sends it as `send` would.
    kept_then: (send: () => void) => recorder.finish(send),
    primed: primes ? prime_events : {},
    blocked,
    held: attached,
    sending: composer.busy || !!composer.pending,
    remove: () => composer.voice_set(undefined),
    levels: () => recording.current?.levels ?? no_levels,
    pauses: () => recording.current?.pauses ?? no_levels,
    caption: recorder.said,
  }
}

// A stopped recording becomes the composer's, and is sent at once when that was asked.
function recording_keep(
  held: Recording,
  composer: ChatProps['composer'],
  then: (() => void) | undefined,
  trouble_set: (text: string) => void,
) {
  held.finish().then(
    (voice) => {
      composer.voice_set(voice)

      // Where it cannot go now, it is held like any stopped recording.
      then?.()
    },
    (error) => {
      if (!(error instanceof VoiceError)) throw error

      trouble_set(error.message)
    },
  )
}

// Whether the microphone gives sound, read from the recording while its row is open.
function use_watched(running: boolean, read: () => void) {
  const latest = useRef(read)
  latest.current = read
  useEffect(() => {
    if (!running) return

    const timer = window.setInterval(() => latest.current(), 250)
    return () => window.clearInterval(timer)
  }, [running])
}



// One button: it starts a recording, pauses it, and goes on with it.
export function VoiceButton({ voice }: { voice: Voice }) {
  return (
    <button
      type="button"
      className="chat__voice"
      aria-label={voice.names.button[voice.phase]}
      data-open={voice.open}
      disabled={voice.blocked || voice.phase === 'starting'}
      onClick={voice.press}
      {...voice.primed}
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
    <span
      className="chat__wave"
      data-live="true"
      data-paused={voice.phase === 'paused'}
      aria-hidden="true"
    >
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

  return (
    <div className="chat__take" role="group" aria-label="Voice message">
      <Wave peaks={voice.held.peaks ?? flat} />
      <button
        type="button"
        className="chat__voice chat__voice--quiet"
        aria-label="Remove voice message"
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
  return (
    <div
      className="chat__take"
      role="group"
      aria-label={voice.names.row[voice.phase]}
      data-paused={paused}
    >
      <LiveWave voice={voice} />
      {voice.discard !== null && (
        <button
          type="button"
          className="chat__voice chat__voice--quiet"
          aria-label="Discard recording"
          onClick={voice.discard}
        >
          {icon_close_small}
        </button>
      )}
    </div>
  )
}
