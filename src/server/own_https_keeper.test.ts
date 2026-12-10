import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'bun:test'
import { own_https_write, type OwnHttps } from './own_https'
import { test_pair } from './own_https_fixture'
import { HttpsKeeper } from './own_https_keeper'
import { identity_write, type Identity, type Names } from './own_name'

const identity: Identity = { name: 'k3f9q2mz7x4c.tldraw-sync.com', secret: 'a'.repeat(64) }

function keeper(dir: string, address: { now: string | null }, opened: string | null = null) {
  const calls: string[] = []
  const opens: OwnHttps[] = []
  const logs: string[] = []
  const names: Names = {
    claim: async () => identity,
    address: async (_, value) => void calls.push(`address ${value}`),
    challenge: async (_, value) => void calls.push(`challenge ${value}`),
    handshake: async () => 'b'.repeat(26) + '.tldraw-sync.com',
  }
  const kept = new HttpsKeeper(
    {
      directory: dir,
      names,
      // Nothing answers here: an attempt to fetch a certificate fails at once.
      acme_directory: 'https://127.0.0.1:9/directory',
      home_address: () => address.now,
      seen: async () => true,
      now_ms: () => Date.now(),
      wait: async () => {},
      open: (https) => void opens.push(https),
      log: (line) => void logs.push(line),
    },
    opened,
  )
  return { kept, calls, opens, logs }
}

const directory = () => fs.mkdtempSync(path.join(os.tmpdir(), 'board-keeper-'))

test('without a name from the phone book the keeper leaves even a certificate alone', async () => {
  const dir = directory()
  const pair = test_pair('test.mac.tldraw-sync.com')
  own_https_write(dir, pair.cert, pair.key)
  const { kept, calls, opens, logs } = keeper(dir, { now: '192.168.68.52' })
  await kept.tick()
  expect([calls, opens, logs]).toEqual([[], [], []])
})

test('with a name it points home once, again when the Mac moves, and opens once', async () => {
  const dir = directory()
  identity_write(dir, identity)
  const pair = test_pair(identity.name)
  own_https_write(dir, pair.cert, pair.key)
  const address = { now: '192.168.68.52' as string | null }
  const { kept, calls, opens } = keeper(dir, address)

  await kept.tick()
  await kept.tick()
  expect(calls).toEqual(['address 192.168.68.52'])
  expect(opens.map((https) => https.name)).toEqual([identity.name])

  address.now = '192.168.68.77'
  await kept.tick()
  address.now = null
  await kept.tick()
  expect(calls).toEqual(['address 192.168.68.52', 'address 192.168.68.77'])
  expect(opens).toHaveLength(1)
})

test("a certificate for another name is replaced; a failed try waits an hour", async () => {
  const dir = directory()
  identity_write(dir, identity)
  const pair = test_pair('test.mac.tldraw-sync.com')
  own_https_write(dir, pair.cert, pair.key)
  const { kept, opens, logs } = keeper(dir, { now: null }, pair.cert)

  await kept.tick()
  await kept.tick()
  expect(opens).toEqual([])
  expect(logs.filter((line) => line.includes("asking Let's Encrypt"))).toHaveLength(1)
  expect(logs.at(-1)).toMatch(/^https: /)
  expect(fs.existsSync(path.join(dir, 'https.account'))).toBe(true)
  expect(fs.statSync(path.join(dir, 'https.account')).mode & 0o777).toBe(0o600)
})
