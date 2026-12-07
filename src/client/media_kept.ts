// The pictures and video a message took, kept whole on the device that sent them, so a press
// on one in the thread opens it. The board lets a picture go when its request ends and a video
// when it is answered, and never serves either to a page: this device's copy is the only one.
// Kept in the browser's IndexedDB, the newest first, within a count and a size; a device that
// cannot keep them shows the small copies (`picture_thumbs.ts`) and opens nothing.

import { useEffect, useState } from 'react'
import { assert } from '../shared/assert'
import { pictures_count_max, type CropDraft } from '../shared/chat_crop'
import { request_id_pattern } from '../shared/whiteboard'

// A phone's video is up to 512 MiB (`video_bytes_max`): the newest is always kept whole.
export const media_bytes_max = 1024 * 1024 * 1024
export const media_requests_max = 24

const database_name = 'tldraw-sync-media'
const store_name = 'media'

// A picture as the message sent it, with its size, so its tile is shaped before it loads.
export type KeptPicture = { blob: Blob; width: number; height: number }

// A video, and a frame of it drawn large enough for its tile.
export type KeptFilm = { blob: Blob; poster: KeptPicture | null }

export type Kept = {
  key: string
  at_ms: number
  bytes: number
  pictures: readonly KeptPicture[]
  film: KeptFilm | null
}

type Sized = Pick<Kept, 'key' | 'at_ms' | 'bytes'>

export const media_key = (session: string, request_id: string) => {
  assert(request_id_pattern.test(request_id), 'media belongs to a request')
  return `${session}/${request_id}`
}

// Which kept messages go to make room for one more: the oldest, until the rest and it fit.
export function media_evicted(kept: readonly Sized[], incoming: Sized): string[] {
  assert(incoming.bytes <= media_bytes_max, 'the newest message is always kept whole')
  const others = kept.filter((one) => one.key !== incoming.key)
  const oldest_first = [...others].sort((a, b) => a.at_ms - b.at_ms)
  const gone: string[] = []
  let count = others.length + 1
  let bytes = others.reduce((total, one) => total + one.bytes, incoming.bytes)

  for (const one of oldest_first) {
    if (count <= media_requests_max && bytes <= media_bytes_max) break

    gone.push(one.key)
    count -= 1
    bytes -= one.bytes
  }

  assert(count <= media_requests_max && bytes <= media_bytes_max, 'what stays fits')
  return gone
}

// What was kept this visit, as it was kept: shown at once, and still shown if the store fails.
const fresh = new Map<string, Kept>()
const fresh_max = 8
const listeners = new Map<string, Set<() => void>>()

function told(key: string) {
  for (const listener of listeners.get(key) ?? []) listener()
}

function database(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') return reject(Error('no IndexedDB'))

    const opening = indexedDB.open(database_name, 1)
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore(store_name, { keyPath: 'key' })
    }
    opening.onsuccess = () => resolve(opening.result)
    opening.onerror = () => reject(opening.error ?? Error('cannot open'))
    opening.onblocked = () => reject(Error('blocked'))
  })
}

function done(request: IDBRequest | IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    if (request instanceof IDBTransaction) {
      request.oncomplete = () => resolve()
      request.onerror = request.onabort = () => reject(request.error ?? Error('aborted'))
    } else {
      request.onsuccess = () => resolve()
      request.onerror = () => reject(request.error ?? Error('failed'))
    }
  })
}

async function stored_all(db: IDBDatabase): Promise<Sized[]> {
  const request = db.transaction(store_name).objectStore(store_name).getAll()
  await done(request)
  return (request.result as Kept[]).map(({ key, at_ms, bytes }) => ({
    key,
    at_ms,
    bytes,
  }))
}

async function stored_put(kept: Kept) {
  const db = await database()

  try {
    const gone = media_evicted(await stored_all(db), kept)
    const writing = db.transaction(store_name, 'readwrite')
    const store = writing.objectStore(store_name)

    for (const key of gone) store.delete(key)

    store.put(kept)
    await done(writing)
  } finally {
    db.close()
  }
}

function picture_blob({ png, width, height }: CropDraft): KeptPicture {
  const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0))
  return { blob: new Blob([bytes], { type: 'image/png' }), width, height }
}

// Keeps a sent message's pictures and video. Nothing here refuses: what cannot be kept is
// only not opened later.
export async function media_keep(
  session: string,
  request_id: string,
  pictures: readonly CropDraft[],
  film: KeptFilm | null,
): Promise<void> {
  assert(pictures.length <= pictures_count_max, 'a message’s pictures')

  if (pictures.length === 0 && film === null) return

  const key = media_key(session, request_id)
  const kept_pictures = pictures.map(picture_blob)
  const bytes = kept_pictures.reduce((total, one) => total + one.blob.size, film?.blob.size ?? 0)

  if (bytes > media_bytes_max) return

  const kept: Kept = {
    key,
    at_ms: Date.now(),
    bytes,
    pictures: kept_pictures,
    film,
  }
  fresh.set(key, kept)

  for (const old of [...fresh.keys()].slice(0, -fresh_max)) fresh.delete(old)

  told(key)

  try {
    await stored_put(kept)
  } catch {
    // Kept for this visit only.
  }
}

export async function media_forget(session: string, request_id: string): Promise<void> {
  const key = media_key(session, request_id)
  fresh.delete(key)
  told(key)

  try {
    const db = await database()

    try {
      const writing = db.transaction(store_name, 'readwrite')
      writing.objectStore(store_name).delete(key)
      await done(writing)
    } finally {
      db.close()
    }
  } catch {
    // Nothing was kept.
  }
}

async function media_read(key: string): Promise<Kept | null> {
  const known = fresh.get(key)

  if (known !== undefined) return known

  try {
    const db = await database()

    try {
      const request = db.transaction(store_name).objectStore(store_name).get(key)
      await done(request)
      return (request.result as Kept | undefined) ?? null
    } finally {
      db.close()
    }
  } catch {
    return null
  }
}

// A message's kept media as addresses the page can show, while it is on screen: null while it
// is read, and `gone` where this device has none.
export type Shown = {
  pictures: readonly { url: string; width: number; height: number }[]
  film: {
    url: string
    poster: { url: string; width: number; height: number } | null
  } | null
}

export function use_media(session: string, request_id: string | null): Shown | 'gone' | null {
  const [shown, shown_set] = useState<Shown | 'gone' | null>(null)
  const key = request_id === null ? null : media_key(session, request_id)
  useEffect(() => {
    if (key === null) return shown_set('gone')

    let live = true
    let urls: string[] = []
    const url = (blob: Blob) => {
      const made = URL.createObjectURL(blob)
      urls.push(made)
      return made
    }
    let reads = 0
    const read = async () => {
      const ticket = ++reads
      const kept = await media_read(key)

      if (!live || ticket !== reads) return

      urls.forEach((made) => URL.revokeObjectURL(made))
      urls = []
      shown_set(kept === null ? 'gone' : shown_of(kept, url))
    }
    const listener = () => void read()
    const heard = listeners.get(key) ?? new Set()
    listeners.set(key, heard.add(listener))
    void read()
    return () => {
      live = false
      heard.delete(listener)

      if (heard.size === 0) listeners.delete(key)

      urls.forEach((made) => URL.revokeObjectURL(made))
    }
  }, [key])
  return shown
}

function shown_of(kept: Kept, url: (blob: Blob) => string): Shown {
  const { film } = kept
  const poster = film?.poster ?? null
  return {
    pictures: kept.pictures.map(({ blob, width, height }) => ({
      url: url(blob),
      width,
      height,
    })),
    film:
      film === null
        ? null
        : {
            url: url(film.blob),
            poster: poster && { ...poster, url: url(poster.blob) },
          },
  }
}
