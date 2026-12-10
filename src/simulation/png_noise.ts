// For tests: a PNG of noise, which does not compress, so it crosses whatever carries it in
// many pieces each way.

import { deflateSync } from 'node:zlib'

export function png_noise(width: number, height: number): Uint8Array {
  const chunk = (type: string, data: Uint8Array) => {
    const body = new Uint8Array([...new TextEncoder().encode(type), ...data])
    const out = new Uint8Array(12 + data.length)
    const view = new DataView(out.buffer)
    view.setUint32(0, data.length)
    out.set(body, 4)
    view.setUint32(8 + data.length, Bun.hash.crc32(body))
    return out
  }
  const head = new Uint8Array(13)
  new DataView(head.buffer).setUint32(0, width)
  new DataView(head.buffer).setUint32(4, height)
  head.set([8, 2, 0, 0, 0], 8)
  const rows = new Uint8Array((width * 3 + 1) * height)
  for (let at = 0; at < rows.length; at += 65_536) {
    crypto.getRandomValues(rows.subarray(at, Math.min(at + 65_536, rows.length)))
  }
  for (let row = 0; row < height; row++) rows[row * (width * 3 + 1)] = 0
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const ihdr = chunk('IHDR', head)
  const parts = [signature, ihdr, chunk('IDAT', deflateSync(rows)), chunk('IEND', new Uint8Array())]
  return new Uint8Array(parts.flatMap((part) => [...part]))
}
