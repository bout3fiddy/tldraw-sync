// The pictures and the video a message took, shown above its words as what they are: tiles
// of their own, shaped to them, not a chip in the slip. On the device that sent them a press
// opens one, whole, over everything: a video plays, pictures are swiped through. Elsewhere,
// and where this device no longer has them, the tile shows what it can and opens nothing.

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { KeyboardEvent, MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { assert } from '../shared/assert'
import { png_header } from '../shared/chat_crop'
import { film_length } from './chat_film'
import type { Mine } from './chat_thread'
import { icon_close, icon_film } from './icons'
import { use_media, type Shown } from './media_kept'
import { film_key, type Thumbs } from './picture_thumbs'
import './chat_media.css'

// The largest a tile stands in the thread, and the largest a small copy is drawn.
const tile_width_px = 264
const tile_height_px = 300
const small_width_px = 120
const tile_edge_min_px = 96

// Shown together, at most four; the last says how many more there are.
const tiles_shown_max = 4

type Seen = { url: string; width: number; height: number }

export function MediaSent({ mine, thumbs, session }: MediaProps) {
  assert(mine.cropped === true || mine.filmed === true, 'a message took pictures or a video')
  const kept = use_media(session, mine.request_id)

  if (mine.filmed) return <FilmSent mine={mine} thumbs={thumbs} kept={kept} />

  return <PicturesSent mine={mine} thumbs={thumbs} kept={kept} />
}

type MediaProps = { mine: Mine; thumbs: Thumbs; session: string }
type SentProps = { mine: Mine; thumbs: Thumbs; kept: Shown | 'gone' | null }

// A small copy's size, read from its header.
function small_seen(url: string | undefined): Seen | null {
  const prefix = 'data:image/png;base64,'

  if (url === undefined || !url.startsWith(prefix)) return null

  const size = png_header(url.slice(prefix.length, prefix.length + 32))
  return size && { url, width: size.width_px, height: size.height_px }
}

// One picture or frame, fitted inside the tile's bounds; a sliver is cut to a usable shape.
function fitted(seen: Pick<Seen, 'width' | 'height'> | null, width_max: number) {
  const { width, height } = seen ?? { width: 16, height: 9 }
  const scale = Math.min(width_max / width, tile_height_px / height)
  const edge_min = Math.min(tile_edge_min_px, width_max)
  return {
    width: Math.round(Math.max(edge_min, Math.min(width_max, width * scale))),
    height: Math.round(Math.max(edge_min, Math.min(tile_height_px, height * scale))),
  }
}

function PicturesSent({ mine, thumbs, kept }: SentProps) {
  const count = mine.pictures_count ?? 1
  const [open, open_set] = useState<number | null>(null)
  const small = mine.request_id === null ? undefined : thumbs[mine.request_id]
  const whole = kept !== null && kept !== 'gone' && kept.pictures.length === count
  const words = count > 1 ? `${count} pictures` : 'Picture'
  const seen: (Seen | null)[] = Array.from({ length: count }, (_, index) =>
    whole ? kept.pictures[index]! : small?.length === count ? small_seen(small[index]) : null,
  )

  // Nothing to show: the word alone, once this device is sure it has nothing.
  if (seen.some((one) => one === null)) return kept === null ? null : <MediaWord words={words} />

  const width_max = whole || kept === null ? tile_width_px : small_width_px
  const box = count === 1 ? fitted(seen[0]!, width_max) : { width: width_max, height: undefined }
  const shown = seen.slice(0, tiles_shown_max) as Seen[]
  const more = count - shown.length
  const name = (index: number) => (count > 1 ? `picture ${index + 1} of ${count}` : 'picture')
  return (
    <div className="media" role="group" aria-label={words} data-count={Math.min(count, 4)}>
      <div className="media__tiles" style={{ width: box.width, height: box.height }}>
        {shown.map((one, index) => (
          <Tile
            key={index}
            url={one.url}
            name={name(index)}
            open={whole ? () => open_set(index) : null}
            more={index === shown.length - 1 && more > 0 ? more : 0}
          />
        ))}
      </div>
      {whole && open !== null && (
        <Viewer pictures={kept.pictures} start={open} close={() => open_set(null)} />
      )}
    </div>
  )
}

type TileProps = {
  url: string
  name: string
  open: (() => void) | null
  more: number
}

function Tile({ url, name, open, more }: TileProps) {
  const inner = (
    <>
      <img src={url} alt="" draggable={false} />
      {more > 0 && <span className="media__more">+{more}</span>}
    </>
  )

  if (open === null) {
    const label = name[0]!.toUpperCase() + name.slice(1)
    return (
      <span className="media__tile" role="img" aria-label={label}>
        {inner}
      </span>
    )
  }

  return (
    <button type="button" className="media__tile" aria-label={`Open ${name}`} onClick={open}>
      {inner}
    </button>
  )
}

function FilmSent({ mine, thumbs, kept }: SentProps) {
  const [open, open_set] = useState(false)
  const film = kept !== null && kept !== 'gone' ? kept.film : null
  const small = mine.request_id === null ? undefined : thumbs[film_key(mine.request_id)]?.[0]
  const frame: Seen | null = film?.poster ?? small_seen(small)
  const length = mine.filmed_seconds === undefined ? null : film_length(mine.filmed_seconds)
  const words = length === null ? 'Video' : `Video · ${length}`

  // Nothing kept and no frame: the word, as on a device that did not send it.
  if (film === null && frame === null) return kept === null ? null : <MediaWord words={words} />

  const box = fitted(frame, film !== null || kept === null ? tile_width_px : small_width_px)
  const inner = (
    <>
      {frame && <img src={frame.url} alt="" draggable={false} />}
      <span className="media__play" aria-hidden="true">
        {icon_film}
      </span>
      {length !== null && <span className="media__length">{length}</span>}
    </>
  )
  return (
    <div className="media" data-count="1">
      <div className="media__tiles" style={box}>
        {film === null ? (
          <span className="media__tile media__film" role="img" aria-label={words}>
            {inner}
          </span>
        ) : (
          <button
            type="button"
            className="media__tile media__film"
            aria-label={`Play ${words.toLowerCase()}`}
            onClick={() => open_set(true)}
          >
            {inner}
          </button>
        )}
      </div>
      {film !== null && open && (
        <Viewer video={film.url} poster={film.poster?.url ?? null} close={() => open_set(false)} />
      )}
    </div>
  )
}

// Where this device has none of it: what it was, in a word.
function MediaWord({ words }: { words: string }) {
  return (
    <div className="media media--word">
      <span className="media__word">
        {words.startsWith('Video') && icon_film}
        {words}
      </span>
    </div>
  )
}

type ViewerProps =
  | {
      pictures: readonly Seen[]
      start: number
      close: () => void
      video?: undefined
    }
  | {
      video: string
      poster: string | null
      close: () => void
      pictures?: undefined
    }

// The picture or video, whole, over the board and the chat until it is closed: by its button,
// Escape, or a press beside it.
function Viewer(props: ViewerProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const { close } = props

  // Shown first, so the strip has its width when it is scrolled to the picture pressed.
  useLayoutEffect(() => {
    const element = dialog.current
    assert(element !== null, 'the viewer is mounted')
    element.showModal()
    return () => element.close()
  }, [])
  const strip = use_strip(props.pictures === undefined ? 0 : props.start)
  const beside = (event: MouseEvent<HTMLElement>) => {
    if (!(event.target as Element).closest('img, video, button')) close()
  }
  // Keys stay in the viewer: Escape closes it, not the chat it was opened from.
  const keys = (event: KeyboardEvent<HTMLDialogElement>) => event.stopPropagation()
  return createPortal(
    <dialog
      ref={dialog}
      className="viewer"
      aria-label={props.video === undefined ? 'Pictures' : 'Video'}
      onClose={close}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onClick={beside}
      onKeyDown={keys}
    >
      {props.video === undefined ? (
        <div className="viewer__strip" ref={strip}>
          {props.pictures.map((one, index) => (
            <div key={index} className="viewer__page">
              <img src={one.url} width={one.width} height={one.height} alt="" />
            </div>
          ))}
        </div>
      ) : (
        <FilmPlayed video={props.video} poster={props.poster} />
      )}
      <button type="button" className="viewer__close" aria-label="Close" onClick={close}>
        {icon_close}
      </button>
    </dialog>,
    document.body,
  )
}

// Pictures lie side by side, a page each, and a swipe goes to the next; the pressed one first.
function use_strip(start: number) {
  const strip = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = strip.current

    if (element !== null) element.scrollLeft = start * element.clientWidth
  }, [start])
  return strip
}

// The video plays at once, where the browser lets it: else its own play button starts it.
function FilmPlayed({ video, poster }: { video: string; poster: string | null }) {
  const played = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    void played.current?.play().catch(() => {})
  }, [])
  return (
    <div className="viewer__page">
      <video ref={played} src={video} poster={poster ?? undefined} controls playsInline />
    </div>
  )
}
