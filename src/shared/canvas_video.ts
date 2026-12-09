// A video on the canvas: one the board keeps (`chat_video.ts`), shown by a video shape that
// names it as asset:<sha256>. A page fetches it from the board's own address, a part at a time
// as a browser plays a video, and only while the canvas shows it. As with a picture, nothing
// on a canvas plays bytes from anywhere else, and the board refuses any record that would.

import { assert } from './assert'
import { board_id_pattern, board_query } from './board_session'
import { video_bytes_max, video_hash_pattern, type VideoKept } from './chat_video'

// Where a page fetches a video the canvas shows, and where the board's agent asks it shown.
export const path_canvas_video = '/api/video'
export const canvas_video_route = 'video/show'

// The containers a canvas plays: those whose picture size the board can read, as every phone,
// iPad and Mac writes them. A WebM is for an agent to see, not for the canvas.
export const canvas_video_types = ['video/mp4', 'video/quicktime'] as const

export const canvas_video_edge_max = 16384

export type CanvasVideo = VideoKept & { width: number; height: number }

export const canvas_video_asset_id = (hash: string) => `asset:${hash}`

export function canvas_video_src(session: string, hash: string): string {
  assert(board_id_pattern.test(session), 'a video belongs to one board')
  assert(video_hash_pattern.test(hash), 'a video is named by its hash')
  return `${path_canvas_video}?${board_query(session)}&hash=${hash}`
}

export function canvas_video_playable(type: string): boolean {
  assert(typeof type === 'string', 'a container is named')
  const playable = canvas_video_types.some((known) => known === type)
  assert(!playable || type.startsWith('video/'), 'the canvas plays only videos')
  return playable
}

const edge_valid = (edge: unknown): edge is number =>
  Number.isInteger(edge) && (edge as number) >= 1 && (edge as number) <= canvas_video_edge_max

export function canvas_video_asset(session: string, video: CanvasVideo) {
  assert(edge_valid(video.width) && edge_valid(video.height), 'a video has a size')
  assert(video.bytes >= 1 && video.bytes <= video_bytes_max, 'a video is bounded')
  assert(canvas_video_playable(video.type), 'the canvas plays the video')
  return {
    id: canvas_video_asset_id(video.sha256),
    typeName: 'asset' as const,
    type: 'video' as const,
    props: {
      name: 'video',
      src: canvas_video_src(session, video.sha256),
      w: video.width,
      h: video.height,
      mimeType: video.type,
      isAnimated: true,
      fileSize: video.bytes,
    },
    meta: {},
  }
}

// Whether an asset record a page or an agent offers is the board's own for a video it keeps.
// Its size is the one field the file does not fix for the board without reading it again: it
// says only how large the video first shows, so any proper size is taken as it is.
export function canvas_video_asset_proper(
  record: unknown,
  session: string,
  video: VideoKept,
): boolean {
  assert(video_hash_pattern.test(video.sha256), 'the video is one the board keeps')
  assert(board_id_pattern.test(session), 'a record is judged for one board')
  const offered = record as { id?: unknown; typeName?: unknown; type?: unknown } | null

  if (typeof offered !== 'object' || offered === null) return false

  const props = (offered as { props?: Record<string, unknown> }).props
  const meta = (offered as { meta?: unknown }).meta

  if (typeof props !== 'object' || props === null || !canvas_video_playable(video.type)) {
    return false
  }

  const sized = { width: props.w as number, height: props.h as number }

  if (!edge_valid(sized.width) || !edge_valid(sized.height)) return false

  const own = canvas_video_asset(session, { ...video, ...sized })
  const keys = Object.keys(own.props) as (keyof typeof own.props)[]
  return (
    offered.id === own.id &&
    offered.typeName === 'asset' &&
    offered.type === 'video' &&
    typeof meta === 'object' &&
    meta !== null &&
    Object.keys(meta).length === 0 &&
    Object.keys(props).length === keys.length &&
    keys.every((key) => props[key] === own.props[key])
  )
}

// Why a video shape may not be on this board, or null. `shown` says whether the canvas holds
// the board's own record of the video it names. `partial` is an update, which keeps the video
// it had when it names none.
export function canvas_video_shape_problem(
  shape: { props?: unknown; id?: unknown },
  shown: (hash: string) => boolean,
  partial: boolean,
): string | null {
  assert(typeof shown === 'function', 'the board says which videos it shows')
  assert(typeof shape === 'object' && shape !== null, 'a shape is a record')
  const props = (shape.props ?? {}) as { assetId?: unknown; url?: unknown }
  const id = props.assetId
  const hash = typeof id === 'string' && id.startsWith('asset:') ? id.slice('asset:'.length) : ''
  const unnamed = partial && id === undefined

  if (!unnamed && !(video_hash_pattern.test(hash) && shown(hash))) {
    return `${String(shape.id)}: a video names one this board keeps, as asset:<sha256>`
  }

  if (props.url !== undefined && props.url !== '') {
    return `${String(shape.id)}: a video on a board is not a link`
  }

  return null
}

// The size of the picture in an MP4 or QuickTime file, from the header of its first track
// that has one, turned as the file says to show it; or null. `read` gives the bytes from an
// offset, as many as it has up to the length asked. Only box headers and the movie box are
// read, never the media.
export async function mp4_picture_size(
  read: (from: number, length: number) => Promise<Uint8Array>,
  bytes: number,
): Promise<{ width: number; height: number } | null> {
  assert(Number.isSafeInteger(bytes) && bytes > 0, 'a file has bytes')
  assert(typeof read === 'function', 'a file is read in parts')
  let at = 0

  for (let boxes = 0; at + 8 <= bytes && boxes < mp4_top_boxes_max; boxes++) {
    const box = box_read(await read(at, 16), 0, bytes - at)

    if (box === null) return null

    if (box.type === 'moov') {
      if (box.size > mp4_movie_bytes_max) return null

      const movie = await read(at, box.size)
      return movie.length === box.size ? movie_size(movie, box.head, box.size) : null
    }

    at += box.size
  }

  return null
}

const mp4_top_boxes_max = 64
const mp4_movie_bytes_max = 64 * 1024 * 1024

type Box = { type: string; size: number; head: number }

// The box at `at`: its type, its whole size and the size of its header, within `room`.
function box_read(data: Uint8Array, at: number, room: number): Box | null {
  assert(Number.isInteger(at) && at >= 0, 'a box is read from a place in its bytes')
  assert(room >= 0, 'a box is read within what is left')

  if (data.length - at < 8) return null

  const view = new DataView(data.buffer, data.byteOffset + at, data.length - at)
  const short = view.getUint32(0)
  const type = String.fromCharCode(...data.subarray(at + 4, at + 8))
  let size = short
  let head = 8

  if (short === 1) {
    if (data.length - at < 16) return null

    size = Number(view.getBigUint64(8))
    head = 16
  } else if (short === 0) {
    size = room
  }

  if (!Number.isSafeInteger(size) || size < head || size > room) return null

  assert(head === 8 || head === 16, 'a box header is short or long')
  return { type, size, head }
}

// The first track header in the movie box with a picture to it.
function movie_size(movie: Uint8Array, from: number, to: number) {
  assert(from >= 0 && from <= to && to <= movie.length, 'a movie is read within its box')

  for (let at = from, n = 0; at + 8 <= to && n < mp4_top_boxes_max; n++) {
    const box = box_read(movie, at, to - at)

    if (box === null) return null

    if (box.type === 'trak') {
      const size = track_size(movie, at + box.head, at + box.size)

      if (size !== null) return size
    }

    at += box.size
  }

  return null
}

function track_size(movie: Uint8Array, from: number, to: number) {
  assert(from >= 0 && from <= to && to <= movie.length, 'a track is read within its box')

  for (let at = from, n = 0; at + 8 <= to && n < mp4_top_boxes_max; n++) {
    const box = box_read(movie, at, to - at)

    if (box === null) return null

    if (box.type === 'tkhd') return header_size(movie, at, box)

    at += box.size
  }

  return null
}

function header_size(movie: Uint8Array, from: number, box: Box) {
  assert(box.type === 'tkhd', 'a track header is read')

  if (box.head !== 8) return null

  assert(from + box.size <= movie.length, 'a track header is within its movie')
  const view = new DataView(movie.buffer, movie.byteOffset + from, box.size)
  const version = movie[from + 8]
  const matrix_at = 8 + (version === 1 ? 44 : 32) + 8
  const size_at = matrix_at + 36

  if (box.size < size_at + 8) return null

  const width = Math.round(view.getUint32(size_at) / 65536)
  const height = Math.round(view.getUint32(size_at + 4) / 65536)

  if (!edge_valid(width) || !edge_valid(height)) return null

  // A phone held upright films on its side and says so here: a quarter turn swaps the sides.
  const turned = view.getInt32(matrix_at) === 0 && view.getInt32(matrix_at + 4) !== 0
  assert(edge_valid(width) && edge_valid(height), 'a picture has proper sides')
  return turned ? { width: height, height: width } : { width, height }
}
