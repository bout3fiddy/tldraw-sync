// A video on the canvas, one the board keeps (`shared/canvas_video.ts`). It shows its first
// frame, with a play mark while it is still, and never plays by itself: a board of videos
// playing would cost an iPad the memory its canvas needs. A touch on it plays it full screen,
// with its sound, on the screen it was touched on; closing that stops it where it was, and the
// next touch goes on from there.

import { useState } from 'react'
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
  const mark = Math.max(24, Math.min(shape.props.w, shape.props.h) * 0.16)

  // The frame it shows while still is at its time, in seconds: its first, unless the shape
  // names another, as a video that opens on blank paper might. It is asked for by the time at
  // the end of its address: Safari shows none of a video it has only the length of.
  const time = shape.props.time
  const shown_at = Number.isFinite(time) && time > 0 ? time : 0.001
  return (
    <HTMLContainer id={shape.id} className="board-video">
      {src !== null && (
        <video
          className="board-video__film"
          data-board-video={shape.id}
          src={`${src}#t=${shown_at}`}
          preload="metadata"
          playsInline
          draggable={false}
          aria-label={shape.props.altText || 'Video'}
          onPlay={() => still_set(false)}
          onPause={() => still_set(true)}
        />
      )}
      {still && (
        <span
          className="board-video__play"
          style={{ width: mark * 1.5, height: mark }}
          aria-hidden="true"
        >
          <svg viewBox="0 0 24 24" style={{ width: mark * 0.5, height: mark * 0.5 }}>
            <path d="M7 4.5v15l12.5-7.5z" fill="currentColor" />
          </svg>
        </span>
      )}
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

  // Played the first time from its start, whichever frame it showed while still.
  if (film.dataset.played === undefined) film.currentTime = 0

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
