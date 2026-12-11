import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'bun:test'
import { https_setup, type HttpsSetup } from './install_https'
import { identity_read, identity_write, type Names } from '../server/own_name'

const claimed = { name: 'k3f9q2mz7x4c.tldraw-sync.com', secret: 'c'.repeat(64) }
const handshake_url = `https://${'b'.repeat(26)}.tldraw-sync.com`

function setup(over: Partial<HttpsSetup> = {}) {
  const lines: string[] = []
  let claims = 0
  const names: Names = {
    claim: async () => {
      claims += 1
      return claimed
    },
    handshake: async () => `${'b'.repeat(26)}.tldraw-sync.com`,
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-install-https-'))
  const base: HttpsSetup = {
    directory,
    names,
    port: 50041,
    handshake: async () => handshake_url,
    wait: async () => {},
    say: (line) => void lines.push(line),
  }
  return { options: { ...base, ...over }, lines, directory, claims: () => claims }
}

test('install claims an identity once and waits for the handshake server', async () => {
  let checks = 0
  const run = setup({
    handshake: async () => (++checks < 3 ? null : handshake_url),
  })
  expect(await https_setup(run.options)).toBe('handshake')
  expect(identity_read(run.directory)).toEqual(claimed)
  expect(run.lines.at(-1)).toBe('  ✓ Works at home and away over HTTPS')
  expect(checks).toBe(3)

  // Run again, it keeps the identity it has.
  expect(await https_setup(run.options)).toBe('handshake')
  expect(run.claims()).toBe(1)
})

test('a slow handshake or a stopped board is reported plainly', async () => {
  let asked = 0
  const slow = setup({ handshake: async () => (asked++, null) })
  expect(await https_setup(slow.options)).toBe('later')
  expect(asked).toBe(60)

  const stopped = setup({ port: null })
  expect(await https_setup(stopped.options)).toBe('not_running')
  expect(identity_read(stopped.directory)).toEqual(claimed)
})

test('an unreachable names service never fails the install', async () => {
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
