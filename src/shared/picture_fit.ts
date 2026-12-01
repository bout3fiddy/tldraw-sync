// The size a picture the person attaches is sent at: whole, never cropped, as large as a crop
// of the canvas may be. A screenshot of the iPad itself is about halved, which leaves its text
// at the size it has on an ordinary screen.

import { assert } from './assert'
import { crop_dimensions_valid, crop_edge_max, crop_pixels_max } from './chat_crop'

// A picture longer than this many times its width would be a sliver once it fits.
const aspect_max = 64

export type PictureSize = { readonly width: number; readonly height: number }

// `shrink` scales the result down further, for a picture whose bytes did not fit. Null for
// anything that is not a whole, positive size, or that no size within the limits could show.
export function picture_size(width: number, height: number, shrink = 1): PictureSize | null {
  assert(shrink > 0 && shrink <= 1, 'a picture is only ever made smaller')

  if (![width, height].every((edge) => Number.isSafeInteger(edge) && edge > 0)) return null

  if (Math.max(width, height) / Math.min(width, height) > aspect_max) return null

  const by_edge = crop_edge_max / Math.max(width, height)
  const by_area = Math.sqrt(crop_pixels_max / (width * height))
  const scale = Math.min(1, by_edge, by_area) * shrink
  const size = {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
  }
  assert(crop_dimensions_valid(size.width, size.height), 'a fitted picture is within the limits')
  assert(size.width <= width && size.height <= height, 'a picture is never enlarged')
  return size
}

// How much smaller to try next, when a picture at one size took `bytes` and `bytes_max` fit.
// Bytes follow area, so the edge follows its square root; a margin saves a further attempt.
export function picture_shrink(shrink: number, bytes: number, bytes_max: number): number {
  assert(bytes > bytes_max && bytes_max > 0, 'only a picture that did not fit is shrunk')

  const next = shrink * Math.min(0.9, Math.sqrt(bytes_max / bytes) * 0.95)
  assert(next > 0 && next < shrink, 'each attempt is smaller than the last')
  return next
}
