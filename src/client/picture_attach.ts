// A picture the person chooses, pastes or drops, such as a screenshot taken on the iPad, made
// into what a crop of the canvas already is: one bounded PNG. The browser decodes whatever it
// was given and the page draws it again, smaller if need be, so only pixels of a known size
// leave the device, never the file, its name, or what a camera wrote into it.

import { crop_bytes_max, crop_draft_valid, png_header, type CropDraft } from '../shared/chat_crop'
import { picture_shrink, picture_size } from '../shared/picture_fit'
import { png_pixels_only } from '../shared/png'

// What the page will ask a browser to decode. A screenshot is a few megabytes and a few
// million pixels; a phone's largest photo is 48 million, which a pad can still hold decoded.
export const picture_file_bytes_max = 48 * 1024 * 1024
export const picture_source_pixels_max = 50_000_000
const attempts_max = 8

// Written for the person choosing: each says what to do next.
export class PictureError extends Error {}

const unreadable = () => new PictureError('Cannot read this picture. Choose another.')

// The first image among what was chosen, pasted or dropped, if any.
export function picture_among(files: FileList | null | undefined): File | null {
  for (const file of Array.from(files ?? [])) {
    if (file.type.startsWith('image/')) return file
  }

  return null
}

// Every image among what was chosen, pasted or dropped, in the order given.
export function pictures_among(files: FileList | null | undefined): File[] {
  return Array.from(files ?? []).filter((file) => file.type.startsWith('image/'))
}

export function bytes_base64(bytes: Uint8Array): string {
  let binary = ''

  for (let start = 0; start < bytes.length; start += 0x4000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x4000))
  }

  return btoa(binary)
}

// The picture's size, read from its header before anything is decoded.
async function measured(file: Blob): Promise<{ width: number; height: number }> {
  const url = URL.createObjectURL(file)
  const image = new Image()

  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(unreadable())
      image.src = url
    })
    return { width: image.naturalWidth, height: image.naturalHeight }
  } finally {
    URL.revokeObjectURL(url)
    image.removeAttribute('src')
  }
}

async function encoded(bitmap: ImageBitmap, width: number, height: number): Promise<Uint8Array> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')

  if (context === null) throw unreadable()

  context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, 0, 0, width, height)
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))

  // Give the pixels back at once: a pad keeps few large canvases alive.
  canvas.width = 0
  canvas.height = 0

  if (blob === null) throw unreadable()

  const pixels = png_pixels_only(new Uint8Array(await blob.arrayBuffer()))

  if (pixels === null) throw unreadable()

  return pixels
}

export async function picture_draft(file: Blob, session: string): Promise<CropDraft> {
  if (!file.type.startsWith('image/')) throw new PictureError('Choose a picture.')

  if (file.size === 0 || file.size > picture_file_bytes_max) {
    throw new PictureError('This picture is too large to read. Choose a smaller one.')
  }

  const source = await measured(file)

  if (source.width < 1 || source.height < 1) throw unreadable()

  if (picture_size(source.width, source.height) === null) {
    throw new PictureError('This picture is too narrow to send whole.')
  }

  if (source.width * source.height > picture_source_pixels_max) {
    throw new PictureError('This picture is too large to read. Choose a smaller one.')
  }

  let bitmap: ImageBitmap

  try {
    bitmap = await createImageBitmap(file)
  } catch {
    throw unreadable()
  }

  try {
    let shrink = 1

    for (let attempt = 0; attempt < attempts_max; attempt++) {
      const size = picture_size(bitmap.width, bitmap.height, shrink)

      if (size === null) throw new PictureError('This picture is too narrow to send whole.')

      const pixels = await encoded(bitmap, size.width, size.height)

      if (pixels.byteLength > crop_bytes_max) {
        shrink = picture_shrink(shrink, pixels.byteLength, crop_bytes_max)
        continue
      }

      const draft = { session, png: bytes_base64(pixels), ...size }
      const header = png_header(draft.png)

      if (header?.width_px !== size.width || header.height_px !== size.height) throw unreadable()

      if (!crop_draft_valid(draft, session)) throw unreadable()

      return draft
    }

    throw new PictureError('This picture has too much detail to send. Choose a simpler one.')
  } finally {
    bitmap.close()
  }
}
