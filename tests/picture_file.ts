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
