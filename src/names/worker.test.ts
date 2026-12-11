import { expect, test } from 'bun:test'
import { claimant, names_handle, type Env, type Kv } from './worker'

function phone_book() {
  const kv = new Map<string, string>()
  const NAMES: Kv = {
    get: async (key) => kv.get(key) ?? null,
    put: async (key, value) => void kv.set(key, value),
  }
  const env: Env = { NAMES, ZONE_NAME: 'tldraw-sync.com' }
  const post = async (path: string, body: object, ip = '192.0.2.1') => {
    const text = JSON.stringify(body)
    const request = new Request(`https://names.tldraw-sync.com${path}`, {
      method: 'POST',
      headers: { 'content-length': String(text.length), 'cf-connecting-ip': ip },
      body: text,
    })
    const response = await names_handle(request, env, Date.parse('2026-12-07T22:00:00Z'))
    return { status: response.status, body: (await response.json()) as any }
  }
  return { post, kv }
}

test('a computer claims an identity, and legacy DNS routes are gone', async () => {
  const book = phone_book()
  const claimed = await book.post('/claim', {})
  expect(claimed.status).toBe(200)
  const { name, secret } = claimed.body
  expect(name).toMatch(/^[a-z2-9]{12}\.tldraw-sync\.com$/)
  expect(secret).toMatch(/^[0-9a-f]{64}$/)
  expect([...book.kv.values()].join()).not.toContain(secret)

  for (const [path, body] of [
    ['/address', { name, secret, address: '192.168.68.52' }],
    ['/challenge', { name, secret, value: 'a'.repeat(43) }],
    ['/challenge/clear', { name, secret }],
  ] as const) {
    const res = await book.post(path, body)
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'no_such_door' })
  }
})

test('claims are rate-limited per IPv4 address or IPv6 /64', async () => {
  const book = phone_book()
  for (let i = 0; i < 10; i++) expect((await book.post('/claim', {})).status).toBe(200)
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

test('a computer gets one handshake server with its secret; no one else finds it', async () => {
  const book = phone_book()
  const { name, secret } = (await book.post('/claim', {})).body
  const other = (await book.post('/claim', {})).body

  const asked = await book.post('/door', { name, secret })
  expect(asked.status).toBe(200)
  const handshake: string = asked.body.door
  expect(handshake).toMatch(/^[a-km-np-z2-9]{26}\.tldraw-sync\.com$/)
  expect((await book.post('/door', { name, secret })).body.door).toBe(handshake)

  // The handshake server's entry holds the secret's digest, never the secret.
  const label = handshake.split('.')[0]!
  const entry = JSON.parse(book.kv.get(`door:${label}`)!)
  expect(entry.secret_sha256).toMatch(/^[0-9a-f]{64}$/)
  expect([...book.kv.values()].join()).not.toContain(secret)

  expect((await book.post('/door', { name, secret: other.secret })).status).toBe(403)
  expect((await book.post('/door', { name: handshake, secret })).status).toBe(403)
  expect((await book.post('/door', { name })).status).toBe(403)
  const theirs = (await book.post('/door', other)).body.door
  expect(theirs).not.toBe(handshake)
})
