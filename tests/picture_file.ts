// Pictures made for the journeys: a PNG of the size an iPad screenshot is, written by hand so a
// test knows every pixel, and can ask afterwards whether what the agent received shows it.

import { crc32, deflateSync } from 'node:zlib'

export type Rgb = readonly [number, number, number]

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'latin1')
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, tail])
}

// An 8-bit RGB PNG. `pixel` is asked for every pixel, row by row.
export function png_make(width: number, height: number, pixel: (x: number, y: number) => Rgb) {
  const stride = width * 3 + 1
  const raw = Buffer.alloc(stride * height)

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixel(x, y)
      const at = y * stride + 1 + x * 3
      raw[at] = r
      raw[at + 1] = g
      raw[at + 2] = b
    }
  }

  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

export const red: Rgb = [214, 40, 40]
export const blue: Rgb = [38, 70, 200]
export const paper: Rgb = [250, 250, 248]

// A screen in quarters: red top left, blue bottom right, paper elsewhere. Flat colour, as an
// interface mostly is, so it compresses as a screenshot does.
export function screen_quarters(width: number, height: number) {
  return png_make(width, height, (x, y) => {
    const left = x < width / 2
    const top = y < height / 2
    return left && top ? red : !left && !top ? blue : paper
  })
}

// Every pixel unlike its neighbours: a picture no encoder can make small.
export function screen_noise(width: number, height: number) {
  let state = 12345
  const next = () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0
    return state >>> 24
  }
  return png_make(width, height, () => [next(), next(), next()])
}

// Any PNG a board may keep: every colour type and bit depth, interlaced or not, its rows
// filtered in turn by each of the five filters. `samples` gives a pixel's samples as numbers
// at the picture's depth; `chunks` go between the header and the pixels.
export type PngSpec = {
  readonly width: number
  readonly height: number
  readonly depth: number
  readonly colour: 0 | 2 | 3 | 4 | 6
  readonly interlaced?: boolean
  readonly samples: (x: number, y: number) => readonly number[]
  readonly chunks?: readonly (readonly [string, Buffer])[]
}

const channels_of = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as const
const adam7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const

function paeth(left: number, up: number, corner: number) {
  const p = left + up - corner
  const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)]
  return a <= b && a <= c ? left : b <= c ? up : corner
}

function row_packed(spec: PngSpec, y: number, x0: number, dx: number, width: number): Buffer {
  const channels = channels_of[spec.colour]
  const row = Buffer.alloc(Math.ceil((width * channels * spec.depth) / 8))

  for (let x = 0; x < width; x++) {
    spec.samples(x0 + x * dx, y).forEach((sample, i) => {
      const bit = (x * channels + i) * spec.depth

      if (spec.depth === 16) row.writeUInt16BE(sample, bit / 8)
      else if (spec.depth === 8) row[bit / 8] = sample
      else row[bit >> 3]! |= sample << (8 - spec.depth - (bit & 7))
    })
  }

  return row
}

function row_filter(row: Buffer, above: Buffer, step: number, filter: number): Buffer {
  const out = Buffer.alloc(row.length + 1)
  out[0] = filter

  for (let i = 0; i < row.length; i++) {
    const left = i >= step ? row[i - step]! : 0
    const up = above[i] ?? 0
    const corner = i >= step ? (above[i - step] ?? 0) : 0
    const guess = [0, left, up, (left + up) >> 1, paeth(left, up, corner)][filter]!
    out[i + 1] = (row[i]! - guess) & 0xff
  }

  return out
}

export function png_write(spec: PngSpec): Buffer {
  const step = Math.max(1, (channels_of[spec.colour] * spec.depth) / 8)
  const rows: Buffer[] = []

  for (const [x0, y0, dx, dy] of spec.interlaced ? adam7 : ([[0, 0, 1, 1]] as const)) {
    const width = Math.ceil((spec.width - x0) / dx)
    let above: Buffer = Buffer.alloc(0)

    for (let y = y0; width > 0 && y < spec.height; y += dy) {
      const row = row_packed(spec, y, x0, dx, width)
      rows.push(row_filter(row, above, step, rows.length % 5))
      above = row
    }
  }

  const header = Buffer.alloc(13)
  header.writeUInt32BE(spec.width, 0)
  header.writeUInt32BE(spec.height, 4)
  header.set([spec.depth, spec.colour, 0, 0, spec.interlaced ? 1 : 0], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    ...(spec.chunks ?? []).map(([type, data]) => chunk(type, data)),
    chunk('IDAT', deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
