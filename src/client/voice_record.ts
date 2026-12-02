// Recording what the person says, with the browser's own recorder. A page may use the
// microphone only where the browser calls it secure: on the Mac itself, or over https. The
// recording is kept as the browser wrote it, bounded in length and in bytes, and leaves the
// device only when the person sends it.

import {
  voice_bits_per_second,
  voice_bytes_max,
  voice_container,
  voice_draft_valid,
  voice_peaks,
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
  // How loud it has been so far, each from 0 to 1, twenty to the second. It grows as the
  // person speaks, for drawing; it is empty where the browser cannot measure.
  levels: readonly number[]

  // Ends the recording and gives what was said.
  finish: () => Promise<VoiceDraft>

  // Ends it and keeps nothing.
  cancel: () => void
}

export const levels_per_second = 20

// Listens beside the recorder to how loud the microphone is. Nothing here is kept but numbers.
function meter(stream: MediaStream): { levels: number[]; stop: () => void } {
  const levels: number[] = []
  const Context =
    window.AudioContext ??
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext

  if (Context === undefined) return { levels, stop: () => undefined }

  const context = new Context()
  const analyser = context.createAnalyser()
  analyser.fftSize = 1024
  context.createMediaStreamSource(stream).connect(analyser)
  void context.resume()
  const wave = new Uint8Array(analyser.fftSize)
  const timer = window.setInterval(() => {
    analyser.getByteTimeDomainData(wave)
    let peak = 0

    for (const sample of wave) peak = Math.max(peak, Math.abs(sample - 128))

    // The root lifts ordinary speech, which sits well below full scale, into view.
    levels.push(Math.sqrt(Math.min(1, peak / 128)))
  }, 1000 / levels_per_second)
  const stop = () => {
    window.clearInterval(timer)
    void context.close()
  }
  return { levels, stop }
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
  const heard = meter(stream)
  let bytes = 0
  const release = () => {
    window.clearTimeout(limit)
    heard.stop()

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
    const drawn = heard.levels.length > 0 && { peaks: voice_peaks(heard.levels) }
    const draft = { session, type, seconds: length, audio: bytes_base64(data), ...drawn }

    if (!voice_draft_valid(draft, session)) throw new VoiceError('Cannot send this recording.')

    return draft
  }
  const cancel = () => {
    recorder.ondataavailable = null

    if (recorder.state !== 'inactive') recorder.stop()

    release()
  }
  return { levels: heard.levels, finish, cancel }
}
