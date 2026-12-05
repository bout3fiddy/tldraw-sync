// Narrower copies of a board's pictures: every PNG a board keeps is read as a browser reads
// it, a copy is the area average of what it covers, and it keeps the original's colours.

import { expect, test } from 'bun:test'
import { crc32, deflateSync } from 'node:zlib'
import { png_write, type PngSpec } from '../../tests/picture_file'
import { png_decode, png_encode, png_scale, pixels_average, type Pixels } from './png_scale'

// Odd sides, so that every Adam7 pass is cut short and rows end inside a byte.
const width = 9
const height = 7
const value = (x: number, y: number, i: number, depth: number) =>
  (x * 37 + y * 101 + i * 59) % 2 ** depth

type Case = Pick<PngSpec, 'colour' | 'depth'> & { readonly clear?: boolean }

const cases: Case[] = [
  ...[1, 2, 4, 8, 16].map((depth) => ({ colour: 0 as const, depth })),
  { colour: 0, depth: 8, clear: true },
  { colour: 0, depth: 16, clear: true },
  ...[8, 16].map((depth) => ({ colour: 2 as const, depth })),
  { colour: 2, depth: 8, clear: true },
  ...[1, 2, 4, 8].map((depth) => ({ colour: 3 as const, depth })),
  ...[8, 16].flatMap((depth) => [4, 6].map((colour) => ({ colour: colour as 4 | 6, depth }))),
]

// A picture of the case, and the RGBA a browser shows for each of its pixels.
function picture(item: Case, interlaced: boolean): { png: Buffer; shown: number[] } {
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[item.colour]
  const samples = (x: number, y: number) =>
    Array.from({ length: channels }, (_, i) => value(x, y, i, item.depth))
  const entries = 2 ** Math.min(item.depth, 8)
  const palette = Array.from({ length: entries }, (_, n) => [(n * 3) % 256, 255 - n, n % 7])
  const alphas = Array.from({ length: Math.min(entries, 5) }, (_, n) => n * 60)
  const clear = samples(0, 0)
  const level = (v: number) => Math.round((v * 255) / (2 ** item.depth - 1))
  const chunks: [string, Buffer][] = []

  if (item.colour === 3) {
    chunks.push(['PLTE', Buffer.from(palette.flat())], ['tRNS', Buffer.from(alphas)])
  }

  if (item.clear) {
    chunks.push(['tRNS', Buffer.concat(clear.map((v) => Buffer.from([v >> 8, v & 0xff])))])
  }

  const shown: number[] = []

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const s = samples(x, y)
      const cleared = item.clear && s.every((v, i) => v === clear[i])

      const grey = item.colour === 0 || item.colour === 4
      const [r, g, b] = grey ? [s[0]!, s[0]!, s[0]!] : [s[0]!, s[1]!, s[2]!]
      const alpha = item.colour === 4 ? level(s[1]!) : item.colour === 6 ? level(s[3]!) : null

      if (item.colour === 3) shown.push(...palette[s[0]!]!, alphas[s[0]!] ?? 255)
      else shown.push(level(r), level(g), level(b), alpha ?? (cleared ? 0 : 255))
    }
  }

  const png = png_write({ width, height, ...item, interlaced, samples, chunks })
  return { png, shown: shown.map(Math.floor) }
}

test('every colour type and depth, plain and interlaced, reads as a browser shows it', () => {
  for (const item of cases) {
    for (const interlaced of [false, true]) {
      const { png, shown } = picture(item, interlaced)
      const pixels = png_decode(png)
      const name = `colour ${item.colour} depth ${item.depth} interlaced ${interlaced}`
      const read = { name, width: pixels?.width, height: pixels?.height }
      expect(read).toEqual({ name, width, height })
      expect({ name, rgba: [...pixels!.rgba] }).toEqual({ name, rgba: shown })
    }
  }
})

const pixels_of = (width: number, height: number, rgba: number[]): Pixels => ({
  width,
  height,
  rgba: Uint8Array.from(rgba),
})

test('a copy is the average of what each pixel covers, a clear one lending no colour', () => {
  // Halves: two pixels to one, and rows two to one.
  const quarters = pixels_of(2, 2, [
    ...[255, 0, 0, 255],
    ...[0, 0, 255, 255],
    ...[0, 255, 0, 255],
    ...[255, 255, 255, 255],
  ])
  expect([...pixels_average(quarters, 1, 1).rgba]).toEqual([128, 128, 128, 255])

  // Three greys to two: each new pixel covers one old one whole and half of the middle one.
  const greys = pixels_of(3, 1, [0, 0, 0, 255, 90, 90, 90, 255, 180, 180, 180, 255])
  expect([...pixels_average(greys, 2, 1).rgba]).toEqual([30, 30, 30, 255, 150, 150, 150, 255])

  // Red beside clear blue is half-covered red, never purple.
  const half = pixels_of(2, 1, [255, 0, 0, 255, 0, 0, 255, 0])
  expect([...pixels_average(half, 1, 1).rgba]).toEqual([255, 0, 0, 128])
  expect([...pixels_average(pixels_of(1, 1, [9, 9, 9, 0]), 1, 1).rgba]).toEqual([0, 0, 0, 0])
})

test('a copy has the width asked for, the picture’s shape, and its colour chunks', () => {
  const icc = Buffer.concat([Buffer.from('P3\0\0'), deflateSync('icc')])
  const profile: [string, Buffer] = ['iCCP', icc]
  const samples = (x: number, y: number) => [x % 256, y % 256, (x + y) % 256]
  const size = { width: 300, height: 200, depth: 8 }
  const opaque = png_write({ ...size, colour: 2, samples, chunks: [profile] })
  const copy = png_scale(opaque, 64)!
  expect(png_decode(copy)).toMatchObject({ width: 64, height: 43 })
  expect(copy[25]).toBe(2)
  expect(Buffer.from(copy).includes(Buffer.from('iCCPP3'))).toBe(true)
  expect(Buffer.from(copy).includes(Buffer.from('tEXt'))).toBe(false)

  const clear = (x: number, y: number) => [x % 256, y % 256, 0, x < 150 ? 255 : 0]
  const see_through = png_write({ width: 300, height: 200, depth: 8, colour: 6, samples: clear })
  expect(png_scale(see_through, 128)![25]).toBe(6)

  // A picture no wider than the copy is never copied.
  expect(png_scale(opaque, 300)).toBeNull()
  expect(png_scale(opaque, 512)).toBeNull()
})

test('a picture whose pixels cannot be read gives no copy', () => {
  const samples = (x: number) => [x % 256, 0, 0]
  const good = png_write({ width: 100, height: 100, depth: 8, colour: 2, samples })
  expect(png_scale(good, 64)).not.toBeNull()

  // Pixel data that is not a zlib stream, with a checksum that is right for it.
  const at = good.indexOf('IDAT') - 4
  const length = good.readUInt32BE(at)
  const garbage = Buffer.from(good)
  garbage.fill(0x5a, at + 8, at + 8 + length)
  garbage.writeUInt32BE(crc32(garbage.subarray(at + 4, at + 8 + length)), at + 8 + length)
  expect(png_scale(garbage, 64)).toBeNull()

  // Too few rows for the header, and a palette index past the palette's end.
  const short = png_write({ width: 100, height: 99, depth: 8, colour: 2, samples })
  const tall = Buffer.from(short)
  tall.writeUInt32BE(100, 20)
  tall.writeUInt32BE(crc32(tall.subarray(12, 29)), 29)
  expect(png_decode(tall)).toBeNull()
  const plte: [string, Buffer] = ['PLTE', Buffer.from([1, 2, 3])]
  const indexed = { width: 100, height: 100, depth: 8, colour: 3 as const, chunks: [plte] }
  expect(png_decode(png_write({ ...indexed, samples: () => [0] }))).not.toBeNull()
  expect(png_decode(png_write({ ...indexed, samples: () => [1] }))).toBeNull()
  expect(png_decode(Buffer.from('not a picture'.padEnd(80)))).toBeNull()
})

test('what is written is read back exactly, through every filter a row may take', () => {
  let state = 7
  const next = () => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) >>> 24

  for (const clear of [false, true]) {
    const rgba = Array.from({ length: 33 * 17 * 4 }, (_, i) =>
      i % 4 === 3 ? (clear ? next() : 255) : i % 7 === 0 ? next() : (i >> 4) % 256,
    )
    const pixels = pixels_of(33, 17, rgba)
    expect([...png_decode(png_encode(pixels))!.rgba]).toEqual(rgba)
  }
})
