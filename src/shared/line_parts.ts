// A frame (relay_frames.ts) cut to cross a channel that takes only small messages, and put
// together again on the far side. A channel between a page and a computer keeps its messages
// whole and in order, but a message much over 16 KiB is not sure to cross between every pair of
// browsers and libraries: so each frame goes as parts of at most that, each led by one byte
// saying whether more of the frame follows. A part that breaks this is refused, and the line
// that sent it is dropped.

import { assert } from './assert'
import { head_bytes_max, piece_bytes_max } from './relay_frames'

export const part_bytes_max = 16 * 1024
// The largest frame there is: five bytes of head, then a piece or a head.
export const whole_bytes_max = 5 + Math.max(piece_bytes_max, head_bytes_max)

const last = 0
const more = 1

// A line says it is alive without a frame: one byte, asked by the page and answered by the
// computer. A side that hears nothing for long takes the line as lost.
export const line_ping = new Uint8Array([2])
export const line_pong = new Uint8Array([3])
export const line_ping_ms = 10_000
export const line_silent_ms_max = 35_000

export function line_word(part: Uint8Array): 'ping' | 'pong' | null {
  assert(part instanceof Uint8Array, 'a message is bytes')
  if (part.length !== 1) return null
  assert(line_ping.length === 1 && line_pong.length === 1, 'a word is one byte')
  return part[0] === line_ping[0] ? 'ping' : part[0] === line_pong[0] ? 'pong' : null
}

export function parts_cut(whole: Uint8Array): Uint8Array[] {
  assert(whole.length > 0 && whole.length <= whole_bytes_max, 'a frame is within its bound')
  const step = part_bytes_max - 1
  const parts: Uint8Array[] = []

  for (let at = 0; at < whole.length; at += step) {
    const body = whole.subarray(at, at + step)
    const part = new Uint8Array(1 + body.length)
    part[0] = at + step < whole.length ? more : last
    part.set(body, 1)
    parts.push(part)
  }

  assert(parts.length >= 1 && parts.every((p) => p.length <= part_bytes_max), 'parts are small')
  return parts
}

export class PartsJoiner {
  private held: Uint8Array[] = []
  private held_bytes = 0

  // The frame a part completes, null while more of it is to come, or why the part is refused.
  take(part: Uint8Array): Uint8Array | null | { refused: string } {
    assert(part instanceof Uint8Array, 'a part is bytes')
    assert(this.held_bytes <= whole_bytes_max, 'what is held is within a frame')

    if (part.length < 2 || part.length > part_bytes_max) return { refused: 'a part size' }
    if (part[0] !== last && part[0] !== more) return { refused: 'a part head' }
    if (this.held_bytes + part.length - 1 > whole_bytes_max) return { refused: 'a frame too long' }

    this.held.push(part.subarray(1))
    this.held_bytes += part.length - 1

    if (part[0] === more) return null

    const whole = new Uint8Array(this.held_bytes)
    let at = 0
    for (const one of this.held) {
      whole.set(one, at)
      at += one.length
    }
    assert(at === this.held_bytes, 'the parts make the frame')
    this.held = []
    this.held_bytes = 0
    assert(whole.length >= 1 && whole.length <= whole_bytes_max, 'a frame joined is bounded')
    return whole
  }
}
