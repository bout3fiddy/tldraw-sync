// A video on the canvas, one the board keeps (`shared/canvas_video.ts`). It shows a frame of
// itself, with a play mark while it is still, and never plays by itself: a board of videos
// playing would cost an iPad the memory its canvas needs. A touch on it plays it full screen,
// with its sound, on the screen it was touched on; closing that stops it where it was, and the
// next touch goes on from there.

import { useEffect, useRef, useState } from 'react'
import {
  HTMLContainer,
  useEditor,
  useValue,
  VideoShapeUtil,
  type Editor,
  type TLShapeId,
  type TLVideoShape,
} from 'tldraw'
import { assert } from '../shared/assert'
import { path_canvas_video } from '../shared/canvas_video'
import { contacts_listen } from './contacts'
import { contact_free } from './script_drags'
import './canvas_video.css'

// The board's own address for a video the canvas shows, or null for any other record.
export function video_src_own(src: unknown): string | null {
  return typeof src === 'string' && src.startsWith(`${path_canvas_video}?`) ? src : null
}

export class BoardVideoShapeUtil extends VideoShapeUtil {
  // A touch plays it: there is nothing in it to edit.
  override canEdit() {
    return false
  }

  override component(shape: TLVideoShape) {
    return <BoardVideo shape={shape} />
  }

  // In a picture of the drawing, the frame it shows, no wider than the picture needs; or, if
  // that frame is slow to come, the play mark alone where it lies. A render waits a few seconds
  // in all, and a large video's first frame can take longer than that to arrive.
  override async toSvg(shape: TLVideoShape) {
    const asset_id = shape.props.assetId
    const src = video_src_own(asset_id === null ? null : this.editor.getAsset(asset_id)?.props.src)
    const width = Math.ceil(shape.props.w * 2)
    const frame = src === null ? null : await video_frame(src, shown_at(shape), width)
    const { w, h } = shape.props
    const mark = mark_size(shape)
    const pill = { x: (w - mark * 1.5) / 2, y: (h - mark) / 2, width: mark * 1.5, height: mark }
    const play = `translate(${w / 2 - mark * 0.22} ${h / 2 - mark * 0.25}) scale(${mark / 48})`
    return (
      <g>
        <rect width={w} height={h} rx={12} fill="#26231e" />
        {frame !== null && <image href={frame} width={w} height={h} />}
        <rect {...pill} rx={mark / 2} fill="#2f5d46" />
        <path d="M7 4.5v15l12.5-7.5z" transform={play} fill="#fffefb" />
      </g>
    )
  }
}

// How long a picture of the drawing waits for a video's frame before it shows the mark alone.
const video_frame_wait_ms = 1500

// The frame at `at` seconds, as a JPEG at most `width` wide, or null if it is not there soon.
async function video_frame(src: string, at: number, width: number): Promise<string | null> {
  assert(width >= 1 && at >= 0, 'a frame is asked for at a time and a size')
  const video = document.createElement('video')
  video.muted = true
  video.preload = 'auto'
  const ready = new Promise<boolean>((resolve) => {
    video.addEventListener('loadeddata', () => resolve(true), { once: true })
    video.addEventListener('error', () => resolve(false), { once: true })
    window.setTimeout(() => resolve(false), video_frame_wait_ms)
  })
  video.src = `${src}#t=${at}`

  try {
    if (!(await ready) || video.videoWidth === 0) return null

    const scale = Math.min(1, width / video.videoWidth)
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
    canvas.getContext('2d')?.drawImage(video, 0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/jpeg', 0.85)
  } catch {
    return null
  } finally {
    video.removeAttribute('src')
    video.load()
  }
}

// The second a video shows while still: its first frame's, unless the shape names another, as
// a video that opens on blank paper might.
function shown_at(shape: TLVideoShape): number {
  const time = shape.props.time
  return Number.isFinite(time) && time > 0 ? time : 0.001
}

const mark_size = (shape: TLVideoShape) =>
  Math.max(24, Math.min(shape.props.w, shape.props.h) * 0.16)

// iPadOS standalone PWAs and some Safari builds bypass the service worker for AVPlayer media
// requests, leaving <video src="/api/video?..."> unloaded over home/direct roads. Falling back to
// window.fetch() -> Blob URL on tap rides the page's open road directly and gives AVPlayer a
// local object URL it can decode and take full screen.
const video_blob_cache_max = 4
const video_blobs = new Map<string, string>()
const video_blobs_loading = new Map<string, Promise<string | null>>()
const video_load_event = 'board-video-load'

function video_blob_load(src: string): Promise<string | null> {
  assert(src.startsWith(`${path_canvas_video}?`), 'only board videos are fetched into blobs')
  const cached = video_blobs.get(src)
  if (cached !== undefined) {
    video_blobs.delete(src)
    video_blobs.set(src, cached)
    return Promise.resolve(cached)
  }
  const inflight = video_blobs_loading.get(src)
  if (inflight !== undefined) return inflight

  const loaded = window
    .fetch(src)
    .then(async (response) => {
      if (!response.ok) return null
      const blob = await response.blob()
      if (blob.size === 0) return null
      const url = URL.createObjectURL(blob)
      while (video_blobs.size >= video_blob_cache_max) {
        const oldest = video_blobs.keys().next().value
        if (oldest === undefined) break
        const old_url = video_blobs.get(oldest)
        video_blobs.delete(oldest)
        if (old_url !== undefined) URL.revokeObjectURL(old_url)
      }
      video_blobs.set(src, url)
      return url
    })
    .catch(() => null)
    .finally(() => {
      video_blobs_loading.delete(src)
    })

  video_blobs_loading.set(src, loaded)
  return loaded
}

function use_video_blob(src: string | null, film_ref: React.RefObject<HTMLVideoElement | null>) {
  const [blob_url, blob_url_set] = useState<string | null>(() =>
    src !== null ? (video_blobs.get(src) ?? null) : null,
  )
  const [loading, loading_set] = useState(false)
  const want_play_ref = useRef(false)

  useEffect(() => {
    blob_url_set(src !== null ? (video_blobs.get(src) ?? null) : null)
    loading_set(false)
    want_play_ref.current = false
  }, [src])

  useEffect(() => {
    const film = film_ref.current
    if (film === null || src === null) return

    let active = true
    const on_load_ask = () => {
      want_play_ref.current = true
      loading_set(true)
      void video_blob_load(src).then((url) => {
        if (!active) return
        loading_set(false)
        if (url !== null) blob_url_set(url)
      })
    }

    film.addEventListener(video_load_event, on_load_ask)
    return () => {
      active = false
      film.removeEventListener(video_load_event, on_load_ask)
    }
  }, [src, film_ref])

  return { blob_url, loading, want_play_ref }
}

function PlayMark({ mark, loading }: { mark: number; loading: boolean }) {
  return (
    <span
      className={`board-video__play${loading ? ' board-video__play--loading' : ''}`}
      style={{ width: mark * 1.5, height: mark }}
      aria-hidden="true"
    >
      {loading ? (
        <span
          className="board-video__spinner"
          style={{ width: mark * 0.45, height: mark * 0.45 }}
        />
      ) : (
        <svg viewBox="0 0 24 24" style={{ width: mark * 0.5, height: mark * 0.5 }}>
          <path d="M7 4.5v15l12.5-7.5z" fill="currentColor" />
        </svg>
      )}
    </span>
  )
}

function BoardVideo({ shape }: { shape: TLVideoShape }) {
  const editor = useEditor()
  const asset_id = shape.props.assetId
  const src = useValue(
    'board video',
    () => video_src_own(asset_id === null ? null : editor.getAsset(asset_id)?.props.src),
    [editor, asset_id],
  )
  const [still, still_set] = useState(true)
  const film_ref = useRef<HTMLVideoElement | null>(null)
  const { blob_url, loading, want_play_ref } = use_video_blob(src, film_ref)
  const effective_src = blob_url ?? src

  // The frame it shows while still is asked for by its time at the end of its address: Safari
  // shows none of a video it has only the length of.
  return (
    <HTMLContainer id={shape.id} className="board-video">
      {effective_src !== null && (
        <video
          ref={film_ref}
          className="board-video__film"
          data-board-video={shape.id}
          data-blob-src={blob_url !== null ? 'yes' : undefined}
          src={`${effective_src}#t=${shown_at(shape)}`}
          preload="metadata"
          playsInline
          draggable={false}
          aria-label={shape.props.altText || 'Video'}
          onLoadedMetadata={(event) => {
            if (!want_play_ref.current) return
            want_play_ref.current = false
            const film = event.currentTarget
            try {
              film.currentTime = 0
            } catch {}
            void film.play().catch(() => {})
          }}
          onPlay={() => still_set(false)}
          onPause={() => still_set(true)}
        />
      )}
      {still && <PlayMark mark={mark_size(shape)} loading={loading} />}
    </HTMLContainer>
  )
}

// A tap that no tool takes, on a video, plays it: the Mac's hand, a finger while the Pencil
// holds the tools, or a finger holding nothing where it is the pen (`script_drags.ts`). It is
// played as the finger lifts, in the browser's own handling of that lift, as Safari plays
// sound and goes full screen only then.
export function video_taps_install(editor: Editor): () => void {
  let candidate: number | null = null
  return contacts_listen({
    began: (contact) => {
      candidate = contact_free(editor, contact) ? contact.serial : null
    },
    ended: ({ contact, tap, x, y }) => {
      if (contact.serial !== candidate) return

      candidate = null
      const film = tap ? video_at(editor, { x, y }) : null

      if (film !== null) video_play(film)
    },
  })
}

// The video of the shape shown at this point on the screen, when it is a video.
function video_at(editor: Editor, screen: { x: number; y: number }): HTMLVideoElement | null {
  const shape = editor.getShapeAtPoint(editor.screenToPage(screen), { hitInside: true })

  if (shape?.type !== 'video' || editor.isShapeHidden(shape)) return null

  const id = shape.id as TLShapeId
  const selector = `video[data-board-video="${CSS.escape(id)}"]`
  const film = editor.getContainer().querySelector(selector)
  return film instanceof HTMLVideoElement ? film : null
}

type Fullscreen = HTMLVideoElement & { webkitEnterFullscreen?: () => void }

// Full screen, as each browser has it: Safari's own player on an iPhone or iPad, the page's
// full screen elsewhere. A video that is not ready yet plays where it is, with its controls.
function video_play(film: Fullscreen): void {
  assert(film.isConnected, 'a video on the canvas is played')

  if (!film.paused) return void film.pause()

  film.controls = true
  film.muted = false

  // If the media element has not loaded directly (e.g. iPadOS PWA bypassing the service worker),
  // ask BoardVideo to fetch the file through window.fetch() into a local Blob URL.
  if (film.dataset.blobSrc !== 'yes' && (film.error !== null || film.readyState === 0)) {
    film.dispatchEvent(new CustomEvent(video_load_event))
    return
  }

  // Played the first time from its start, whichever frame it showed while still. Safari throws
  // InvalidStateError if currentTime is set before metadata arrives, so wait for it when needed.
  if (film.dataset.played === undefined) {
    const rewind = () => {
      try {
        film.currentTime = 0
      } catch {}
    }

    if (film.readyState >= 1) rewind()
    else film.addEventListener('loadedmetadata', rewind, { once: true })
  }

  film.dataset.played = 'yes'
  const stopped = () => {
    film.pause()
    film.controls = false
    film.removeEventListener('webkitendfullscreen', stopped)
    document.removeEventListener('fullscreenchange', left)
  }
  const left = () => {
    if (document.fullscreenElement !== film) stopped()
  }

  void film.play().catch(() => {})

  try {
    if (typeof film.webkitEnterFullscreen === 'function') {
      film.addEventListener('webkitendfullscreen', stopped)
      film.webkitEnterFullscreen()
    } else if (document.fullscreenEnabled) {
      document.addEventListener('fullscreenchange', left)
      void film.requestFullscreen().catch(stopped)
    }
  } catch {
    // Not ready to go full screen: it plays where it is, and its controls stop it.
    film.removeEventListener('webkitendfullscreen', stopped)
  }
}
