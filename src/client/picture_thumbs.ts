// Small copies of the pictures this device sent, kept on this device beside the board's chat
// so a sent message can show what went with it. The board keeps a picture only until its
// request ends, and never serves one to a page: another device shows the word instead. A video
// sent is remembered by one frame of it, kept apart under its request's id.

import { useCallback, useRef, useState } from 'react'
import { assert } from '../shared/assert'
import {
  pictures_count_max,
  preview_length_max,
  preview_valid,
  type CropDraft,
} from '../shared/chat_crop'
import { request_id_pattern } from '../shared/whiteboard'

// Drawn at half this on a dense screen. `preview_valid` allows a hundred pixels a side.
export const thumb_edge_max = 96
const thumb_edges = [thumb_edge_max, 64, 48] as const

// The newest messages with pictures are remembered, within what a device's storage spares.
export const thumbs_requests_max = 16
export const thumbs_length_max = 512 * 1024
assert(
  pictures_count_max * preview_length_max <= thumbs_length_max,
  'the newest message is always remembered whole',
)

// By request id, oldest first.
export type Thumbs = Readonly<Record<string, readonly string[]>>
type Store = Pick<Storage, 'getItem' | 'setItem'>

export const thumbs_key = (session: string) => `tldraw-sync.thumbs.${session}`

// Where the frame of a request's video is kept, beside its pictures.
export const film_key = (request_id: string) => `${request_id}:video`
const thumb_key_valid = (key: string, urls: readonly unknown[]) =>
  request_id_pattern.test(key) ||
  (key.endsWith(':video') && request_id_pattern.test(key.slice(0, -6)) && urls.length === 1)

const thumbs_length = (thumbs: Thumbs) =>
  Object.values(thumbs).reduce((total, urls) => total + urls.join('').length, 0)

// Only what this page could have written is shown: anything else is dropped, not guessed at.
export function thumbs_read(raw: string | null): Thumbs {
  if (raw === null || raw.length > 2 * thumbs_length_max) return {}

  let saved: unknown

  try {
    saved = JSON.parse(raw)
  } catch {
    return {}
  }

  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {}

  const kept = Object.entries(saved).filter(
    ([key, urls]) =>
      Array.isArray(urls) &&
      thumb_key_valid(key, urls) &&
      urls.length > 0 &&
      urls.length <= pictures_count_max &&
      urls.every(preview_valid),
  )
  return thumbs_bounded(Object.fromEntries(kept))
}

// The oldest are let go first, until the rest fit in count and in length.
export function thumbs_bounded(thumbs: Thumbs): Thumbs {
  const entries = Object.entries(thumbs).slice(-thumbs_requests_max)

  while (entries.length > 0 && thumbs_length(Object.fromEntries(entries)) > thumbs_length_max) {
    entries.shift()
  }

  assert(entries.length <= thumbs_requests_max, 'a device remembers a few messages')
  return Object.fromEntries(entries)
}

export function thumbs_added(thumbs: Thumbs, key: string, urls: readonly string[]): Thumbs {
  assert(thumb_key_valid(key, urls), 'thumbnails belong to a request, or its video')
  assert(urls.length > 0 && urls.length <= pictures_count_max, 'one for each picture')
  const { [key]: _, ...rest } = thumbs
  return thumbs_bounded({ ...rest, [key]: urls })
}

function thumbs_stored(storage: () => Store, session: string): Thumbs {
  try {
    return thumbs_read(storage().getItem(thumbs_key(session)))
  } catch {
    return {}
  }
}

async function thumb_of(picture: CropDraft): Promise<string | null> {
  const bytes = Uint8Array.from(atob(picture.png), (c) => c.charCodeAt(0))
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))

  try {
    for (const edge of thumb_edges) {
      const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      const context = canvas.getContext('2d')

      if (context === null) return null

      context.imageSmoothingQuality = 'high'
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const url = canvas.toDataURL('image/png')
      canvas.width = 0
      canvas.height = 0

      if (preview_valid(url)) return url
    }

    return null
  } finally {
    bitmap.close()
  }
}

// All of a message's pictures, small, or nothing: a message never shows some of them.
export async function thumbs_make(pictures: readonly CropDraft[]): Promise<string[] | null> {
  assert(pictures.length > 0 && pictures.length <= pictures_count_max, 'a message’s pictures')

  try {
    const urls = await Promise.all(pictures.map(thumb_of))
    return urls.every((url): url is string => url !== null) ? urls : null
  } catch {
    return null
  }
}

// This board's thumbnails on this device. Losing one loses nothing but the look of a row,
// so nothing here refuses: a device that cannot keep them shows the word.
export function use_thumbs(session: string, storage: () => Store) {
  const [thumbs, thumbs_set] = useState<Thumbs>(() => thumbs_stored(storage, session))
  const current = useRef(thumbs)
  const write = useCallback(
    (next: Thumbs) => {
      current.current = next
      thumbs_set(next)

      try {
        storage().setItem(thumbs_key(session), JSON.stringify(next))
      } catch {
        // Kept for this visit only.
      }
    },
    [session, storage],
  )
  // A video's frame is already small: it was drawn so (`chat_film.ts`).
  const keep = useCallback(
    async (request_id: string, pictures: readonly CropDraft[], frame?: string) => {
      if (frame !== undefined && preview_valid(frame)) {
        write(thumbs_added(current.current, film_key(request_id), [frame]))
      }

      const urls = pictures.length > 0 ? await thumbs_make(pictures) : null

      if (urls !== null) write(thumbs_added(current.current, request_id, urls))
    },
    [write],
  )
  const forget = useCallback(
    (request_id: string) => {
      const { [request_id]: gone, [film_key(request_id)]: filmed, ...rest } = current.current

      if (gone !== undefined || filmed !== undefined) write(rest)
    },
    [write],
  )
  return { thumbs, keep, forget }
}
