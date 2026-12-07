// The person's own devices: the ones that may start, end and allow agents on this Mac. Anyone
// who can open a board's link may read it, draw and talk to its agents; starting an agent, ending
// one or answering what one asks before it acts is more, so a device is paired for it once. The
// Mac mints a code (`tldraw-sync pair`), good for one device for a few minutes; the device trades
// it for a token it keeps. Only a digest of each token is kept here. An icon saved to the home
// screen keeps its own storage, apart from the browser it was saved from, so a code pairs a few
// times: the browser that opens it, and the icon that opens it again.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { assert } from '../shared/assert'
import { envelope_decode, envelope_encode, StorageError, type Disk } from './storage'

export const device_code_ms = 10 * 60_000
export const devices_max = 32
const codes_max = 4
export const code_pairs_max = 3
const token_pattern = /^[0-9a-f]{64}$/
const code_pattern = /^[0-9a-f]{32}$/

const digest = (token: string) => createHash('sha256').update(token).digest('hex')

export class Devices {
  private readonly codes = new Map<string, { until: number; pairs: number }>()

  private constructor(
    private readonly disk: Disk,
    private digests: readonly string[],
  ) {}

  static open(disk: Disk): Devices {
    const bytes = disk.read('devices.registry')

    if (bytes === null) return new Devices(disk, [])

    const decoded = envelope_decode(bytes, 'devices')

    if (!decoded.ok) throw new StorageError('Invalid device registry. Restore it before serving.')

    const digests = JSON.parse(new TextDecoder().decode(decoded.envelope.payload)) as unknown

    if (
      !Array.isArray(digests) ||
      digests.length > devices_max ||
      !digests.every((item) => typeof item === 'string' && token_pattern.test(item))
    ) {
      throw new StorageError('Invalid device registry. Restore it before serving.')
    }

    assert(new Set(digests).size === digests.length, 'each device is kept once')
    assert(digests.length <= devices_max, 'the devices kept are few')
    return new Devices(disk, digests)
  }

  // A code for one device to pair with, until it is used or its minutes run out.
  code(now_ms: number): string {
    assert(Number.isFinite(now_ms) && now_ms >= 0, 'a code is minted at a time')

    for (const [code, { until }] of this.codes) if (until <= now_ms) this.codes.delete(code)

    if (this.codes.size >= codes_max) this.codes.delete(this.codes.keys().next().value!)

    const code = randomBytes(16).toString('hex')
    this.codes.set(code, { until: now_ms + device_code_ms, pairs: 0 })
    assert(this.codes.size <= codes_max, 'few codes wait at a time')
    return code
  }

  // The token a device keeps, for a code still good; after its last pairing the code is spent.
  pair(code: unknown, now_ms: number): string | null {
    assert(Number.isFinite(now_ms) && now_ms >= 0, 'a pairing happens at a time')

    if (typeof code !== 'string' || !code_pattern.test(code)) return null

    const minted = this.codes.get(code)

    if (minted === undefined || minted.until <= now_ms) {
      this.codes.delete(code)
      return null
    }

    const pairs = minted.pairs + 1
    assert(pairs <= code_pairs_max, 'a code pairs only a few times')

    if (pairs === code_pairs_max) this.codes.delete(code)
    else this.codes.set(code, { until: minted.until, pairs })

    const token = randomBytes(32).toString('hex')
    const digests = [...this.digests, digest(token)].slice(-devices_max)
    const payload = new TextEncoder().encode(JSON.stringify(digests))
    this.disk.write_atomic(
      'devices.registry',
      envelope_encode({ kind: 'devices', label: '-', payload }),
    )
    this.digests = digests
    assert(this.paired(token), 'a paired device is known at once')
    return token
  }

  paired(token: string | null): boolean {
    assert(this.digests.length <= devices_max, 'the devices kept are few')

    if (token === null || !token_pattern.test(token)) return false

    const wanted = Buffer.from(digest(token), 'hex')
    return this.digests.some((known) => timingSafeEqual(Buffer.from(known, 'hex'), wanted))
  }
}
