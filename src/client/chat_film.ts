// A video the person films or chooses, sent to the board as soon as it is chosen, so that by
// the time the words are written it is already there. It goes as the file itself, never read
// into the page: a phone's video is hundreds of megabytes. The message then names it by its
// hash. One frame of it, drawn small, and its length are read here where the browser can play
// it; neither is needed, since a browser may not read every kind of video it can send.

import { useCallback, useSyncExternalStore } from 'react'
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
import { road_send } from './roads'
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
// As many may be on their way at once, across the page's chats and boards.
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
  let stall = 0
  let sending: { abort: () => void } | null = null
  const watch = () => {
    window.clearTimeout(stall)
    stall = window.setTimeout(() => sending?.abort(), stall_ms_max)
  }
  const done = new Promise<VideoKept>((resolve, reject) => {
    if (file.size === 0) return reject(new FilmError('This video is empty. Choose another.'))

    if (file.size > video_bytes_max) {
      return reject(new FilmError(`This video is over ${megabytes} MB. Choose a shorter one.`))
    }

    // The page's generation fences this as any other write: a newer board refuses it.
    const headers: Record<string, string> = { 'content-type': file.type }
    if (page_generation) headers[generation_header] = page_generation

    // By whichever road the page has to its computer (roads.ts), which says how far it went.
    const path = `${whiteboard_path}${video_route}?${board_query(session)}`
    const sent = road_send(path, headers, file, (part) => {
      watch()
      progress(part)
    })
    sending = sent
    watch()
    sent.done.then(
      (answer) => {
        window.clearTimeout(stall)
        const kept = film_answer(answer.status, answer.body, file)
        return kept instanceof FilmError ? reject(kept) : resolve(kept)
      },
      () => {
        window.clearTimeout(stall)
        reject(new FilmError('The video did not reach the computer. Send it again.'))
      },
    )
  })
  return { done, abort: () => sending?.abort() }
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

  return new FilmError('The computer did not keep the video. Send it again.')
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
function film_remembered<T>(films: Map<string, T>, sha256: string, film: T) {
  films.set(sha256, film)

  for (const old of [...films.keys()].slice(0, -films_max)) films.delete(old)
}

// Frames drawn and videos arrived this visit, by hash, for the tile to show and the sent message
// to remember. The page holds them, not a board: a message may wait in another chat or board.
const frames = new Map<string, string>()
const films = new Map<string, KeptFilm>()

// A video on its way to the Mac, for the message of one chat of one board.
type Flight = {
  chat: string | undefined
  arriving: Arriving
  readonly abort: () => void
}

// The videos on their way, by board and chat. The page holds them, not the board's chat, so a
// video goes on while the person turns to another chat or another board, and lands in its own
// message when it arrives. A reload still ends them.
const flights = new Map<string, Flight>()
const flights_watching = new Set<() => void>()
const flight_key = (session: string, chat: string | undefined) => `${session}\n${chat ?? ''}`

function flights_changed() {
  for (const watch of flights_watching) watch()
}

function flights_watch(watch: () => void) {
  flights_watching.add(watch)
  return () => void flights_watching.delete(watch)
}

function flight_drop(key: string) {
  const flight = flights.get(key)

  if (flight === undefined) return

  flights.delete(key)
  flight.abort()
  flights_changed()
}

// The key a flight is held by now: a message written before its board had several chats is
// given to the first chat shown (`carried`).
function flight_key_of(flight: Flight): string | null {
  for (const [key, one] of flights) if (one === flight) return key

  return null
}

// A video that arrived, for the message of `chat` on `session`'s board.
export type FilmLanded = (session: string, chat: string | undefined, video: VideoRef) => void

// A video sent for the message of one chat, in place of any on its way for it, and held by the
// page until it arrives, fails, or is let go.
function flight_start(session: string, chat: string | undefined, file: File, landed: FilmLanded) {
  const key = flight_key(session, chat)
  flight_drop(key)
  const send = video_send(session, file, (progress) => {
    if (flight_key_of(flight) === null || flight.arriving.state !== 'arriving') return

    flight.arriving = { ...flight.arriving, progress }
    flights_changed()
  })
  const arriving: Arriving = { file, state: 'arriving', progress: 0, frame: null, message: '' }
  const flight: Flight = { chat, arriving, abort: send.abort }
  flights.set(key, flight)

  // As many as a page keeps arrived: the oldest on its way is let go for the newest.
  for (const old of [...flights.keys()].slice(0, -films_max)) flight_drop(old)

  flights_changed()
  const look = video_look(file)
  void look.then(({ frame }) => {
    if (flight_key_of(flight) === null) return

    flight.arriving = { ...flight.arriving, frame }
    flights_changed()
  })
  Promise.all([send.done, look]).then(
    ([kept, { frame, poster, seconds }]) => {
      const held = flight_key_of(flight)

      if (held === null) return

      flights.delete(held)
      flights_changed()

      if (frame !== null) film_remembered(frames, kept.sha256, frame)

      film_remembered(films, kept.sha256, { blob: file, poster })
      const video = { session, ...kept, ...(seconds !== undefined && { seconds }) }
      landed(session, flight.chat, video)
    },
    (error: unknown) => {
      if (flight_key_of(flight) === null) return

      const message = error instanceof FilmError ? error.message : 'The video did not arrive.'
      flight.arriving = { ...flight.arriving, state: 'failed', message }
      flights_changed()
    },
  )
}

// The message written before the board had several chats is the first chat's now, and so is
// its video on the way.
function flight_carried(session: string, to: string) {
  const flight = flights.get(flight_key(session, undefined))

  if (flight === undefined) return

  flights.delete(flight_key(session, undefined))
  flight_drop(flight_key(session, to))
  flight.chat = to
  flights.set(flight_key(session, to), flight)
  flights_changed()
}

// The video of the message being written in one chat: on its way, or kept by the board and
// named in the draft (`video_set`). A second chosen takes the place of the first. One that
// arrives after the person has turned away goes to `landed`, wherever its message is now.
export function use_film(
  session: string,
  chat: string | undefined,
  choosable: () => boolean,
  video_set: (video: VideoRef | undefined) => void,
  landed: FilmLanded,
) {
  const key = flight_key(session, chat)
  const arriving = useSyncExternalStore(flights_watch, () => flights.get(key)?.arriving ?? null)
  const drop = useCallback(() => flight_drop(key), [key])
  const choose = (file: File) => {
    if (!choosable()) return

    video_set(undefined)
    flight_start(session, chat, file, landed)
  }
  const retry = () => {
    if (arriving?.state !== 'failed' || !choosable()) return

    flight_start(session, chat, arriving.file, landed)
  }
  const remove = () => {
    drop()
    video_set(undefined)
  }
  const carried = (to: string) => flight_carried(session, to)
  const frame_of = (sha256: string) => frames.get(sha256)
  const film_of = (sha256: string) => films.get(sha256) ?? null
  return { arriving, choose, retry, remove, drop, carried, frame_of, film_of }
}

export type Film = ReturnType<typeof use_film>

// A length in minutes and seconds, as a phone shows one.
export function film_length(seconds: number): string {
  const whole = Math.max(1, Math.round(seconds))
  const minutes = Math.floor(whole / 60)
  return `${minutes}:${String(whole % 60).padStart(2, '0')}`
}
