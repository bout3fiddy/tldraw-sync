import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'bun:test'
import { names_handle, type Dns, type Env } from '../names/worker'
import {
  handshake_ensure,
  handshake_file,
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

test('the computer claims an identity, keeps it privately, and gets its handshake', async () => {
  const book = phone_book()
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'board-name-'))
  expect(identity_read(dir)).toBeNull()
  expect(await handshake_ensure(dir, book.client)).toBeNull()

  const identity = await book.client.claim()
  identity_write(dir, identity)
  expect(identity_read(dir)).toEqual(identity)
  expect(fs.statSync(path.join(dir, https_name_file)).mode & 0o777).toBe(0o600)

  const handshake = await handshake_ensure(dir, book.client)
  expect(handshake).toMatch(/^[a-km-np-z2-9]{26}\.tldraw-sync\.com$/)
  expect(fs.statSync(path.join(dir, handshake_file)).mode & 0o777).toBe(0o600)
  expect(await handshake_ensure(dir, book.client)).toBe(handshake)
  expect(book.records).toEqual([])

  fs.chmodSync(path.join(dir, https_name_file), 0o644)
  expect(identity_read(dir)).toEqual({ refused: 'https.name is readable by others' })
})
