// A video the person films or chooses, sent to the board as soon as it is chosen, so that by
// the time the words are written it is already there. It goes as the file itself, never read
// into the page: a phone's video is hundreds of megabytes. The message then names it by its
// hash. One frame of it, drawn small, and its length are read here where the browser can play
// it; neither is needed, since a browser may not read every kind of video it can send.

import { useCallback, useEffect, useRef, useState } from 'react'
import { assert } from '../shared/assert'
import { board_query } from '../shared/board_session'
import { preview_valid } from '../shared/chat_crop'
import {
  video_bytes_max,
  video_kept_valid,
  video_route,
  video_seconds_valid,
  type VideoKept,
  type VideoRef,
} from '../shared/chat_video'
import { generation_header } from '../shared/generation'
import { whiteboard_path } from '../shared/whiteboard'
import { page_generation } from './page_generation'
import { thumb_edge_max } from './picture_thumbs'
import type { KeptFilm, KeptPicture } from './media_kept'

// A video still on its way, or one that did not arrive and can be sent again.
export type Arriving = {
  readonly file: File
  readonly state: 'arriving' | 'failed'

  // How much of it the Mac has, from 0 to 1.
  readonly progress: number
  readonly frame: string | null
  readonly message: string
}

// Words for the person, each saying what to do next.
export class FilmError extends Error {}

// A video arrives over the network as fast as it goes; one that has not moved for this long
// is not going to.
const stall_ms_max = 30_000

// How long the browser is given to read a video's length and draw a frame of it.
const look_ms_max = 8_000
const frame_at_seconds = 0.1

// The frame a sent video's tile shows: sharp at the tile's size on a dense screen.
const poster_edge_max = 720
const poster_quality = 0.85

// Videos chosen this visit, kept until their message is sent; a second takes the first's place.
const films_max = 4

const megabytes = video_bytes_max / (1024 * 1024)

// The first video among what was chosen, pasted or dropped, if any.
export function video_among(files: FileList | null | undefined): File | null {
  for (const file of Array.from(files ?? [])) {
    if (file.type.startsWith('video/')) return file
  }

  return null
}

// One video, sent to the board. `progress` is told how far it has gone; `abort` stops it.
export function video_send(session: string, file: File, progress: (part: number) => void) {
  assert(file.type.startsWith('video/'), 'only a video is sent here')
  const request = new XMLHttpRequest()
  let stall = 0
  const watch = () => {
    window.clearTimeout(stall)
    stall = window.setTimeout(() => request.abort(), stall_ms_max)
  }
  const done = new Promise<VideoKept>((resolve, reject) => {
    if (file.size === 0) return reject(new FilmError('This video is empty. Choose another.'))

    if (file.size > video_bytes_max) {
      return reject(new FilmError(`This video is over ${megabytes} MB. Choose a shorter one.`))
    }

    request.open('POST', `${whiteboard_path}${video_route}?${board_query(session)}`)
    request.setRequestHeader('content-type', file.type)

    // The page's generation fences this as any other write: a newer board refuses it.
    if (page_generation) request.setRequestHeader(generation_header, page_generation)

    request.responseType = 'json'
    request.upload.onprogress = (event) => {
      watch()

      if (event.lengthComputable && event.total > 0) progress(event.loaded / event.total)
    }
    request.onload = () => {
      window.clearTimeout(stall)
      const kept = film_answer(request.status, request.response, file)
      return kept instanceof FilmError ? reject(kept) : resolve(kept)
    }
    request.onerror = request.onabort = () => {
      window.clearTimeout(stall)
      reject(new FilmError('The video did not reach the Mac. Send it again.'))
    }
    watch()
    request.send(file)
  })
  return { done, abort: () => request.abort() }
}

// The video the board says it kept, or why it did not.
function film_answer(status: number, body: unknown, file: File): VideoKept | FilmError {
  const answer = (body ?? {}) as { code?: unknown; message?: unknown; video?: unknown }

  const kept = answer.video

  if (status === 200 && answer.code === 'video_kept' && video_kept_valid(kept)) {
    if (kept.bytes === file.size) return { type: kept.type, bytes: kept.bytes, sha256: kept.sha256 }
  }

  // The board says why it refused: a video it cannot keep, or no room for one.
  const told = (status >= 400 && status < 500) || status === 507

  if (told && typeof answer.message === 'string') return new FilmError(answer.message)

  return new FilmError('The Mac did not keep the video. Send it again.')
}

// Its length and one frame near its start, as far as this browser can play it.
type Look = { frame: string | null; poster: KeptPicture | null; seconds?: number }

export async function video_look(file: File): Promise<Look> {
  const url = URL.createObjectURL(file)
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'

  let seconds: number | undefined

  try {
    await video_event(video, 'loadedmetadata', () => {
      video.src = url
      video.load()
    })
    const tenths = Math.round(video.duration * 10) / 10
    seconds = video_seconds_valid(tenths) ? tenths : undefined
    await video_event(video, 'seeked', () => {
      video.currentTime = Math.min(frame_at_seconds, video.duration / 2)
    })
    const poster = await poster_draw(video)
    return { frame: frame_draw(video), poster, ...(seconds !== undefined && { seconds }) }
  } catch {
    // A video this browser cannot play is still sent: it is only not seen here.
    return { frame: null, poster: null, ...(seconds !== undefined && { seconds }) }
  } finally {
    video.removeAttribute('src')
    video.load()
    URL.revokeObjectURL(url)
  }
}

// Waits for one event the video fires after `start`, within a bound.
function video_event(video: HTMLVideoElement, name: string, start: () => void): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => finish(Error('too slow')), look_ms_max)
    const finish = (error?: Error) => {
      window.clearTimeout(timer)
      video.removeEventListener(name, ok)
      video.removeEventListener('error', failed)
      return error ? reject(error) : resolve()
    }
    const ok = () => finish()
    const failed = () => finish(Error('cannot play'))
    video.addEventListener(name, ok)
    video.addEventListener('error', failed)
    start()
  })
}

// A frame drawn small enough to be kept beside the chat, as a picture's is.
function frame_draw(video: HTMLVideoElement): string | null {
  const { videoWidth: width, videoHeight: height } = video

  if (width === 0 || height === 0) return null

  const scale = Math.min(1, thumb_edge_max / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d')

  if (context === null) return null

  context.drawImage(video, 0, 0, canvas.width, canvas.height)
  const url = canvas.toDataURL('image/png')
  canvas.width = 0
  canvas.height = 0
  return preview_valid(url) ? url : null
}

// The same frame, larger, for the sent message's tile; null where the browser draws none.
async function poster_draw(video: HTMLVideoElement): Promise<KeptPicture | null> {
  const { videoWidth: width, videoHeight: height } = video

  if (width === 0 || height === 0) return null

  const scale = Math.min(1, poster_edge_max / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const context = canvas.getContext('2d')

  if (context === null) return null

  context.drawImage(video, 0, 0, canvas.width, canvas.height)
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, 'image/jpeg', poster_quality),
  )
  const drawn = { width: canvas.width, height: canvas.height }
  canvas.width = 0
  canvas.height = 0
  return blob === null ? null : { blob, ...drawn }
}

// A video arrived, held for the message it goes with; the oldest held are let go.
function film_remembered(films: Map<string, KeptFilm>, sha256: string, film: KeptFilm) {
  films.set(sha256, film)

  for (const old of [...films.keys()].slice(0, -films_max)) films.delete(old)
}

// The video of the message being written: on its way, or kept by the board and named in the
// draft (`video_set`). A second chosen takes the place of the first. Frames drawn this visit
// are kept by hash, for the tile to show and the sent message to remember.
export function use_film(
  session: string,
  choosable: () => boolean,
  video_set: (video: VideoRef | undefined) => void,
) {
  const [arriving, arriving_set] = useState<Arriving | null>(null)
  const flight = useRef<(() => void) | null>(null)
  const frames = useRef(new Map<string, string>())
  const films = useRef(new Map<string, KeptFilm>())
  const drop = useCallback(() => {
    flight.current?.()
    flight.current = null
    arriving_set(null)
  }, [])
  useEffect(() => drop, [drop])
  const start = (file: File) => {
    drop()
    const send = video_send(session, file, (progress) => {
      arriving_set((now) => (now?.file === file ? { ...now, progress } : now))
    })
    let gone = false
    flight.current = () => {
      gone = true
      send.abort()
    }
    arriving_set({ file, state: 'arriving', progress: 0, frame: null, message: '' })
    const look = video_look(file)
    void look.then(({ frame }) => {
      if (!gone) arriving_set((now) => (now?.file === file ? { ...now, frame } : now))
    })
    Promise.all([send.done, look]).then(
      ([kept, { frame, poster, seconds }]) => {
        if (gone) return

        flight.current = null

        if (frame !== null) frames.current.set(kept.sha256, frame)

        film_remembered(films.current, kept.sha256, { blob: file, poster })

        arriving_set(null)
        video_set({ session, ...kept, ...(seconds !== undefined && { seconds }) })
      },
      (error: unknown) => {
        if (gone) return

        flight.current = null
        const message = error instanceof FilmError ? error.message : 'The video did not arrive.'
        arriving_set((now) => (now?.file === file ? { ...now, state: 'failed', message } : now))
      },
    )
  }
  const choose = (file: File) => {
    if (!choosable()) return

    video_set(undefined)
    start(file)
  }
  const retry = () => {
    if (arriving?.state === 'failed' && choosable()) start(arriving.file)
  }
  const remove = () => {
    drop()
    video_set(undefined)
  }
  const frame_of = (sha256: string) => frames.current.get(sha256)
  const film_of = (sha256: string) => films.current.get(sha256) ?? null
  return { arriving, choose, retry, remove, drop, frame_of, film_of }
}

export type Film = ReturnType<typeof use_film>

// A length in minutes and seconds, as a phone shows one.
export function film_length(seconds: number): string {
  const whole = Math.max(1, Math.round(seconds))
  const minutes = Math.floor(whole / 60)
  return `${minutes}:${String(whole % 60).padStart(2, '0')}`
}
