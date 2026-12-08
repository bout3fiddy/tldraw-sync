// Wyhash as Zig's standard library has it (final version 4), which is what Bun.hash.wyhash runs:
// every saved board carries this checksum, so Node must reach the same sixty-four bits as Bun
// for the same bytes. Bun computes it natively; this is Node's, in BigInt arithmetic.

import { assert } from '../shared/assert'

const mask = (1n << 64n) - 1n
const secret = [
  0xa0761d6478bd642fn,
  0xe7037ed1a0b428dbn,
  0x8ebc6af09c88c6e3n,
  0x589965cc75374cc3n,
] as const

// The 128-bit product of two 64-bit words, folded: its low half xor its high half.
function mix(a: bigint, b: bigint): bigint {
  const product = a * b
  return (product & mask) ^ (product >> 64n)
}

function mum(a: bigint, b: bigint): [bigint, bigint] {
  const product = a * b
  return [product & mask, product >> 64n]
}

export function wyhash(bytes: Uint8Array, seed = 0n): bigint {
  assert(seed >= 0n && seed <= mask, 'the seed is sixty-four bits')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const read8 = (at: number) => view.getBigUint64(at, true)
  const read4 = (at: number) => BigInt(view.getUint32(at, true))
  const length = bytes.byteLength
  const state0 = seed ^ mix(seed ^ secret[0], secret[1])
  const state = [state0, state0, state0]
  let a: bigint
  let b: bigint

  if (length <= 16) {
    if (length >= 4) {
      const end = length - 4
      const quarter = (length >> 3) << 2
      a = (read4(0) << 32n) | read4(quarter)
      b = (read4(end) << 32n) | read4(end - quarter)
    } else if (length > 0) {
      a = (BigInt(bytes[0]!) << 16n) | (BigInt(bytes[length >> 1]!) << 8n) |
        BigInt(bytes[length - 1]!)
      b = 0n
    } else {
      a = 0n
      b = 0n
    }
  } else {
    let start = 0

    if (length >= 48) {
      while (start + 48 < length) {
        for (let lane = 0; lane < 3; lane++) {
          const x = read8(start + 16 * lane)
          const y = read8(start + 16 * lane + 8)
          state[lane] = mix(x ^ secret[lane + 1]!, y ^ state[lane]!)
        }
        start += 48
      }
      state[0] = state[0]! ^ state[1]! ^ state[2]!
    }

    assert(length - start <= 48 && length - start > 0, 'at most one block remains')
    for (let at = start; at + 16 < length; at += 16) {
      state[0] = mix(read8(at) ^ secret[1], read8(at + 8) ^ state[0]!)
    }
    a = read8(length - 16)
    b = read8(length - 8)
  }

  ;[a, b] = mum(a ^ secret[1], b ^ state[0]!)
  const hash = mix(a ^ secret[0] ^ BigInt(length), b ^ secret[1])
  assert(hash >= 0n && hash <= mask, 'the hash is sixty-four bits')
  return hash
}
