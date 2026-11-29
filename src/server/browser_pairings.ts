// Enrollment is ephemeral; only a bounded list of credential digests survives a daemon restart.
// Neither a board token nor a bootstrap is a device credential. Each has a separate verifier.
import { createHmac, randomBytes } from 'node:crypto'
import { assert } from '../shared/assert'
import { board_id_pattern } from '../shared/board_session'
import type { Time } from '../shared/time'
import { credential_pattern } from '../shared/whiteboard'
import { envelope_decode, envelope_encode, StorageError, type Disk } from './storage'

const bootstraps_max = 64
const devices_max = 32
const bootstrap_ms = 5 * 60_000
const device_ms = 180 * 24 * 60 * 60_000
const file = 'browser.pairings'
assert(bootstrap_ms < device_ms, 'a QR is shorter lived than the enrolled device')
const mint = () => randomBytes(32).toString('hex')

type Device = { digest: string; expires: number }

export class BrowserPairings {
  private readonly pending = new Map<string, { session: string; expires: number }>()
  private devices: Device[]

  constructor(
    private readonly disk: Disk,
    private readonly time: Time,
  ) {
    const bytes = disk.read(file)
    this.devices = bytes === null ? [] : decode_devices(bytes)
  }

  issue(session: string): string | null {
    assert(board_id_pattern.test(session), 'enrollment starts at a specific board')
    const now = this.time.now_ms()

    for (const [code, entry] of this.pending) {
      if (entry.expires <= now) this.pending.delete(code)
    }

    if (this.pending.size >= bootstraps_max) return null

    const code = mint()
    assert(!this.pending.has(code), 'issuing a code never replaces another live scan')
    assert(Number.isSafeInteger(now + bootstrap_ms), 'code expiry is an exact millisecond')
    this.pending.set(code, { session, expires: now + bootstrap_ms })
    assert(this.pending.size <= bootstraps_max, 'unscanned codes are bounded')
    return code
  }

  redeem(key: string, origin: string, session: string, code: string): string | null | 'full' {
    assert(board_id_pattern.test(session), 'the scan names a routed board')
    const now = this.time.now_ms()
    const entry = this.pending.get(code)

    if (!entry || entry.session !== session || entry.expires <= now) return null

    const next = this.devices.filter((device) => device.expires > now)

    if (next.length >= devices_max) return 'full'

    const token = mint()
    assert(token !== code, 'a code is not the credential it grants')
    assert(Number.isSafeInteger(now + device_ms), 'device expiry is an exact millisecond')
    next.push({ digest: digest(key, origin, token), expires: now + device_ms })
    this.save(next)
    this.pending.delete(code)
    assert(!this.pending.has(code), 'a successful scan cannot be replayed')
    return token
  }

  accepts(key: string, origin: string, token: string): boolean {
    if (!credential_pattern.test(token)) return false

    const id = digest(key, origin, token)
    const now = this.time.now_ms()
    return this.devices.some((device) => device.expires > now && device.digest === id)
  }

  revoke(key: string, origin: string, token: string): void {
    if (!credential_pattern.test(token)) return

    const id = digest(key, origin, token)
    const next = this.devices.filter((device) => device.digest !== id)

    if (next.length === this.devices.length) return

    assert(next.length + 1 === this.devices.length, 'forget removes exactly one device')
    this.save(next)
    assert(!this.devices.some((device) => device.digest === id), 'the grant is no longer live')
  }

  private save(next: Device[]): void {
    assert(next.length <= devices_max, 'the durable device ledger is bounded')
    assert(new Set(next.map((row) => row.digest)).size === next.length, 'device ids are unique')
    const payload = new TextEncoder().encode(JSON.stringify(next))
    assert(payload.byteLength <= 4096, 'the complete ledger fits its disk envelope')
    this.disk.write_atomic(file, envelope_encode({ kind: 'devices', label: '1', payload }))
    this.devices = next
  }
}

function digest(key: string, origin: string, token: string): string {
  assert(credential_pattern.test(key), 'the digest belongs to a machine key')
  assert(credential_pattern.test(token), 'only a complete token has a device digest')
  return createHmac('sha256', key).update(`browser:${origin}:${token}`).digest('hex')
}

function decode_devices(bytes: Uint8Array): Device[] {
  const decoded = envelope_decode(bytes, 'devices')
  const damaged = () => new StorageError('Invalid browser pairing ledger.')

  if (!decoded.ok || decoded.envelope.label !== '1') throw damaged()

  let devices: unknown

  try {
    devices = JSON.parse(new TextDecoder().decode(decoded.envelope.payload))
  } catch {
    throw damaged()
  }

  if (!Array.isArray(devices) || devices.length > devices_max) throw damaged()

  for (const device of devices) {
    if (
      typeof device?.digest !== 'string' ||
      !credential_pattern.test(device.digest) ||
      !Number.isSafeInteger(device.expires) ||
      device.expires <= 0
    )
      throw damaged()
  }

  if (new Set(devices.map((row) => row.digest)).size !== devices.length) throw damaged()

  return devices
}
