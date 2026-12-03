import { png_size } from './png'
import { board_id_pattern } from './board_session'

// At one pixel per screen CSS pixel a normal iPad detail fits without a giant bitmap. The
// bytes leave room for a whole iPad screenshot, fitted to these edges, with its text legible:
// a picture the person attaches goes the same way as a crop of the canvas.
export const crop_edge_max = 1536
export const crop_pixels_max = 1024 * 1024
export const crop_bytes_max = 768 * 1024
export const crop_base64_max = Math.ceil(crop_bytes_max / 3) * 4

// One message carries up to ten pictures. Together they take no more room than two at
// their largest, so a message with a recording still fits the journal's room for pictures
// (`crop_log_max`) whatever else is said. A device is the nearer limit: an unsent message
// waits whole in the browser's storage for the board, which spares a few megabytes.
export const pictures_count_max = 10
export const pictures_base64_max = 2 * crop_base64_max
export const base64_length = (bytes: number) => Math.ceil(bytes / 3) * 4
export const crop_dimensions_valid = (width: number, height: number) =>
  [width, height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= crop_edge_max) &&
  width * height <= crop_pixels_max

export type CropDraft = { session: string; width: number; height: number; png: string }
export type CropRef = Omit<CropDraft, 'png'> & { bytes: number; sha256: string }

// Check the decoded header before handing a persisted data URL to the browser image decoder.
export const png_header = (base64: string) => {
  if (!base64.startsWith('iVBORw0KGgo') || base64.length < 32) return null

  let header: string

  try {
    header = atob(base64.slice(0, 32))
  } catch {
    return null
  }

  return png_size(Uint8Array.from(header, (c) => c.charCodeAt(0)))
}

export const preview_length_max = 32768
export const preview_valid = (url: unknown) => {
  const prefix = 'data:image/png;base64,'

  if (typeof url !== 'string' || url.length > preview_length_max || !url.startsWith(prefix)) {
    return false
  }

  const size = png_header(url.slice(prefix.length, prefix.length + 32))
  return size !== null && size.width_px <= 100 && size.height_px <= 100
}

export const crop_draft_valid = (value: unknown, session: string): value is CropDraft => {
  const c = value as CropDraft | null

  if (
    !c ||
    Object.keys(c).length !== 4 ||
    typeof c.session !== 'string' ||
    c.session !== session ||
    !board_id_pattern.test(session) ||
    !crop_dimensions_valid(c.width, c.height) ||
    typeof c.png !== 'string' ||
    c.png.length > crop_base64_max
  )
    return false

  const size = png_header(c.png)
  return size?.width_px === c.width && size.height_px === c.height
}

export const crop_ref_valid = (value: unknown, session?: string): value is CropRef => {
  const c = value as CropRef | null
  return (
    !!c &&
    Object.keys(c).length === 5 &&
    typeof c.session === 'string' &&
    board_id_pattern.test(c.session) &&
    (session === undefined || session === c.session) &&
    crop_dimensions_valid(c.width, c.height) &&
    Number.isSafeInteger(c.bytes) &&
    c.bytes > 0 &&
    c.bytes <= crop_bytes_max &&
    typeof c.sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(c.sha256)
  )
}

// The pictures of one message after its first: one to nine, of the first one's board, and
// with the first no larger together than a message may carry.
export const crops_valid = (value: unknown, first: CropRef): value is CropRef[] =>
  Array.isArray(value) &&
  value.length >= 1 &&
  value.length < pictures_count_max &&
  value.every((crop) => crop_ref_valid(crop, first.session)) &&
  [first, ...(value as CropRef[])].reduce((total, crop) => total + base64_length(crop.bytes), 0) <=
    pictures_base64_max
