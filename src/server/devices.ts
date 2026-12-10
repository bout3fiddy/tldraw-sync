// The person's own devices: the only ones that may open a board from anywhere but this Mac
// itself (http_gate.ts), and so read it, draw, talk to its agents, and start, end and allow
// them. A device is paired once. The Mac mints a code (its stage's QR, or `tldraw-sync pair`),
// good for a few minutes; the device trades it for a token it keeps, in a cookie and in its own
// storage. Only a digest of each token is kept here. An icon saved to the home
// screen keeps its own storage, apart from the browser it was saved from, so a code pairs a few
// times: the browser that opens it, and the icon that opens it again.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { assert, AssertionError } from '../shared/assert'
import { board_name_clean } from '../shared/board_session'
import { envelope_decode, envelope_encode, StorageError, type Disk } from './storage'

export const device_code_ms = 10 * 60_000
export const devices_max = 32
export const device_name_length_max = 24
// How often, at most, the time a device was last seen is written to the disk.
export const seen_keep_ms = 60 * 60_000
const codes_max = 4
export const code_pairs_max = 3
const token_pattern = /^[0-9a-f]{64}$/
const code_pattern = /^[0-9a-f]{32}$/
const id_pattern = /^[0-9a-f]{16}$/
const name_unknown = 'Device'

const digest = (token: string) => createHash('sha256').update(token).digest('hex')

// A device as it is kept: the digest of its token, a name for the person to tell it by, when it
// paired and when it last came in. `kept_ms` is the last seen time the disk holds, never written.
type Device = { digest: string; name: string; paired_ms: number; seen_ms: number; kept_ms: number }

// A device as the person is shown it. `id` is a digest of the token's digest, cut short: it
// names an entry, and is no part of any token nor of what the handshake server admits by.
export type DeviceListed = {
  id: string
  name: string
  paired_ms: number
  seen_ms: number
  this: boolean
}

export function device_id(token_digest: string): string {
  assert(token_pattern.test(token_digest), 'an id is made from a digest')
  const id = digest(`device:${token_digest}`).slice(0, 16)
  assert(id_pattern.test(id), 'an id is 64 bits of hex')
  return id
}

const time_valid = (ms: unknown): ms is number => Number.isSafeInteger(ms) && (ms as number) >= 0

// One device read from the disk. A registry written before devices had names is a list of
// digests alone: each opens as a device with no name of its own and no times.
function device_read(item: unknown): Device | null {
  if (typeof item === 'string') {
    if (!token_pattern.test(item)) return null
    return { digest: item, name: name_unknown, paired_ms: 0, seen_ms: 0, kept_ms: 0 }
  }

  if (typeof item !== 'object' || item === null) return null

  const { digest: kept, name, paired_ms, seen_ms } = item as Record<string, unknown>

  if (typeof kept !== 'string' || !token_pattern.test(kept)) return null
  if (board_name_clean(name, device_name_length_max) !== name) return null
  if (!time_valid(paired_ms) || !time_valid(seen_ms)) return null

  assert(typeof name === 'string' && name.length <= device_name_length_max, 'a name is short')
  return { digest: kept, name, paired_ms, seen_ms, kept_ms: seen_ms }
}

export class Devices {
  private readonly codes = new Map<string, { until: number; pairs: number }>()
  private listener: (() => void) | null = null

  private constructor(
    private readonly disk: Disk,
    private devices: readonly Device[],
  ) {}

  static open(disk: Disk): Devices {
    const bytes = disk.read('devices.registry')

    if (bytes === null) return new Devices(disk, [])

    const decoded = envelope_decode(bytes, 'devices')

    if (!decoded.ok) throw new StorageError('Invalid device registry. Restore it before serving.')

    const items = JSON.parse(new TextDecoder().decode(decoded.envelope.payload)) as unknown

    if (!Array.isArray(items) || items.length > devices_max) {
      throw new StorageError('Invalid device registry. Restore it before serving.')
    }

    const devices = items.map(device_read).filter((device) => device !== null)

    if (devices.length !== items.length) {
      throw new StorageError('Invalid device registry. Restore it before serving.')
    }

    assert(new Set(devices.map((d) => d.digest)).size === devices.length, 'each device once')
    assert(devices.length <= devices_max, 'the devices kept are few')
    return new Devices(disk, devices)
  }

  private write(devices: readonly Device[]): void {
    assert(devices.length <= devices_max, 'the devices kept are few')
    const kept = devices.map(({ digest, name, paired_ms, seen_ms }) => {
      return { digest, name, paired_ms, seen_ms }
    })
    const payload = new TextEncoder().encode(JSON.stringify(kept))
    assert(payload.length > 0, 'a registry with no device is still a list')
    this.disk.write_atomic(
      'devices.registry',
      envelope_encode({ kind: 'devices', label: '-', payload }),
    )
    for (const device of devices) device.kept_ms = device.seen_ms
  }

  // The device a token is kept for, or none. Every digest kept is compared, each in the same
  // time: how long it takes says nothing of which, if any, matched.
  private find(token: string | null): Device | null {
    assert(this.devices.length <= devices_max, 'the devices kept are few')

    if (token === null || !token_pattern.test(token)) return null

    const wanted = Buffer.from(digest(token), 'hex')
    assert(wanted.length === 32, 'a digest is 32 bytes')
    let found: Device | null = null
    for (const device of this.devices) {
      if (timingSafeEqual(Buffer.from(device.digest, 'hex'), wanted)) found = device
    }
    return found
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
  // It is named by a guess of what it is, until it names itself (`name`).
  pair(code: unknown, now_ms: number, guess: string = name_unknown): string | null {
    assert(Number.isFinite(now_ms) && now_ms >= 0, 'a pairing happens at a time')

    if (typeof code !== 'string' || !code_pattern.test(code)) return null

    // A full list takes no one more: a device once put out the oldest to make room, and a
    // device let in could so put out all the others. One is forgotten first, by the person.
    if (this.devices.length >= devices_max) return null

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
    const name = board_name_clean(guess, device_name_length_max) ?? name_unknown
    const at_ms = Math.floor(now_ms)
    const device = { digest: digest(token), name, paired_ms: at_ms, seen_ms: at_ms, kept_ms: 0 }
    const devices = [...this.devices, device]
    assert(devices.length <= devices_max, 'the devices kept are few')
    this.write(devices)
    this.devices = devices
    assert(this.paired(token), 'a paired device is known at once')
    this.listener?.()
    return token
  }

  // Every device is forgotten: each must pair again. For a device lost, or one no longer trusted.
  forget_all(): void {
    assert(this.devices.length <= devices_max, 'the devices kept are few')
    assert(this.codes.size <= codes_max, 'the codes waiting are few')
    this.write([])
    this.devices = []
    this.codes.clear()
    assert(this.devices.length === 0 && this.codes.size === 0, 'nothing is left to come in with')
    this.listener?.()
  }

  // One device is forgotten, named by its id: its token opens nothing from now on, here or at
  // the handshake server. Whether there was such a device.
  forget_one(id: unknown): boolean {
    assert(this.devices.length <= devices_max, 'the devices kept are few')

    if (typeof id !== 'string' || !id_pattern.test(id)) return false

    const devices = this.devices.filter((device) => device_id(device.digest) !== id)

    if (devices.length === this.devices.length) return false

    assert(devices.length === this.devices.length - 1, 'an id names one device')
    this.write(devices)
    this.devices = devices

    // It may have made itself a code while it was let in: no code made before now pairs.
    this.codes.clear()
    this.listener?.()
    return true
  }

  // A device names itself: the token it shows picks the entry, so it can name no other.
  name(token: string | null, name: unknown): boolean {
    const device = this.find(token)
    const cleaned = board_name_clean(name, device_name_length_max)

    if (device === null || cleaned === null) return false

    assert(cleaned.length > 0 && cleaned.length <= device_name_length_max, 'a name is short')
    const was = device.name
    device.name = cleaned

    try {
      this.write(this.devices)
    } catch (error) {
      device.name = was
      throw error
    }

    assert(this.devices.includes(device), 'a device named is one kept')
    return true
  }

  // The devices as the person is shown them, the newest paired first. `this` marks the one the
  // token shown belongs to. No digest and no token is among what is listed.
  list(token: string | null): DeviceListed[] {
    const own = this.find(token)
    const listed = this.devices.map((device, index) => {
      const { name, paired_ms, seen_ms } = device
      const shown = { id: device_id(device.digest), name, paired_ms, seen_ms, this: device === own }
      return { shown, index }
    })
    listed.sort((a, b) => b.shown.paired_ms - a.shown.paired_ms || b.index - a.index)
    assert(listed.length <= devices_max, 'the devices listed are few')
    assert(listed.filter(({ shown }) => shown.this).length <= 1, 'one device at most is this one')
    return listed.map(({ shown }) => shown)
  }

  // The id of the device a token is kept for: what its live connections are known by.
  id_of(token: string | null): string | null {
    const device = this.find(token)
    const id = device === null ? null : device_id(device.digest)
    assert(id === null || id_pattern.test(id), 'an id is 64 bits of hex')
    assert(id === null || token !== null, 'only a token shown has an id')
    return id
  }

  // Told whenever the devices or the codes change: the handshake server keeps the same list
  // (relay_client). What it returns ends the hearing, so the one that listened may stop and another
  // begin.
  on_change(listener: () => void): () => void {
    assert(this.listener === null, 'one listener hears the devices')
    this.listener = listener
    assert(this.listener === listener, 'the listener is kept')
    return () => {
      if (this.listener === listener) this.listener = null
    }
  }

  // The digests of the devices' tokens, and of the codes still good: whom the handshake server may
  // let in. Neither a token nor a code leaves this Mac; only their digests do.
  admitted(now_ms: number): { devices: string[]; codes: [string, number][] } {
    assert(Number.isFinite(now_ms) && now_ms >= 0, 'admission is judged at a time')
    const codes: [string, number][] = []
    for (const [code, { until }] of this.codes) {
      if (until > now_ms) codes.push([digest(code), until])
    }
    assert(codes.length <= codes_max, 'few codes wait at a time')
    return { devices: this.devices.map((device) => device.digest), codes }
  }

  paired(token: string | null): boolean {
    const paired = this.find(token) !== null
    assert(!paired || token !== null, 'only a token shown is paired')
    assert(this.devices.length > 0 || !paired, 'no device is paired when none is kept')
    return paired
  }

  // Whether a token is paired, noting that its device came in now. The time is kept in memory
  // and written at most once an hour for each device: a crash may lose the last hour of it. A
  // disk that will not take it refuses no one.
  seen(token: string | null, now_ms: number): boolean {
    assert(Number.isFinite(now_ms) && now_ms >= 0, 'a device is seen at a time')
    const device = this.find(token)

    if (device === null) return false

    device.seen_ms = Math.max(device.seen_ms, Math.floor(now_ms))

    if (device.seen_ms - device.kept_ms < seen_keep_ms) return true

    try {
      this.write(this.devices)
    } catch (error) {
      if (error instanceof AssertionError) throw error

      // Tried again in an hour, not at this device's every request.
      device.kept_ms = device.seen_ms
    }

    assert(device.seen_ms - device.kept_ms < seen_keep_ms, 'a time just kept is fresh')
    return true
  }
}
