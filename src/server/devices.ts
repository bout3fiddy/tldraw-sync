// The person's own devices: the only ones that may open a board from anywhere but this Mac
// itself (http_gate.ts), and so read it, draw, talk to its agents, and start, end and allow
// them. A device is paired once. The Mac mints a code (its stage's QR, or `tldraw-sync pair`),
// good for a few minutes; the device trades it for a token it keeps, in a cookie and in its own
// storage. Only a digest of each token is kept here. An icon saved to the home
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
  private listener: (() => void) | null = null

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
    this.listener?.()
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
    this.listener?.()
    return token
  }

  // Every device is forgotten: each must pair again. For a device lost, or one no longer trusted.
  forget_all(): void {
    assert(this.digests.length <= devices_max, 'the devices kept are few')
    assert(this.codes.size <= codes_max, 'the codes waiting are few')
    const payload = new TextEncoder().encode(JSON.stringify([]))
    this.disk.write_atomic(
      'devices.registry',
      envelope_encode({ kind: 'devices', label: '-', payload }),
    )
    this.digests = []
    this.codes.clear()
    assert(this.digests.length === 0 && this.codes.size === 0, 'nothing is left to come in with')
    this.listener?.()
  }

  // Told whenever the devices or the codes change: the door keeps the same list (relay_client).
  on_change(listener: () => void): void {
    assert(this.listener === null, 'one listener hears the devices')
    this.listener = listener
    assert(this.listener === listener, 'the listener is kept')
  }

  // The digests of the devices' tokens, and of the codes still good: whom the door may let in.
  // Neither a token nor a code leaves this Mac; only their digests do.
  admitted(now_ms: number): { devices: string[]; codes: [string, number][] } {
    assert(Number.isFinite(now_ms) && now_ms >= 0, 'admission is judged at a time')
    const codes: [string, number][] = []
    for (const [code, { until }] of this.codes) {
      if (until > now_ms) codes.push([digest(code), until])
    }
    assert(codes.length <= codes_max, 'few codes wait at a time')
    return { devices: [...this.digests], codes }
  }

  paired(token: string | null): boolean {
    assert(this.digests.length <= devices_max, 'the devices kept are few')

    if (token === null || !token_pattern.test(token)) return false

    const wanted = Buffer.from(digest(token), 'hex')
    assert(wanted.length === 32, 'a digest is 32 bytes')
    return this.digests.some((known) => timingSafeEqual(Buffer.from(known, 'hex'), wanted))
  }
}
