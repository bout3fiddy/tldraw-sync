// A board's picture made narrower, for a page that draws it small (`shared/board_picture.ts`).
// The picture is decoded, averaged down over the area each new pixel covers, and written again
// as a PNG. Its colour chunks are copied, so a screenshot in Display P3 is read in P3 as the
// original is. Any PNG a board keeps can be read: every colour type and bit depth, interlaced
// or not. A stream that does not decode is refused here, as a browser shows nothing for it.

import { crc32, deflateSync, inflateSync } from 'node:zlib'
import { assert } from '../shared/assert'
import { picture_edge_max, picture_pixels_max } from '../shared/board_picture'

type Header = {
  readonly width: number
  readonly height: number
  readonly depth: number
  readonly colour: number
  readonly interlaced: boolean
}

// What a picture shows: 8-bit RGBA, row by row, without the premultiplication a browser does.
export type Pixels = { readonly width: number; readonly height: number; readonly rgba: Uint8Array }

type Parts = {
  readonly header: Header
  readonly palette: Uint8Array | null
  readonly transparency: Uint8Array | null
  readonly pixels: Uint8Array
  readonly colour_chunks: readonly Uint8Array[]
}

const png_signature = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)
const png_chunks_max = 4096

// The chunks that say how a picture's numbers are colours. Copied whole, checksum and all.
const colour_chunk_types = new Set(['iCCP', 'sRGB', 'gAMA', 'cHRM', 'cICP'])

// Samples in a pixel, by colour type: grey, RGB, palette index, grey and alpha, RGBA.
const channels_of: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }

// Adam7: where each pass starts, and how far apart its pixels are, across and down.
const adam7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const

// The picture `width` pixels wide, or null when its bytes cannot be read as a PNG.
export function png_scale(png: Uint8Array, width: number): Uint8Array | null {
  assert(Number.isInteger(width) && width >= 1, 'a copy has a width')
  const parts = png_parts(png)

  if (parts === null || width >= parts.header.width) return null

  const pixels = png_pixels(parts)

  if (pixels === null) return null

  const height = Math.max(1, Math.round((pixels.height * width) / pixels.width))
  const copy = png_encode(pixels_average(pixels, width, height), parts.colour_chunks)
  assert(copy.byteLength > png_signature.length, 'a copy is a whole PNG')
  return copy
}

// What a PNG shows, or null when its bytes cannot be read as one.
export function png_decode(png: Uint8Array): Pixels | null {
  const parts = png_parts(png)
  const pixels = parts === null ? null : png_pixels(parts)
  assert(pixels === null || pixels.rgba.byteLength === pixels.width * pixels.height * 4, 'whole')
  assert(pixels === null || pixels.width === parts!.header.width, 'a picture is as wide as it says')
  return pixels
}

function png_header(data: Uint8Array): Header | null {
  assert(data.byteLength === 13, 'a header is thirteen bytes')
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const header = {
    width: view.getUint32(0),
    height: view.getUint32(4),
    depth: data[8]!,
    colour: data[9]!,
    interlaced: data[12] === 1,
  }
  const depths: Record<number, readonly number[]> = {
    0: [1, 2, 4, 8, 16],
    2: [8, 16],
    3: [1, 2, 4, 8],
    4: [8, 16],
    6: [8, 16],
  }

  if (!depths[header.colour]?.includes(header.depth) || data[10] !== 0 || data[11] !== 0) {
    return null
  }

  if (data[12]! > 1 || header.width < 1 || header.height < 1) return null

  if (header.width > picture_edge_max || header.height > picture_edge_max) return null

  assert(header.width >= 1 && header.height >= 1, 'a picture read has pixels')
  return header.width * header.height > picture_pixels_max ? null : header
}

// The chunks a picture is read from. Each one is in bounds and checks out.
function png_parts(png: Uint8Array): Parts | null {
  assert(png instanceof Uint8Array, 'a picture is bytes')

  if (png.byteLength < 57 || png_signature.some((byte, at) => png[at] !== byte)) return null

  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const found = { palette: null as Uint8Array | null, transparency: null as Uint8Array | null }
  const colour_chunks: Uint8Array[] = []
  const drawn: Uint8Array[] = []
  let header: Header | null = null

  for (let at = png_signature.length, n = 0; n < png_chunks_max; n++) {
    if (png.byteLength - at < 12) return null

    const end = at + 12 + view.getUint32(at)
    assert(end >= at + 12, 'every chunk moves the reading on')

    if (end > png.byteLength) return null

    const type = String.fromCharCode(...png.subarray(at + 4, at + 8))
    const data = png.subarray(at + 8, end - 4)

    if (crc32(png.subarray(at + 4, end - 4)) !== view.getUint32(end - 4)) return null

    if (type === 'IHDR' && at === png_signature.length && data.byteLength === 13) {
      header = png_header(data)
    }

    if (header === null) return null

    if (type === 'PLTE') found.palette = data
    else if (type === 'tRNS') found.transparency = data
    else if (type === 'IDAT') drawn.push(data)
    else if (colour_chunk_types.has(type)) colour_chunks.push(png.subarray(at, end))

    if (type === 'IEND') {
      const pixels = Buffer.concat(drawn)
      return drawn.length === 0 ? null : { header, ...found, pixels, colour_chunks }
    }

    at = end
  }

  return null
}

type Pass = {
  readonly x0: number
  readonly y0: number
  readonly dx: number
  readonly dy: number
  readonly width: number
  readonly height: number
  readonly stride: number
  readonly step: number
}

// The passes a picture's rows come in, each with how many bytes a row of it takes and how far
// back its filters look: one pass, or Adam7's seven, less any that hold no pixel.
function passes_of(header: Header): Pass[] {
  const bits = channels_of[header.colour]! * header.depth
  assert(bits >= 1 && bits <= 64, 'a pixel is up to eight bytes')
  const passes = (header.interlaced ? adam7 : ([[0, 0, 1, 1]] as const)).map(([x0, y0, dx, dy]) => {
    const width = Math.ceil((header.width - x0) / dx)
    const height = Math.ceil((header.height - y0) / dy)
    const stride = Math.ceil((width * bits) / 8)
    return { x0, y0, dx, dy, width, height, stride, step: Math.max(1, bits / 8) }
  })
  const held = passes.filter((pass) => pass.width > 0 && pass.height > 0)
  assert(held.length >= 1 && held[0]!.x0 === 0 && held[0]!.y0 === 0, 'a picture has a first pass')
  return held
}

// The whole picture as 8-bit RGBA, or null when its pixel data is not what its header says.
function png_pixels(parts: Parts): Pixels | null {
  const { header } = parts
  const passes = passes_of(header)
  const bytes = passes.reduce((sum, pass) => sum + pass.height * (pass.stride + 1), 0)
  const raw = inflated(parts.pixels, bytes)
  const paletted = header.colour === 3

  if (raw === null || (paletted && (parts.palette?.byteLength ?? 1) % 3 !== 0)) return null

  const rgba = new Uint8Array(header.width * header.height * 4)
  const line = new Uint8Array(header.width * 4)
  let at = 0

  for (const { x0, y0, dx, dy, width, height, stride, step } of passes) {
    let above: Uint8Array = new Uint8Array(stride)

    for (let y = 0; y < height; y++, at += stride + 1) {
      const row = raw.subarray(at + 1, at + 1 + stride)

      if (row.byteLength !== stride) return null

      if (!row_unfilter(raw[at]!, row, above, step) || !row_rgba(parts, row, width, line)) {
        return null
      }

      line_place(line, width, rgba, ((y0 + y * dy) * header.width + x0) * 4, dx)
      above = row
    }
  }

  assert(at === bytes, 'every row of every pass was read')
  return at === raw.byteLength ? { width: header.width, height: header.height, rgba } : null
}

// Puts a row's pixels in their places in the picture: side by side, or `dx` apart in a pass.
function line_place(line: Uint8Array, width: number, rgba: Uint8Array, to: number, dx: number) {
  assert(to + ((width - 1) * dx + 1) * 4 <= rgba.byteLength, 'a row lies within the picture')
  assert(width * 4 <= line.byteLength, 'the line holds the row')

  if (dx === 1) {
    rgba.set(line.subarray(0, width * 4), to)
    return
  }

  for (let x = 0; x < width; x++) {
    for (let c = 0; c < 4; c++) rgba[to + x * dx * 4 + c] = line[x * 4 + c]!
  }
}

// The pixel data inflated, or null when it is not a zlib stream or holds more than the
// picture's rows: a small file is never let grow without bound.
function inflated(data: Uint8Array, bytes_max: number): Uint8Array | null {
  assert(data.byteLength > 0, 'a picture has pixel data')
  assert(bytes_max >= 2, 'a picture has a row of at least one byte and its filter')
  let raw: Uint8Array

  try {
    raw = inflateSync(data, { maxOutputLength: bytes_max })
  } catch {
    return null
  }

  assert(raw.byteLength <= bytes_max, 'pixel data is bounded by the picture')
  return raw
}

// Undoes a row's filter in place, against the row above it as already undone.
function row_unfilter(filter: number, row: Uint8Array, above: Uint8Array, step: number): boolean {
  assert(row.byteLength === above.byteLength, 'rows of one pass are the same length')
  assert(step >= 1 && step <= 8, 'a filter looks back up to one pixel')
  const n = row.byteLength

  if (filter === 1) for (let i = step; i < n; i++) row[i] = row[i]! + row[i - step]!
  else if (filter === 2) for (let i = 0; i < n; i++) row[i] = row[i]! + above[i]!
  else if (filter === 3) {
    for (let i = 0; i < n; i++) {
      row[i] = row[i]! + (((i >= step ? row[i - step]! : 0) + above[i]!) >> 1)
    }
  } else if (filter === 4) {
    for (let i = 0; i < n; i++) {
      const left = i >= step ? row[i - step]! : 0
      row[i] = row[i]! + paeth(left, above[i]!, i >= step ? above[i - step]! : 0)
    }
  }

  return filter <= 4
}

function paeth(left: number, up: number, corner: number): number {
  const p = left + up - corner
  const to_left = Math.abs(p - left)
  const to_up = Math.abs(p - up)
  const to_corner = Math.abs(p - corner)
  return to_left <= to_up && to_left <= to_corner ? left : to_up <= to_corner ? up : corner
}

type Sample = (row: Uint8Array, i: number) => number

// One undone row as RGBA in `line`. False for a palette index the palette does not hold.
function row_rgba(parts: Parts, row: Uint8Array, width: number, line: Uint8Array): boolean {
  const { depth, colour } = parts.header
  assert(line.byteLength >= width * 4, 'a line holds the row')
  assert(row.byteLength * 8 >= width * channels_of[colour]! * depth, 'the row holds its pixels')

  if (depth === 8 && colour === 6) {
    line.set(row)
    return true
  }

  const sample = sample_reader(depth)

  if (colour === 3) return row_palette(parts, row, width, line, sample)

  // A sample as eight bits: the nearest to it, as a browser rounds.
  const level = (v: number) => Math.round((v * 255) / (2 ** depth - 1))
  const alpha = colour === 4 || colour === 6
  const channels = channels_of[colour]!
  const clear = clear_of(parts)

  for (let x = 0, to = 0; x < width; x++, to += 4) {
    const r = sample(row, x * channels)
    const g = colour === 0 || colour === 4 ? r : sample(row, x * channels + 1)
    const b = colour === 0 || colour === 4 ? r : sample(row, x * channels + 2)
    line[to] = level(r)
    line[to + 1] = level(g)
    line[to + 2] = level(b)
    const cleared = clear !== null && r === clear[0] && g === clear[1] && b === clear[2]
    line[to + 3] = alpha ? level(sample(row, x * channels + channels - 1)) : cleared ? 0 : 255
  }

  return true
}

function row_palette(
  parts: Parts,
  row: Uint8Array,
  width: number,
  line: Uint8Array,
  sample: Sample,
): boolean {
  const palette = parts.palette ?? new Uint8Array(0)
  const alphas = parts.transparency ?? new Uint8Array(0)
  assert(palette.byteLength % 3 === 0, 'a palette holds whole colours')
  assert(parts.header.colour === 3, 'only a paletted picture is read by its palette')

  for (let x = 0, to = 0; x < width; x++, to += 4) {
    const index = sample(row, x)

    if (index * 3 + 3 > palette.byteLength) return false

    line[to] = palette[index * 3]!
    line[to + 1] = palette[index * 3 + 1]!
    line[to + 2] = palette[index * 3 + 2]!
    line[to + 3] = index < alphas.byteLength ? alphas[index]! : 255
  }

  return true
}

// The one grey or colour a picture without alpha may name as clear, as samples at its depth.
// A tRNS chunk of the wrong length is passed over, as libpng passes over it.
function clear_of(parts: Parts): readonly [number, number, number] | null {
  const { colour } = parts.header
  const data = parts.transparency
  const at = (i: number) => (data![2 * i]! << 8) | data![2 * i + 1]!
  assert(colour !== 3, 'a palette names its clear colours one by one')

  if (data === null) return null

  if (colour === 0 && data.byteLength === 2) return [at(0), at(0), at(0)]

  return colour === 2 && data.byteLength === 6 ? [at(0), at(1), at(2)] : null
}

// Reads the `i`th sample of a row at a bit depth, as the number it is at that depth.
function sample_reader(depth: number): Sample {
  assert([1, 2, 4, 8, 16].includes(depth), 'a depth is one PNG allows')

  if (depth === 8) return (row, i) => row[i]!

  if (depth === 16) return (row, i) => (row[2 * i]! << 8) | row[2 * i + 1]!

  const mask = (1 << depth) - 1
  return (row, i) => {
    const bit = i * depth
    return (row[bit >> 3]! >> (8 - depth - (bit & 7))) & mask
  }
}

// Each new pixel is the average of the old ones under it, weighed by how much of each it
// covers, with colour weighed by alpha so a clear pixel lends none of its colour. Rows are
// taken one at a time: only two rows of sums are held, and the copy itself.
export function pixels_average(pixels: Pixels, width: number, height: number): Pixels {
  assert(width >= 1 && width <= pixels.width, 'a copy is no wider than the picture')
  assert(height >= 1 && height <= pixels.height, 'a copy is no taller than the picture')
  const across = spans(pixels.width, width)
  const down = spans(pixels.height, height)
  const rgba = new Uint8Array(width * height * 4)
  const area = pixels.width * pixels.height
  let sums = [new Float64Array(width * 4), new Float64Array(width * 4)] as const
  let row_at = 0

  for (let y = 0; y < pixels.height; y++) {
    const first = down.first[y]!

    // Every old row under the new row `row_at` is in its sums: write it out.
    while (row_at < first) {
      sums_write(sums[0], rgba, row_at * width * 4, area)
      sums = [sums[1], sums[0].fill(0)]
      row_at += 1
    }

    row_add(pixels, y, across, down.weight_first[y]!, sums[0])
    row_add(pixels, y, across, down.weight_second[y]!, sums[1])
  }

  while (row_at < height) {
    sums_write(sums[0], rgba, row_at * width * 4, area)
    sums = [sums[1], sums[0].fill(0)]
    row_at += 1
  }

  return { width, height, rgba }
}

type Spans = { first: Uint32Array; weight_first: Float64Array; weight_second: Float64Array }

// Which new pixels each old one lies under, as the first and how much of it lies under that
// one and the next. Lengths are counted in parts of 1/(old × new), so every weight is whole
// and each new pixel's weights add up to the old length.
function spans(from: number, to: number): Spans {
  assert(to >= 1 && to <= from, 'a copy is no longer than the picture')
  const first = new Uint32Array(from)
  const weight_first = new Float64Array(from)
  const weight_second = new Float64Array(from)

  for (let i = 0; i < from; i++) {
    const start = i * to
    const end = start + to
    const n = Math.floor(start / from)
    const n_end = (n + 1) * from
    first[i] = n
    weight_first[i] = Math.min(end, n_end) - start
    weight_second[i] = Math.max(0, end - n_end)
  }

  assert(first[from - 1]! < to, 'the last old pixel lies under the last new one')
  return { first, weight_first, weight_second }
}

function row_add(pixels: Pixels, y: number, across: Spans, weight_y: number, sums: Float64Array) {
  assert(sums.length === across.first[pixels.width - 1]! * 4 + 4, 'the sums are of one new row')

  assert(y < pixels.height, 'a row of the picture is added')

  if (weight_y === 0) return

  const from = y * pixels.width * 4
  const { rgba } = pixels

  for (let x = 0; x < pixels.width; x++) {
    const at = from + x * 4
    const alpha = rgba[at + 3]!
    const r = rgba[at]! * alpha
    const g = rgba[at + 1]! * alpha
    const b = rgba[at + 2]! * alpha
    const to = across.first[x]! * 4
    const first = across.weight_first[x]! * weight_y
    const second = across.weight_second[x]! * weight_y
    sums[to] = sums[to]! + r * first
    sums[to + 1] = sums[to + 1]! + g * first
    sums[to + 2] = sums[to + 2]! + b * first
    sums[to + 3] = sums[to + 3]! + alpha * first

    if (second === 0) continue

    sums[to + 4] = sums[to + 4]! + r * second
    sums[to + 5] = sums[to + 5]! + g * second
    sums[to + 6] = sums[to + 6]! + b * second
    sums[to + 7] = sums[to + 7]! + alpha * second
  }
}

// One new row from its sums: alpha is the covered average, colour the alpha-weighed one.
function sums_write(sums: Float64Array, rgba: Uint8Array, to: number, area: number): void {
  assert(to + sums.length <= rgba.length, 'a row is written within the copy')
  assert(area >= 1, 'each new pixel covers some of the picture')

  for (let i = 0; i < sums.length; i += 4) {
    const alpha = sums[i + 3]!

    for (let c = 0; c < 3; c++) {
      rgba[to + i + c] = alpha === 0 ? 0 : Math.round(sums[i + c]! / alpha)
    }

    rgba[to + i + 3] = Math.round(alpha / area)
  }
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  assert(type.length === 4, 'a chunk type is four letters')
  assert(data.byteLength < 2 ** 31, 'a chunk is no longer than PNG allows')
  const out = new Uint8Array(12 + data.byteLength)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.byteLength)
  out.set(Array.from(type, (letter) => letter.charCodeAt(0)), 4)
  out.set(data, 8)
  view.setUint32(8 + data.byteLength, crc32(out.subarray(4, 8 + data.byteLength)))
  return out
}

// An 8-bit PNG of the pixels: RGB where every pixel is opaque, RGBA otherwise. Each row takes
// the filter that leaves it smallest, by the usual measure, so a screenshot stays small.
export function png_encode(pixels: Pixels, colour_chunks: readonly Uint8Array[] = []): Uint8Array {
  const { width, height, rgba } = pixels
  assert(rgba.byteLength === width * height * 4, 'the pixels fill the picture')
  let opaque = true

  for (let i = 3; i < rgba.byteLength && opaque; i += 4) opaque = rgba[i] === 255

  const channels = opaque ? 3 : 4
  const stride = width * channels
  const raw = new Uint8Array((stride + 1) * height)
  let above: Uint8Array = new Uint8Array(stride)

  for (let y = 0; y < height; y++) {
    const row = opaque ? new Uint8Array(stride) : rgba.subarray(y * stride, (y + 1) * stride)

    for (let x = 0; opaque && x < width; x++) {
      for (let c = 0; c < 3; c++) row[x * 3 + c] = rgba[(y * width + x) * 4 + c]!
    }

    row_filtered(row, above, channels, raw.subarray(y * (stride + 1), (y + 1) * (stride + 1)))
    above = row
  }

  const header = new Uint8Array(13)
  new DataView(header.buffer).setUint32(0, width)
  new DataView(header.buffer).setUint32(4, height)
  header.set([8, opaque ? 2 : 6, 0, 0, 0], 8)
  const parts = [
    png_signature,
    chunk('IHDR', header),
    ...colour_chunks,
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', new Uint8Array(0)),
  ]
  assert(parts.every((part) => part.byteLength > 0), 'every part of a PNG has bytes')
  return Buffer.concat(parts)
}

// Writes the row into `out` after its filter byte, by whichever filter leaves the smallest
// sum of bytes read as signed: the measure libpng uses to choose.
function row_filtered(row: Uint8Array, above: Uint8Array, step: number, out: Uint8Array) {
  assert(row.byteLength === above.byteLength, 'rows of a picture are the same length')
  assert(out.byteLength === row.byteLength + 1, 'a filtered row has room for its filter byte')
  const costs = new Float64Array(5)
  const signed = (value: number) => (value < 128 ? value : 256 - value)

  for (let i = 0; i < row.byteLength; i++) {
    const value = row[i]!
    const left = i >= step ? row[i - step]! : 0
    const up = above[i]!
    const corner = i >= step ? above[i - step]! : 0
    costs[0]! += signed(value)
    costs[1]! += signed((value - left) & 0xff)
    costs[2]! += signed((value - up) & 0xff)
    costs[3]! += signed((value - ((left + up) >> 1)) & 0xff)
    costs[4]! += signed((value - paeth(left, up, corner)) & 0xff)
  }

  const filter = costs.indexOf(Math.min(...costs))
  assert(filter >= 0, 'one filter costs least')
  out[0] = filter
  out.set(row, 1)
  row_filter_apply(filter, out.subarray(1), above, step)
}

// Applies a filter in place: from the last byte back, so each byte is told from the row as
// it was before filtering.
function row_filter_apply(filter: number, row: Uint8Array, above: Uint8Array, step: number) {
  assert(filter >= 0 && filter <= 4, 'a filter is one PNG has')
  assert(row.byteLength === above.byteLength, 'rows of a picture are the same length')

  for (let i = row.byteLength - 1; i >= 0 && filter !== 0; i--) {
    const left = i >= step ? row[i - step]! : 0
    const up = above[i]!
    const guess =
      filter === 1
        ? left
        : filter === 2
          ? up
          : filter === 3
            ? (left + up) >> 1
            : paeth(left, up, i >= step ? above[i - step]! : 0)
    row[i] = row[i]! - guess
  }
}
