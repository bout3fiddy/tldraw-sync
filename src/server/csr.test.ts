import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'bun:test'
import { csr_create, ecdsa_der } from './csr'

const ecdsa = { name: 'ECDSA', namedCurve: 'P-256' } as const

test('openssl reads the request, checks its signature and finds the one name', async () => {
  const key = await crypto.subtle.generateKey(ecdsa, true, ['sign', 'verify'])
  const der = await csr_create('k3f9q2.tldraw-sync.com', key)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-csr-'))
  const file = path.join(dir, 'request.der')
  fs.writeFileSync(file, der)

  try {
    const read = Bun.spawnSync(
      ['openssl', 'req', '-inform', 'DER', '-in', file, '-noout', '-verify', '-text'],
      { stdout: 'pipe', stderr: 'pipe' },
    )
    const said = read.stdout.toString() + read.stderr.toString()
    expect(read.exitCode).toBe(0)
    expect(said).toMatch(/verify OK/i)
    expect(said).toContain('DNS:k3f9q2.tldraw-sync.com')
    // LibreSSL on a Mac prints CN=name; OpenSSL 3 on Linux, CN = name.
    expect(said).toMatch(/CN ?= ?k3f9q2\.tldraw-sync\.com/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a raw signature becomes two positive DER integers', () => {
  const raw = new Uint8Array(64)
  raw[0] = 0x80 // high bit set: needs a leading zero to stay positive
  raw[32] = 0x00
  raw[33] = 0x01 // leading zeros are dropped
  const der = ecdsa_der(raw)
  expect([...der.subarray(0, 5)]).toEqual([0x30, 4 + 33 + 31, 0x02, 33, 0x00])
  expect(der[2 + 2 + 33]).toBe(0x02)
  expect(der[2 + 2 + 33 + 1]).toBe(31)
  expect(() => ecdsa_der(new Uint8Array(63))).toThrow()
})

test('a request refuses anything but one plain name', async () => {
  const key = await crypto.subtle.generateKey(ecdsa, true, ['sign', 'verify'])
  await expect(csr_create('*.tldraw-sync.com', key)).rejects.toThrow()
  await expect(csr_create('localhost', key)).rejects.toThrow()
})
