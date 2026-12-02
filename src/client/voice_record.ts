// Recording what the person says, with the browser's own recorder. A page may use the
// microphone only where the browser calls it secure: on the Mac itself, or over https. The
// recording is kept as the browser wrote it, bounded in length and in bytes, and leaves the
// device only when the person sends it.

import {
  voice_bits_per_second,
  voice_bytes_max,
  voice_container,
  voice_draft_valid,
  voice_seconds_max,
  type VoiceDraft,
} from '../shared/chat_voice'
import { bytes_base64 } from './picture_attach'

// Written for the person recording: each says what to do next.
export class VoiceError extends Error {}

const formats = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus', 'audio/webm']

// Whether this page can record here: it can, it could over a secure link, or it cannot.
export type VoiceAbility = 'ready' | 'insecure' | 'none'

export function voice_ability(): VoiceAbility {
  if (!window.isSecureContext) return 'insecure'

  const recorder = typeof MediaRecorder !== 'undefined'
  const format = recorder && formats.some((type) => MediaRecorder.isTypeSupported(type))
  return format && navigator.mediaDevices?.getUserMedia !== undefined ? 'ready' : 'none'
}

export type Recording = {
  // Ends the recording and gives what was said.
  finish: () => Promise<VoiceDraft>

  // Ends it and keeps nothing.
  cancel: () => void
}

async function microphone(): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: true })
  } catch (error) {
    const name = error instanceof DOMException ? error.name : ''

    if (name === 'NotFoundError') throw new VoiceError('No microphone found on this device.')

    throw new VoiceError('Allow the microphone for this page, then record again.')
  }
}

// Starts recording. `full` is called when the recording has reached its length or size, for
// its holder to finish it.
export async function voice_record(session: string, full: () => void): Promise<Recording> {
  const format = formats.find((type) => MediaRecorder.isTypeSupported(type))

  if (format === undefined) throw new VoiceError('This browser cannot record.')

  const stream = await microphone()
  const options = { mimeType: format, audioBitsPerSecond: voice_bits_per_second }
  const recorder = new MediaRecorder(stream, options)
  const parts: Blob[] = []
  const began_ms = performance.now()
  let bytes = 0
  const release = () => {
    window.clearTimeout(limit)

    for (const track of stream.getTracks()) track.stop()
  }
  const limit = window.setTimeout(full, voice_seconds_max * 1000)
  recorder.ondataavailable = (event) => {
    parts.push(event.data)
    bytes += event.data.size

    // Stop while what is recorded still fits, with a second's worth to spare.
    if (bytes > voice_bytes_max - 2 * (voice_bits_per_second / 8)) full()
  }
  recorder.start(1000)

  const finish = async (): Promise<VoiceDraft> => {
    const seconds = Math.round((performance.now() - began_ms) / 100) / 10
    const ended = new Promise<void>((resolve) => (recorder.onstop = () => resolve()))

    if (recorder.state !== 'inactive') recorder.stop()

    await ended
    release()
    const data = new Uint8Array(await new Blob(parts).arrayBuffer())
    const type = voice_container(data)

    if (type === null || data.length === 0) throw new VoiceError('Nothing was recorded. Try again.')

    if (data.length > voice_bytes_max) {
      throw new VoiceError('This recording is too long to send. Record a shorter one.')
    }

    const length = Math.min(Math.max(seconds, 0.1), voice_seconds_max)
    const draft = { session, type, seconds: length, audio: bytes_base64(data) }

    if (!voice_draft_valid(draft, session)) throw new VoiceError('Cannot send this recording.')

    return draft
  }
  const cancel = () => {
    recorder.ondataavailable = null

    if (recorder.state !== 'inactive') recorder.stop()

    release()
  }
  return { finish, cancel }
}
