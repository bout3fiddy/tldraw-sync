import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'bun:test'
import { https_here, https_setup, type HttpsSetup } from './install_https'
import { test_pair } from '../server/own_https_fixture'
import { identity_read, identity_write, type Names } from '../server/own_name'

const claimed = { name: 'k3f9q2mz7x4c.tldraw-sync.com', secret: 'c'.repeat(64) }
const origin = `https://${claimed.name}:50443`

function setup(over: Partial<HttpsSetup> = {}) {
  const lines: string[] = []
  let claims = 0
  const names: Names = {
    claim: async () => {
      claims += 1
      return claimed
    },
    address: async () => {},
    challenge: async () => {},
    handshake: async () => 'b'.repeat(26) + '.tldraw-sync.com',
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-install-https-'))
  const base: HttpsSetup = {
    directory,
    names,
    port: 50041,
    serving: async () => true,
    shown: async () => `${origin}/s/0123456789abcdef/draw`,
    handshake: async () => null,
    wait: async () => {},
    say: (line) => void lines.push(line),
  }
  return { options: { ...base, ...over }, lines, directory, claims: () => claims }
}

test('install names the Mac once, waits for its https, and pairs there', async () => {
  const run = setup()
  expect(await https_setup(run.options)).toBe('https')
  expect(identity_read(run.directory)).toEqual(claimed)
  expect(run.lines.at(-1)).toContain(origin)

  // Run again, it keeps the name it has.
  expect(await https_setup(run.options)).toBe('https')
  expect(run.claims()).toBe(1)
})

// Asked by the install's agent: with the handshake server up nothing waits on this name's own
// certificate.
test('once the handshake server is open, install says so and waits on no certificate', async () => {
  let handshakes = 0
  let served = 0
  const run = setup({
    handshake: async () =>
      ++handshakes < 3 ? null : 'https://' + 'b'.repeat(26) + '.tldraw-sync.com',
    serving: async () => (served++, false),
  })
  expect(await https_setup(run.options)).toBe('handshake')
  expect(run.lines.at(-1)).toBe('  ✓ Works away from home')
  expect([handshakes, served]).toEqual([3, 2])
})

test('without a key the QR stays http; a slow certificate or a stopped board is said', async () => {
  const keyless = setup({ shown: async () => 'http://mac.local:50041/s/0123456789abcdef/draw' })
  expect(await https_setup(keyless.options)).toBe('no_key')

  let asked = 0
  const slow = setup({ serving: async () => (asked++, false) })
  expect(await https_setup(slow.options)).toBe('later')
  expect(asked).toBe(60)

  const stopped = setup({ port: null })
  expect(await https_setup(stopped.options)).toBe('not_running')
  expect(identity_read(stopped.directory)).toEqual(claimed)
})

test('an unreachable phone book never fails the install', async () => {
  const run = setup()
  const offline: Names = {
    ...run.options.names,
    claim: async () => Promise.reject(new Error('offline')),
  }
  expect(await https_setup({ ...run.options, names: offline })).toBe('no_name')
  expect(run.lines.at(-1)).toContain('plain http')

  const kept = setup()
  identity_write(kept.directory, claimed)
  fs.chmodSync(path.join(kept.directory, 'https.name'), 0o644)
  expect(await https_setup(kept.options)).toBe('no_name')
})

// The name of a new Mac does not resolve yet, and asking for it then would leave the home
// network remembering it as missing, for the iPad too: the check never looks the name up.
test('the https check asks this Mac by its name without looking the name up', async () => {
  const name = 'new-mac.tldraw-sync.invalid'
  const pair = test_pair(name)
  const server = Bun.serve({ port: 0, tls: pair, fetch: () => new Response('ok') })

  try {
    expect(await https_here(`https://${name}:${server.port}`, pair.cert)).toBe(true)
    expect(await https_here(`https://other.tldraw-sync.invalid:${server.port}`, pair.cert)).toBe(
      false,
    )
    expect(await https_here(`https://${name}:${server.port}`)).toBe(false)
  } finally {
    server.stop(true)
  }
})
