// A voice message: what the person said, recorded by their browser and carried as it was
// recorded. The board never listens to it, transcribes it or plays it to anyone: it keeps
// the bytes for the agent the request goes to, who makes of them what it can.

import { assert } from './assert'
import { board_id_pattern } from './board_session'
import { crop_base64_max, crop_bytes_max } from './chat_crop'

// A recording shares the journal's room for attachments with pictures, one for one.
export const voice_bytes_max = crop_bytes_max
export const voice_base64_max = crop_base64_max
export const voice_seconds_max = 120

// Low for speech, so two minutes fit: a recorder that ignores it stops at the byte limit.
export const voice_bits_per_second = 32_000

// The containers a browser's recorder writes, each told by its first bytes.
export const voice_types = ['audio/webm', 'audio/mp4', 'audio/ogg'] as const
export type VoiceType = (typeof voice_types)[number]

// How loud the recording was along its length, for drawing it: a few dozen steps, each a small
// whole number. It is a picture for the thread and says nothing an agent needs.
export const voice_peaks_max = 48
export const voice_peak_max = 31

export type VoiceDraft = {
  session: string
  type: VoiceType
  seconds: number
  audio: string
  peaks?: number[]
  // The draft its sound was sent in as it was recorded (`server/voice_early.ts`), for an ear
  // that heard it then.
  early?: string
}

export const voice_early_pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export type VoiceRef = Omit<VoiceDraft, 'audio'> & { bytes: number; sha256: string }

export function voice_container(bytes: Uint8Array): VoiceType | null {
  assert(bytes instanceof Uint8Array, 'a recording is bytes')
  if (bytes.length < 12) return null

  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to))

  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return 'audio/webm'
  }

  if (ascii(4, 8) === 'ftyp') return 'audio/mp4'

  return ascii(0, 4) === 'OggS' ? 'audio/ogg' : null
}

export const voice_peaks_valid = (peaks: unknown): peaks is number[] =>
  Array.isArray(peaks) &&
  peaks.length > 0 &&
  peaks.length <= voice_peaks_max &&
  peaks.every((peak) => Number.isInteger(peak) && peak >= 0 && peak <= voice_peak_max)

const drawn_valid = (value: { peaks?: unknown; early?: unknown }, keys: number) => {
  const drawn = value.peaks !== undefined
  const early = value.early !== undefined
  return (
    Object.keys(value).length === keys + Number(drawn) + Number(early) &&
    (!drawn || voice_peaks_valid(value.peaks)) &&
    (!early || (typeof value.early === 'string' && voice_early_pattern.test(value.early)))
  )
}

// Loudness sampled while recording, each from 0 to 1, as the few steps that are kept: the
// loudest moment of each stretch.
export function voice_peaks(levels: readonly number[]): number[] {
  assert(levels.length > 0, 'a recording was heard')
  const count = Math.min(voice_peaks_max, levels.length)
  const peaks = Array.from({ length: count }, (_, index) => {
    const from = Math.floor((index * levels.length) / count)
    const to = Math.max(from + 1, Math.floor(((index + 1) * levels.length) / count))
    const loudest = Math.max(...levels.slice(from, to))
    return Math.round(Math.min(1, Math.max(0, loudest)) * voice_peak_max)
  })
  assert(voice_peaks_valid(peaks), 'the steps are few and small')
  return peaks
}

const seconds_valid = (seconds: unknown) =>
  typeof seconds === 'number' &&
  Number.isFinite(seconds) &&
  seconds > 0 &&
  seconds <= voice_seconds_max + 1 &&
  Math.round(seconds * 10) === seconds * 10

const scope_valid = (value: { session?: unknown; type?: unknown }, session?: string) =>
  typeof value.session === 'string' &&
  board_id_pattern.test(value.session) &&
  (session === undefined || session === value.session) &&
  voice_types.some((type) => type === value.type)

export const voice_draft_valid = (value: unknown, session: string): value is VoiceDraft => {
  const v = value as VoiceDraft | null
  return (
    !!v &&
    typeof v === 'object' &&
    drawn_valid(v, 4) &&
    scope_valid(v, session) &&
    seconds_valid(v.seconds) &&
    typeof v.audio === 'string' &&
    v.audio.length > 0 &&
    v.audio.length <= voice_base64_max
  )
}

export const voice_ref_valid = (value: unknown, session?: string): value is VoiceRef => {
  const v = value as VoiceRef | null
  return (
    !!v &&
    typeof v === 'object' &&
    drawn_valid(v, 5) &&
    scope_valid(v, session) &&
    seconds_valid(v.seconds) &&
    Number.isSafeInteger(v.bytes) &&
    v.bytes > 0 &&
    v.bytes <= voice_bytes_max &&
    typeof v.sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(v.sha256)
  )
}
