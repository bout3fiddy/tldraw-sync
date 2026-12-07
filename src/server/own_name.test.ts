import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'bun:test'
import { names_handle, type Dns, type Env } from '../names/worker'
import {
  home_address,
  https_name_file,
  identity_read,
  identity_write,
  names_client,
} from './own_name'

// The phone book's own code behind the client, with its storage and DNS in memory.
export function phone_book() {
  const kv = new Map<string, string>()
  const records: { id: string; type: string; name: string; content: string }[] = []
  const dns: Dns = {
    find: async (type, name) =>
      records.filter((r) => r.type === type && r.name === name).map((r) => r.id),
    create: async (type, name, content) =>
      void records.push({ id: String(records.length + 1), type, name, content }),
    update: async (id, type, name, content) => {
      records[records.findIndex((r) => r.id === id)] = { id, type, name, content }
    },
    remove: async (id) => void records.splice(records.findIndex((r) => r.id === id), 1),
  }
  const env: Env = {
    NAMES: {
      get: async (key) => kv.get(key) ?? null,
      put: async (key, value) => void kv.set(key, value),
    },
    DNS_TOKEN: 'unused',
    ZONE_ID: 'zone',
    ZONE_NAME: 'tldraw-sync.com',
  }
  const request = (async (url: string, init: RequestInit) => {
    const body = String(init.body)
    const headers = { 'content-length': String(body.length) }
    return names_handle(new Request(url, { ...init, headers, body }), env, dns, Date.now())
  }) as unknown as typeof fetch
  return { client: names_client('https://names.test', request), records }
}

test('the Mac claims a name, keeps it privately, and points it home', async () => {
  const book = phone_book()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-name-'))
  expect(identity_read(dir)).toBeNull()

  const identity = await book.client.claim()
  identity_write(dir, identity)
  expect(identity_read(dir)).toEqual(identity)
  expect(fs.statSync(path.join(dir, https_name_file)).mode & 0o777).toBe(0o600)

  await book.client.address(identity, '192.168.68.52')
  await book.client.challenge(identity, 'b'.repeat(43))
  await book.client.challenge(identity, null)
  expect(book.records).toEqual([
    { id: '1', type: 'A', name: identity.name, content: '192.168.68.52' },
  ])

  fs.chmodSync(path.join(dir, https_name_file), 0o644)
  expect(identity_read(dir)).toEqual({ refused: 'https.name is readable by others' })
  await expect(book.client.address(identity, '8.8.8.8')).rejects.toThrow('not_a_home_address')
})

test("the home address is the built-in interface's private one, never a tailnet's", () => {
  const entry = (address: string, internal = false) => ({
    address,
    family: 'IPv4' as const,
    internal,
    netmask: '255.255.255.0',
    mac: '00:00:00:00:00:00',
    cidr: null,
  })
  expect(
    home_address({
      lo0: [entry('127.0.0.1', true)],
      utun4: [entry('100.70.1.2')],
      en7: [entry('10.0.0.8')],
      en0: [entry('192.168.68.52')],
    }),
  ).toBe('192.168.68.52')
  expect(home_address({ utun4: [entry('100.70.1.2')], en0: [entry('81.2.3.4')] })).toBeNull()
})
