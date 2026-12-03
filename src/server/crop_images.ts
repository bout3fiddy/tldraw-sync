import { createHash } from 'node:crypto'
import { crc32, inflateSync } from 'node:zlib'
import { assert } from '../shared/assert'
import {
  crop_base64_max,
  crop_bytes_max,
  crop_draft_valid,
  type CropRef,
} from '../shared/chat_crop'
import {
  voice_bytes_max,
  voice_container,
  voice_draft_valid,
  voice_ref_valid,
  type VoiceRef,
} from '../shared/chat_voice'
import { event_state_terminal, type BoardEvent } from '../shared/whiteboard'
import { StorageError } from './storage'

// Accept the browser canvas encoder's noninterlaced 8-bit RGB(A) PNG, not arbitrary images.
export function crop_decode(value: unknown, session: string) {
  if (!crop_draft_valid(value, session)) return null

  const bytes = Buffer.from(value.png, 'base64')
  const { width, height } = value

  if (
    bytes.toString('base64') !== value.png ||
    bytes.length < 57 ||
    bytes.readBigUInt64BE() !== 0x89504e470d0a1a0an ||
    bytes.readUInt32BE(8) !== 13 ||
    bytes.toString('ascii', 12, 16) !== 'IHDR' ||
    bytes.readUInt32BE(16) !== width ||
    bytes.readUInt32BE(20) !== height ||
    bytes[24] !== 8 ||
    ![2, 6].includes(bytes[25]!) ||
    bytes.readUIntBE(26, 3) !== 0
  )
    return null

  const parts: Buffer[] = []
  let end = false

  for (let at = 8, n = 0; at < bytes.length && n < 1024; n++) {
    if (bytes.length - at < 12) return null

    const length = bytes.readUInt32BE(at)
    const tail = at + 8 + length

    if (tail + 4 > bytes.length) return null

    const type = bytes.toString('latin1', at + 4, at + 8)

    if (crc32(bytes.subarray(at + 4, tail)) !== bytes.readUInt32BE(tail)) return null

    if (type === 'IDAT') parts.push(bytes.subarray(at + 8, tail))
    else if (type === 'IEND') {
      if (length !== 0 || tail + 4 !== bytes.length) return null

      end = true
    } else if (!(at === 8 && type === 'IHDR') && !['pHYs', 'sRGB', 'gAMA', 'cHRM'].includes(type)) {
      return null
    }

    at = tail + 4
  }

  if (!end || parts.length === 0) return null

  const stride = width * (bytes[25] === 2 ? 3 : 4) + 1

  try {
    const raw = inflateSync(Buffer.concat(parts), { maxOutputLength: stride * height })

    if (raw.length !== stride * height) return null

    for (let row = 0; row < height; row++) if (raw[row * stride]! > 4) return null
  } catch {
    return null
  }

  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const ref: CropRef = { session, width, height, bytes: bytes.length, sha256 }
  assert(ref.bytes <= crop_bytes_max, 'only a bounded payload follows a crop reference')
  return { ref, png: value.png }
}

// A recording is kept as it came: only its size, its length and the container its first bytes
// claim are checked. Nothing here decodes sound.
export function voice_decode(value: unknown, session: string) {
  if (!voice_draft_valid(value, session)) return null

  const bytes = Buffer.from(value.audio, 'base64')

  if (bytes.toString('base64') !== value.audio || bytes.length > voice_bytes_max) return null

  if (voice_container(bytes) !== value.type) return null

  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const { type, seconds, peaks } = value
  const drawn = peaks && { peaks }
  const ref: VoiceRef = { session, type, seconds, ...drawn, bytes: bytes.length, sha256 }
  assert(voice_ref_valid(ref, session), 'only a bounded recording follows its reference')
  return { ref, png: value.audio }
}

// Kept bytes are keyed by their request. A recording with a picture beside it keeps the
// recording under the request's id and the picture under this second key.
export type CropImages = ReadonlyMap<string, string>
export const picture_beside_key = (id: string) => `${id}:picture`
export const crop_key = (event: Pick<BoardEvent, 'id' | 'voice'>) =>
  event.voice ? picture_beside_key(event.id) : event.id

// Three pictures at their largest may wait for an agent at once. The journal's ceiling
// (`event_journal_bytes_max`) keeps 6 MiB for all notes, records and ACKs beside them.
export const crop_log_max = 3 * crop_base64_max
export const crop_log_size = (images: CropImages) =>
  Array.from(images.values()).reduce((total, png) => total + png.length, 0)

export function crop_images_read(value: unknown, events: BoardEvent[]): CropImages {
  const saved = value === undefined ? {} : value
  const images = new Map<string, string>()
  let total = 0

  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
    throw new StorageError('Invalid crop archive.')
  }

  for (const { id, crop, voice, state } of events) {
    if (event_state_terminal(state)) continue

    const kept = (saved as Record<string, unknown>)[id]
    const key = crop_key({ id, voice })

    if (voice) {
      const { session, type, seconds } = voice
      const heard = typeof kept === 'string' && (total += kept.length) <= crop_log_max
      const read = heard ? voice_decode({ session, type, seconds, audio: kept }, session) : null

      if (read?.ref.sha256 !== voice.sha256) throw new StorageError('Missing or damaged recording.')

      images.set(id, read.png)
    }

    if (!crop) continue

    const png = (saved as Record<string, unknown>)[key]

    if (typeof png !== 'string' || (total += png.length) > crop_log_max) {
      throw new StorageError('Missing or damaged crop image.')
    }

    const read = crop_decode(
      { session: crop.session, width: crop.width, height: crop.height, png },
      crop.session,
    )

    if (read?.ref.sha256 !== crop.sha256 || read.ref.bytes !== crop.bytes) {
      throw new StorageError('Missing or damaged crop image.')
    }

    images.set(key, read.png)
  }

  if (images.size !== Object.keys(saved).length || crop_log_size(images) > crop_log_max) {
    throw new StorageError('Unexpected crop data in journal.')
  }

  assert(images.size <= events.length * 2, 'only an event owns pixels')
  return images
}
