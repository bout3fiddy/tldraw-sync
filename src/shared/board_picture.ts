// A picture on a board: a PNG the board itself keeps, named by the sha256 of its bytes. The
// canvas holds an image shape and an asset record that name the file by that hash. Neither
// ever carries bytes or an address outside the board, and the board refuses any that would.

import { assert } from './assert'
import { board_id_pattern, board_query } from './board_session'
import { canvas_video_shape_problem } from './canvas_video'

export const path_picture = '/api/picture'
export const picture_route = 'picture'

// A design at twice its size, as a design tool exports it, fits. A page shows a few dozen, and
// a board of many pages keeps many more: what a page is sent is held down by the copies below.
export const picture_bytes_max = 8 * 1024 * 1024
export const picture_base64_max = Math.ceil(picture_bytes_max / 3) * 4
export const picture_edge_max = 8192
export const picture_pixels_max = 32 * 1024 * 1024
export const pictures_page_max = 64
export const pictures_count_max = 1024
export const pictures_bytes_max = 512 * 1024 * 1024
export const picture_hash_pattern = /^[0-9a-f]{64}$/

export type Picture = { hash: string; width: number; height: number; bytes: number }

// The record the canvas keeps for a picture. Every field follows from the file and the board,
// so there is one record a picture can have, and the board can tell any other from it.
export type PictureAsset = ReturnType<typeof picture_asset>

export const picture_asset_id = (hash: string) => `asset:${hash}`

export function picture_hash_of(asset_id: unknown): string | null {
  if (typeof asset_id !== 'string' || !asset_id.startsWith('asset:')) return null

  const hash = asset_id.slice('asset:'.length)
  return picture_hash_pattern.test(hash) ? hash : null
}

export function picture_src(session: string, hash: string): string {
  assert(board_id_pattern.test(session), 'a picture belongs to one board')
  assert(picture_hash_pattern.test(hash), 'a picture is named by its hash')
  return `${path_picture}?${board_query(session)}&hash=${hash}`
}

// A page is sent a picture no wider than the screen draws it. Given each picture whole, an
// iPad decoded a board of screenshots into hundreds of megabytes, ran out of graphics memory,
// and stopped painting the canvas, instruments and all, until a reload. The widths a copy is
// made at are powers of two, so a page asks again only when the zoom doubles or halves, and
// the board makes few copies of each picture.
export const picture_copy_width_min = 64
export const picture_copy_param = 'w'

// The width of the copy to show a picture `width` pixels wide drawn over `drawn_px` of the
// screen's own pixels: the narrowest that is no narrower than that. Null for the picture
// itself, when no copy narrower than it would do.
export function picture_copy_width(width: number, drawn_px: number): number | null {
  assert(Number.isInteger(width) && width >= 1, 'a picture has a width')
  assert(!Number.isNaN(drawn_px), 'a picture is drawn over some width')
  const wanted = Math.max(picture_copy_width_min, Math.ceil(drawn_px))
  const copy = 2 ** Math.ceil(Math.log2(wanted))
  assert(copy >= wanted && copy >= picture_copy_width_min, 'a copy shows all that is drawn')
  return copy < width ? copy : null
}

// Whether a board makes a copy `copy` pixels wide of a picture `width` pixels wide.
export function picture_copy_proper(width: number, copy: number): boolean {
  assert(Number.isInteger(width) && width >= 1, 'a picture has a width')
  const min = picture_copy_width_min
  assert(min > 0 && (min & (min - 1)) === 0, 'the narrowest copy is a power of two')
  const power = Number.isInteger(copy) && copy > 0 && (copy & (copy - 1)) === 0
  return power && copy >= min && copy < width
}

// Where a page fetches a picture to draw it `drawn_px` wide.
export function picture_src_drawn(src: string, width: number, drawn_px: number): string {
  assert(src.startsWith(`${path_picture}?`), 'a copy is of a picture the board keeps')
  const copy = picture_copy_width(width, drawn_px)
  assert(copy === null || picture_copy_proper(width, copy), 'a page asks for a copy a board makes')
  return copy === null ? src : `${src}&${picture_copy_param}=${copy}`
}

export function picture_asset(session: string, picture: Picture) {
  assert(picture.width >= 1 && picture.height >= 1, 'a picture has a size')
  assert(picture.bytes >= 1 && picture.bytes <= picture_bytes_max, 'a picture is bounded')
  return {
    id: picture_asset_id(picture.hash),
    typeName: 'asset' as const,
    type: 'image' as const,
    props: {
      name: 'picture',
      src: picture_src(session, picture.hash),
      w: picture.width,
      h: picture.height,
      mimeType: 'image/png',
      isAnimated: false,
      fileSize: picture.bytes,
    },
    meta: {},
  }
}

// Whether an asset record a page or an agent offers is exactly the board's own for a picture.
export function picture_asset_proper(record: unknown, session: string, picture: Picture): boolean {
  assert(picture_hash_pattern.test(picture.hash), 'the picture is one the board keeps')
  assert(board_id_pattern.test(session), 'a record is judged for one board')
  const own = picture_asset(session, picture)
  const offered = record as Partial<PictureAsset> | null

  if (typeof offered !== 'object' || offered === null || offered.id !== own.id) return false

  if (offered.typeName !== 'asset' || offered.type !== 'image') return false

  if (typeof offered.meta !== 'object' || offered.meta === null) return false

  if (Object.keys(offered.meta).length !== 0) return false

  const props = offered.props as Record<string, unknown> | undefined
  const keys = Object.keys(own.props) as (keyof typeof own.props)[]
  return (
    typeof props === 'object' &&
    props !== null &&
    Object.keys(props).length === keys.length &&
    keys.every((key) => props[key] === own.props[key])
  )
}

// What a canvas may not hold: anything that shows bytes or pages from outside the board.
export const shape_types_foreign = ['bookmark', 'embed'] as const

// Why a shape may not be on this board, or null. `kept` says whether a picture is on hand, and
// `shown` whether a video is (`canvas_video.ts`). `partial` is an update, which keeps the
// picture or video it had when it names none.
export function picture_shape_problem(
  shape: { type?: unknown; props?: unknown; id?: unknown },
  kept: (hash: string) => boolean,
  partial = false,
  shown: (hash: string) => boolean = () => false,
): string | null {
  assert(typeof kept === 'function', 'the board says which pictures it keeps')
  assert(typeof shape === 'object' && shape !== null, 'a shape is a record')

  if ((shape_types_foreign as readonly unknown[]).includes(shape.type)) {
    return `${String(shape.id)}: a board holds no ${String(shape.type)}`
  }

  if (shape.type === 'video') return canvas_video_shape_problem(shape, shown, partial)

  if (shape.type !== 'image') return null

  const props = (shape.props ?? {}) as { assetId?: unknown; url?: unknown }
  const hash = picture_hash_of(props.assetId)
  const unnamed = partial && props.assetId === undefined

  if (!unnamed && (hash === null || !kept(hash))) {
    return `${String(shape.id)}: an image names a picture this board keeps, as asset:<sha256>`
  }

  if (props.url !== undefined && props.url !== '') {
    return `${String(shape.id)}: a picture on a board is not a link`
  }

  return null
}
