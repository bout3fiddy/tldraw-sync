// The microphone, where Send is while there is nothing to send. One press starts recording
// and the next ends it and attaches what was said, which is then sent, or removed, as any
// attachment is. It is shown where this page can record, and where it could over a secure
// link, to say so; elsewhere Send stays.

import { useEffect, useMemo, useRef, useState } from 'react'
import { AssertionError } from '../shared/assert'
import { voice_length } from '../shared/chat_voice'
import type { ChatProps } from './chat_pane'
import { icon_microphone, icon_stop } from './icons'
import { voice_ability, voice_record, VoiceError, type Recording } from './voice_record'

export type Voice = ReturnType<typeof use_voice>

export function use_voice({ composer, composer_props }: ChatProps) {
  const ability = useMemo(voice_ability, [])
  const [phase, phase_set] = useState<'idle' | 'starting' | 'recording'>('idle')
  const [seconds, seconds_set] = useState(0)
  const [trouble, trouble_set] = useState('')
  const recording = useRef<Recording | null>(null)
  const finish = useRef<() => void>(() => undefined)
  const attached = composer.voice ?? composer.pending?.voice
  const blocked =
    !composer.readable || composer.busy || !!composer.pending || !composer_props.linked

  finish.current = () => {
    const held = recording.current
    recording.current = null
    phase_set('idle')

    if (held === null) return

    held.finish().then(
      (voice) => composer.attach({ voice }),
      (error) => {
        if (!(error instanceof VoiceError)) throw error

        trouble_set(error.message)
      },
    )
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
    if (ability === 'insecure') {
      return trouble_set('Voice needs a secure link. Open this board over https, or on the Mac.')
    }

    if (phase === 'recording') return finish.current()

    if (phase === 'idle' && !attached) void start()
  }

  use_elapsed(phase === 'recording', seconds_set)
  useEffect(() => () => recording.current?.cancel(), [])

  const length = attached ? voice_length(attached.seconds) : ''
  const caption =
    phase === 'recording'
      ? `Recording ${voice_length(seconds)}`
      : trouble || (attached ? `Voice message ${length}` : null)
  return { ability, phase, press, blocked, attached: !!attached, length, caption }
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
