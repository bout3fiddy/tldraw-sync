import { expect, test } from 'bun:test'
import { address_private, claimant, names_handle, type Dns, type Env, type Kv } from './worker'

type Record = { id: string; type: string; name: string; content: string }

function phone_book() {
  const kv = new Map<string, string>()
  const records: Record[] = []
  let ids = 0
  const NAMES: Kv = {
    get: async (key) => kv.get(key) ?? null,
    put: async (key, value) => void kv.set(key, value),
  }
  const dns: Dns = {
    find: async (type, name) =>
      records.filter((r) => r.type === type && r.name === name).map((r) => r.id),
    create: async (type, name, content) =>
      void records.push({ id: `r${++ids}`, type, name, content }),
    update: async (id, type, name, content) => {
      const index = records.findIndex((r) => r.id === id)
      records[index] = { id, type, name, content }
    },
    remove: async (id) => void records.splice(records.findIndex((r) => r.id === id), 1),
  }
  const env: Env = { NAMES, DNS_TOKEN: 'unused', ZONE_ID: 'zone', ZONE_NAME: 'tldraw-sync.com' }
  const post = async (path: string, body: object, ip = '192.0.2.1') => {
    const text = JSON.stringify(body)
    const request = new Request(`https://names.tldraw-sync.com${path}`, {
      method: 'POST',
      headers: { 'content-length': String(text.length), 'cf-connecting-ip': ip },
      body: text,
    })
    const response = await names_handle(request, env, dns, Date.parse('2026-12-07T22:00:00Z'))
    return { status: response.status, body: (await response.json()) as any }
  }
  return { post, records, kv }
}

test('a Mac claims a name, points it home and proves it; only its secret can', async () => {
  const book = phone_book()
  const claimed = await book.post('/claim', {})
  expect(claimed.status).toBe(200)
  const { name, secret } = claimed.body
  expect(name).toMatch(/^[a-z2-9]{12}\.tldraw-sync\.com$/)
  expect(secret).toMatch(/^[0-9a-f]{64}$/)
  expect([...book.kv.values()].join()).not.toContain(secret)

  expect((await book.post('/address', { name, secret, address: '192.168.68.52' })).status).toBe(200)
  expect((await book.post('/address', { name, secret, address: '192.168.68.60' })).status).toBe(200)
  expect(book.records).toEqual([{ id: 'r1', type: 'A', name, content: '192.168.68.60' }])

  const value = 'a'.repeat(43)
  expect((await book.post('/challenge', { name, secret, value })).status).toBe(200)
  expect(book.records[1]).toMatchObject({ type: 'TXT', name: `_acme-challenge.${name}` })
  expect((await book.post('/challenge/clear', { name, secret })).status).toBe(200)
  expect(book.records).toHaveLength(1)

  const other = (await book.post('/claim', {})).body
  const forged = { name, secret: other.secret, address: '10.0.0.9' }
  expect((await book.post('/address', forged)).status).toBe(403)
  expect((await book.post('/address', { name, address: '10.0.0.9' })).status).toBe(403)
  expect(book.records[0]!.content).toBe('192.168.68.60')
})

test('a name never points at the open internet, and claims are limited', async () => {
  const book = phone_book()
  const { name, secret } = (await book.post('/claim', {})).body

  for (const address of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '192.168.1.256', '010.0.0.1', '::1']) {
    expect((await book.post('/address', { name, secret, address })).status).toBe(400)
  }
  expect((await book.post('/challenge', { name, secret, value: 'short' })).status).toBe(400)
  expect(book.records).toEqual([])

  for (let i = 0; i < 9; i++) expect((await book.post('/claim', {})).status).toBe(200)
  expect((await book.post('/claim', {})).status).toBe(429)
  expect((await book.post('/claim', {}, '192.0.2.2')).status).toBe(200)

  // Every address of one IPv6 /64 is one claimant.
  for (let i = 1; i <= 10; i++) {
    expect((await book.post('/claim', {}, `2001:db8:a:b::${i.toString(16)}`)).status).toBe(200)
  }
  expect((await book.post('/claim', {}, '2001:db8:a:b:ffff::1')).status).toBe(429)
  expect((await book.post('/claim', {}, '2001:db8:a:c::1')).status).toBe(200)
})

test('a claimant is an IPv4 address or an IPv6 /64', () => {
  expect(claimant('192.0.2.1')).toBe('192.0.2.1')
  expect(claimant('2001:DB8:0a:b:1:2:3:4')).toBe('2001:db8:a:b::/64')
  expect(claimant('2001:db8::1')).toBe('2001:db8:0:0::/64')
  expect(claimant('::1')).toBe('0:0:0:0::/64')
})

test('home and tailnet addresses are private; nothing else is', () => {
  for (const ok of ['10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.1', '100.70.1.2']) {
    expect(address_private(ok)).toBe(true)
  }
  for (const no of ['172.15.0.1', '100.128.0.1', '11.0.0.1', '192.169.0.1', '127.0.0.1', 'x']) {
    expect(address_private(no)).toBe(false)
  }
})

test('a Mac gets one handshake server, kept with its secret; no one else finds it', async () => {
  const book = phone_book()
  const { name, secret } = (await book.post('/claim', {})).body
  const other = (await book.post('/claim', {})).body

  const asked = await book.post('/door', { name, secret })
  expect(asked.status).toBe(200)
  const handshake: string = asked.body.door
  expect(handshake).toMatch(/^[a-km-np-z2-9]{26}\.tldraw-sync\.com$/)
  expect((await book.post('/door', { name, secret })).body.door).toBe(handshake)

  // The handshake server's entry holds the secret's digest, never the secret, and names no DNS
  // record.
  const label = handshake.split('.')[0]!
  const entry = JSON.parse(book.kv.get(`door:${label}`)!)
  expect(entry.secret_sha256).toMatch(/^[0-9a-f]{64}$/)
  expect([...book.kv.values()].join()).not.toContain(secret)
  expect(book.records).toEqual([])

  expect((await book.post('/door', { name, secret: other.secret })).status).toBe(403)
  expect((await book.post('/door', { name: handshake, secret })).status).toBe(403)
  expect((await book.post('/door', { name })).status).toBe(403)
  const theirs = (await book.post('/door', other)).body.door
  expect(theirs).not.toBe(handshake)
})
