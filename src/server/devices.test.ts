// The devices kept: each with a name and its times, listed by an id that is no key to anything,
// and removed one at a time. What is kept on the disk opens again, the list of bare digests a
// Mac wrote before devices had names among it.

import { createHash } from 'node:crypto'
import { expect, test } from 'bun:test'
import { frame, frame_decode } from '../shared/relay_frames'
import { SimulatedDisk } from '../simulation/simulated_disk'
import {
  code_pairs_max,
  device_code_ms,
  device_id,
  device_name_length_max,
  Devices,
  devices_max,
  seen_keep_ms,
} from './devices'
import { RelayClient } from './relay_client'
import { envelope_decode, envelope_encode, StorageError } from './storage'

const sha = (text: string) => createHash('sha256').update(text).digest('hex')

function registry_write(disk: SimulatedDisk, value: unknown): void {
  const payload = new TextEncoder().encode(JSON.stringify(value))
  disk.write_atomic('devices.registry', envelope_encode({ kind: 'devices', label: '-', payload }))
}

function registry_read(disk: SimulatedDisk): unknown {
  const decoded = envelope_decode(disk.read('devices.registry')!, 'devices')
  if (!decoded.ok) throw new Error('The registry does not open.')
  return JSON.parse(new TextDecoder().decode(decoded.envelope.payload))
}

function pair(devices: Devices, now_ms: number, name?: string): string {
  const token = devices.pair(devices.code(now_ms), now_ms, name)
  if (token === null) throw new Error('Could not pair.')
  return token
}

test('a registry of bare digests, as an older Mac wrote it, still opens', () => {
  const disk = new SimulatedDisk()
  const old = 'ab'.repeat(32)
  registry_write(disk, [sha(old), sha('cd'.repeat(32))])
  const devices = Devices.open(disk)

  expect(devices.paired(old)).toBe(true)
  expect(devices.list(old)).toEqual([
    { id: device_id(sha('cd'.repeat(32))), name: 'Device', paired_ms: 0, seen_ms: 0, this: false },
    { id: device_id(sha(old)), name: 'Device', paired_ms: 0, seen_ms: 0, this: true },
  ])

  // The next write is in the new form, and opens again with the old devices in it.
  const token = pair(devices, 5000, 'iPad')
  const kept = registry_read(disk) as Record<string, unknown>[]
  expect(kept.map((device) => Object.keys(device))).toEqual(
    Array(3).fill(['digest', 'name', 'paired_ms', 'seen_ms']),
  )
  expect(kept[2]).toEqual({ digest: sha(token), name: 'iPad', paired_ms: 5000, seen_ms: 5000 })
  const again = Devices.open(disk)
  expect(again.paired(old) && again.paired(token)).toBe(true)
  expect(again.list(token)[0]).toMatchObject({ name: 'iPad', paired_ms: 5000, this: true })
})

test('a registry that is damaged, or holds what no Mac wrote, is refused', () => {
  const good = { digest: sha('a'), name: 'iPad', paired_ms: 1, seen_ms: 2 }
  for (const bad of [
    { devices: [] },
    ['not a digest'],
    [{ ...good, digest: 'zz' }],
    [{ ...good, name: 'x'.repeat(device_name_length_max + 1) }],
    [{ ...good, name: ' padded ' }],
    [{ ...good, name: 'two\nlines' }],
    [{ ...good, name: 7 }],
    [{ ...good, paired_ms: -1 }],
    [{ ...good, seen_ms: 1.5 }],
    [{ ...good, seen_ms: '2' }],
    [null],
    Array.from({ length: devices_max + 1 }, (_, index) => sha(`${index}`)),
  ]) {
    const disk = new SimulatedDisk()
    registry_write(disk, bad)
    expect(() => Devices.open(disk)).toThrow(StorageError)
  }

  const disk = new SimulatedDisk()
  registry_write(disk, [good])
  expect(Devices.open(disk).list(null)).toHaveLength(1)
})

test('a name is bounded and cleaned, and a device names only itself', () => {
  const disk = new SimulatedDisk()
  const devices = Devices.open(disk)
  const first = pair(devices, 1000, 'x'.repeat(device_name_length_max + 1))
  const second = pair(devices, 2000, 'iPhone')
  const names = () => devices.list(first).map((device) => device.name)

  // A guess that cannot be a name is no name: the device is a Device.
  expect(names()).toEqual(['iPhone', 'Device'])

  expect(devices.name(first, '  Kitchen   iPad ')).toBe(true)
  expect(names()).toEqual(['iPhone', 'Kitchen iPad'])
  expect(devices.name(first, 'x'.repeat(device_name_length_max))).toBe(true)

  const long = 'x'.repeat(device_name_length_max + 1)
  for (const bad of [long, '', '   ', 'a\nb', 'a\u0000b', 7, null]) {
    expect(devices.name(first, bad)).toBe(false)
  }
  expect(names()).toEqual(['iPhone', 'x'.repeat(device_name_length_max)])

  // No token, one not paired, an id, a digest: none of them names a device.
  const id = devices.list(second)[0]!.id
  for (const shown of [null, 'f'.repeat(64), id, id.repeat(4), sha(second)]) {
    expect(devices.name(shown, 'Mine now')).toBe(false)
  }
  expect(names()).toEqual(['iPhone', 'x'.repeat(device_name_length_max)])
  expect(Devices.open(disk).list(null).map((device) => device.name)).toEqual(names())
})

test('the list is newest first, marks this device, and holds nothing to come in with', () => {
  const devices = Devices.open(new SimulatedDisk())
  const tokens = [pair(devices, 1000, 'iPad'), pair(devices, 3000, 'Mac'), pair(devices, 2000)]
  const listed = devices.list(tokens[0]!)

  expect(listed.map((device) => [device.name, device.paired_ms, device.this])).toEqual([
    ['Mac', 3000, false],
    ['Device', 2000, false],
    ['iPad', 1000, true],
  ])
  expect(devices.list(null).some((device) => device.this)).toBe(false)
  expect(devices.list('f'.repeat(64)).some((device) => device.this)).toBe(false)
  expect(new Set(listed.map((device) => device.id)).size).toBe(3)

  // An id is a digest of the token's digest, cut short: no part of a token or of its digest,
  // and nothing the Mac or the handshake server lets in by.
  const text = JSON.stringify(listed)
  for (const token of tokens) {
    const id = devices.id_of(token)!
    expect(id).toMatch(/^[0-9a-f]{16}$/)
    expect(id).toBe(device_id(sha(token)))
    expect(token.includes(id) || sha(token).includes(id)).toBe(false)
    expect(text.includes(token) || text.includes(sha(token))).toBe(false)
    for (const shown of [id, id.repeat(4), device_id(sha(token)).padEnd(64, '0')]) {
      expect(devices.paired(shown)).toBe(false)
      expect(devices.seen(shown, 4000)).toBe(false)
    }
    expect(devices.admitted(4000).devices).not.toContain(id)
  }
  expect(devices.id_of(null)).toBeNull()
  expect(devices.id_of('f'.repeat(64))).toBeNull()
})

test('one device forgotten is refused at once; the others stay, and the disk agrees', () => {
  const disk = new SimulatedDisk()
  const devices = Devices.open(disk)
  const tokens = [pair(devices, 1000), pair(devices, 2000), pair(devices, 3000)]
  const [kept, gone, other] = tokens as [string, string, string]
  const id = devices.id_of(gone)!
  let told = 0
  devices.on_change(() => (told += 1))

  for (const bad of [null, 7, '', 'zz', gone, sha(gone), id.slice(1), `${id}0`, '0'.repeat(16)]) {
    expect(devices.forget_one(bad)).toBe(false)
  }
  expect(told).toBe(0)
  expect(devices.list(null)).toHaveLength(3)

  expect(devices.forget_one(id)).toBe(true)
  expect(told).toBe(1)
  expect(devices.paired(gone)).toBe(false)
  expect(devices.seen(gone, 4000)).toBe(false)
  expect(devices.id_of(gone)).toBeNull()
  expect(devices.paired(kept) && devices.paired(other)).toBe(true)
  expect(devices.list(kept).map((device) => device.id)).toEqual([
    devices.id_of(other)!,
    devices.id_of(kept)!,
  ])
  expect(devices.admitted(4000).devices).toEqual([sha(kept), sha(other)])
  expect(devices.forget_one(id)).toBe(false)
  expect(told).toBe(1)

  const again = Devices.open(disk)
  expect(again.paired(gone)).toBe(false)
  expect(again.paired(kept) && again.paired(other)).toBe(true)

  // A device may be the last, and may be paired again after: a new token, a new entry.
  expect(devices.forget_one(devices.id_of(kept)!)).toBe(true)
  expect(devices.forget_one(devices.id_of(other)!)).toBe(true)
  expect(devices.admitted(4000).devices).toEqual([])
  expect(Devices.open(disk).list(null)).toEqual([])
})

test('when a device was last seen is kept in memory, and on the disk once an hour', () => {
  const disk = new SimulatedDisk()
  const devices = Devices.open(disk)
  const token = pair(devices, 1000)
  const other = pair(devices, 1000)
  let writes = 0
  const write = disk.write_atomic.bind(disk)
  disk.write_atomic = (name, bytes) => {
    writes += 1
    write(name, bytes)
  }
  const seen_ms = (from: Devices) => from.list(token).find((device) => device.this)!.seen_ms

  // `paired` asks without noting; `seen` notes. A token not paired is noted nowhere.
  expect(devices.paired(token)).toBe(true)
  expect(seen_ms(devices)).toBe(1000)
  expect(devices.seen('f'.repeat(64), 5000)).toBe(false)
  for (const at of [2000, 1000 + seen_keep_ms - 1]) expect(devices.seen(token, at)).toBe(true)
  expect(seen_ms(devices)).toBe(1000 + seen_keep_ms - 1)
  expect(writes).toBe(0)
  expect(seen_ms(Devices.open(disk))).toBe(1000)

  expect(devices.seen(token, 1000 + seen_keep_ms)).toBe(true)
  expect(writes).toBe(1)
  expect(seen_ms(Devices.open(disk))).toBe(1000 + seen_keep_ms)
  for (let at = 1; at < 100; at += 1) devices.seen(token, 1000 + seen_keep_ms + at)
  expect(writes).toBe(1)

  // A clock that steps back moves no time back; the other device's time is its own.
  devices.seen(token, 500)
  expect(seen_ms(devices)).toBe(1000 + seen_keep_ms + 99)
  expect(devices.list(other).find((device) => device.this)!.seen_ms).toBe(1000)

  // A disk that will not take the time refuses no one, and is tried again an hour on.
  disk.write_atomic = () => {
    writes += 1
    throw new Error('disk full')
  }
  const late = 1000 + 3 * seen_keep_ms
  expect(devices.seen(token, late)).toBe(true)
  expect(devices.seen(token, late + 1)).toBe(true)
  expect(writes).toBe(2)
  expect(devices.seen(token, late + seen_keep_ms)).toBe(true)
  expect(writes).toBe(3)
})

test('the limits on codes and on devices are as they were', () => {
  const devices = Devices.open(new SimulatedDisk())
  const codes = [1, 2, 3, 4, 5].map((at) => devices.code(at))

  // Four codes wait at a time: a fifth puts the oldest out.
  expect(devices.admitted(10).codes).toHaveLength(4)
  expect(devices.pair(codes[0], 10)).toBeNull()

  // A code pairs three devices, then is spent; another is too old after its ten minutes.
  for (let pairs = 0; pairs < code_pairs_max; pairs += 1) {
    expect(devices.pair(codes[1], 10)).toMatch(/^[0-9a-f]{64}$/)
  }
  expect(devices.pair(codes[1], 10)).toBeNull()
  expect(devices.pair(codes[2], 3 + device_code_ms - 1)).not.toBeNull()
  expect(devices.pair(codes[2], 3 + device_code_ms)).toBeNull()
  expect(devices.pair(codes[3], 4 + device_code_ms)).toBeNull()

  // At most 32 devices are kept, and a full list takes no one more: the security review of
  // 2026-12-09 found that a device let in, which can now make codes, put out all the others
  // by pairing 32 times. One is forgotten first.
  const first = pair(devices, 20)
  while (devices.list(null).length < devices_max) pair(devices, 21)
  const code = devices.code(100)
  expect(devices.pair(code, 100)).toBeNull()
  expect(devices.list(null)).toHaveLength(devices_max)
  expect(devices.paired(first)).toBe(true)
  expect(devices.forget_one(devices.list(first).find((device) => device.this)!.id)).toBe(true)
  expect(devices.pair(devices.code(101), 101)).not.toBeNull()
})

// The handshake server lets in whoever shows a token whose digest the Mac listed (relay_client.ts):
// a device forgotten is told to the handshake server at once, and only digests are ever told.
test('the handshake server hears one device forgotten, and is sent only digests', () => {
  const sent: Uint8Array[] = []
  const socket = {
    readyState: 0,
    binaryType: 'blob',
    send: (bytes: Uint8Array) => sent.push(bytes),
    close: () => undefined,
    onopen: null as null | (() => void),
  }
  const devices = Devices.open(new SimulatedDisk())
  const kept = pair(devices, 1000, 'iPad')
  const gone = pair(devices, 2000, 'iPhone')
  const client = new RelayClient({
    handshake_url: 'wss://handshake.example/.relay/mac',
    secret: 'a'.repeat(64),
    local: 'http://127.0.0.1:1',
    devices,
    app: { id: 'e'.repeat(64), generation: null },
    now_ms: () => 3000,
    log: () => undefined,
    connect: () => socket as unknown as WebSocket,
  })
  socket.readyState = WebSocket.OPEN
  socket.onopen!()
  const keys = () => {
    const last = frame_decode(sent.at(-1)) as { type: number; devices: string[] }
    expect(last.type).toBe(frame.keys)
    return last
  }

  expect(keys().devices).toEqual([sha(kept), sha(gone)])
  const frames = sent.length
  expect(devices.forget_one(devices.id_of(gone)!)).toBe(true)
  expect(sent.length).toBe(frames + 1)
  expect(keys().devices).toEqual([sha(kept)])
  const told = sent.map((bytes) => JSON.stringify(frame_decode(bytes))).join()
  expect(told.includes(kept) || told.includes(gone) || told.includes('iPad')).toBe(false)

  // A name is the Mac's own: it changes nothing the handshake server is told.
  expect(devices.name(kept, 'Kitchen iPad')).toBe(true)
  expect(sent.length).toBe(frames + 1)
  client.stop()
})

// The security review of 2026-12-09: a device made itself a code while it was let in, and came
// back in with it after it was forgotten.
test('a forgotten device does not come back with a code it made before', () => {
  const devices = Devices.open(new SimulatedDisk())
  const owner = pair(devices, 1)
  const intruder = pair(devices, 2)
  const kept = devices.code(3)
  expect(devices.admitted(4).codes.length).toBeGreaterThan(0)

  expect(devices.forget_one(devices.list(intruder).find((device) => device.this)!.id)).toBe(true)
  expect(devices.admitted(4).codes).toEqual([])
  expect(devices.pair(kept, 4)).toBeNull()
  expect(devices.paired(intruder)).toBe(false)
  expect(devices.paired(owner)).toBe(true)
})
