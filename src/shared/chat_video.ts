// A video the person filmed or chose from their library, for the agent its request goes to. It
// is sent as it is, ahead of the message, and kept as a file named by the sha256 of its bytes.
// The board never plays it, cuts frames from it or changes it: it checks only its size, its
// hash and the container its first bytes name. What is in it is the agent's to see.

import { assert } from './assert'
import { board_id_pattern } from './board_session'

// A phone films a minute at its best in about a hundred megabytes: a few minutes fit.
export const video_bytes_max = 512 * 1024 * 1024

// All a board keeps at once, sent or waiting to be: four videos at their largest.
export const videos_bytes_max = 4 * video_bytes_max

// Videos arriving at once, across every board. Each holds a file open until it is whole.
export const video_uploads_max = 4

// Its length, when the browser could read it, to the tenth of a second.
export const video_seconds_max = 24 * 60 * 60

// A video sent ahead of a message that never went waits this long for it, then goes.
export const video_unsent_ms_max = 24 * 60 * 60 * 1000

// Where a page sends a video, and where the agent its request reached saves it from.
export const video_route = 'video'

// The containers a phone or a browser writes, each told by its first bytes: an ISO media file,
// which QuickTime marks with its own brand, or Matroska, which WebM is.
export const video_types = ['video/mp4', 'video/quicktime', 'video/webm'] as const
export type VideoType = (typeof video_types)[number]
export const video_head_bytes = 12
export const video_hash_pattern = /^[a-f0-9]{64}$/

export type VideoRef = {
  session: string
  type: VideoType
  seconds?: number
  bytes: number
  sha256: string
}

// What the board says of a video it has kept, before any message names it.
export type VideoKept = Pick<VideoRef, 'type' | 'bytes' | 'sha256'>

export function video_container(bytes: Uint8Array): VideoType | null {
  assert(bytes instanceof Uint8Array, 'a video is bytes')
  assert(video_head_bytes >= 12, 'the brand of an ISO media file is read')

  if (bytes.length < video_head_bytes) return null

  const ascii = (from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to))

  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return 'video/webm'
  }

  if (ascii(4, 8) !== 'ftyp') return null

  return ascii(8, 12) === 'qt  ' ? 'video/quicktime' : 'video/mp4'
}

export const video_seconds_valid = (seconds: unknown): seconds is number =>
  typeof seconds === 'number' &&
  Number.isFinite(seconds) &&
  seconds > 0 &&
  seconds <= video_seconds_max &&
  Math.round(seconds * 10) === seconds * 10

export const video_kept_valid = (value: unknown): value is VideoKept => {
  const v = value as Partial<VideoKept> | null
  return (
    !!v &&
    typeof v === 'object' &&
    video_types.some((type) => type === v.type) &&
    Number.isSafeInteger(v.bytes) &&
    v.bytes! > 0 &&
    v.bytes! <= video_bytes_max &&
    typeof v.sha256 === 'string' &&
    video_hash_pattern.test(v.sha256)
  )
}

// A video a message names: of this board, kept whole, and with its length only when known.
export const video_ref_valid = (value: unknown, session?: string): value is VideoRef => {
  const v = value as Partial<VideoRef> | null
  return (
    !!v &&
    typeof v === 'object' &&
    !Array.isArray(v) &&
    Object.keys(v).length === (v.seconds === undefined ? 4 : 5) &&
    typeof v.session === 'string' &&
    board_id_pattern.test(v.session) &&
    (session === undefined || session === v.session) &&
    (v.seconds === undefined || video_seconds_valid(v.seconds)) &&
    video_kept_valid(v)
  )
}

// The same video, as two descriptions of it agree: its bytes, its container and its length.
export const video_same = (a: VideoRef | undefined, b: VideoRef | undefined) =>
  a?.sha256 === b?.sha256 &&
  a?.bytes === b?.bytes &&
  a?.type === b?.type &&
  a?.session === b?.session &&
  a?.seconds === b?.seconds

assert(videos_bytes_max >= video_bytes_max, 'a board keeps at least one video at its largest')
assert(Number.isSafeInteger(videos_bytes_max), 'a board counts its videos in whole bytes')
