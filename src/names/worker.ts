// names.tldraw-sync.com: computer identity and handshake address registry. A computer claims an
// identity and secret, then asks for its handshake server address under tldraw-sync.com (reached
// by the wildcard record, with no per-computer DNS or certificate). Deploy with
// names/wrangler.jsonc.
import { assert } from '../shared/assert'

export type Kv = {
  get(key: string): Promise<string | null>
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>
}

export type Env = { NAMES: Kv; ZONE_NAME: string }

type Entry = { secret_sha256: string; created_ms: number }

const label_alphabet = 'abcdefghijkmnpqrstuvwxyz23456789'
const label_length = 12
// 26 characters of 32: 130 bits, never guessed. Longer than a name, so never one.
const handshake_length = 26
const secret_pattern = /^[0-9a-f]{64}$/
const label_pattern = /^[a-z2-9]{12}$/
export const handshake_pattern = /^[a-km-np-z2-9]{26}$/
const body_bytes_max = 1024
const claims_per_hour_max = 10

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return names_handle(request, env, Date.now())
  },
}

export async function names_handle(request: Request, env: Env, now_ms: number) {
  assert(env.ZONE_NAME.length > 0, 'the phone book knows its zone')
  const url = new URL(request.url)

  if (request.method !== 'POST') return answer(405, { error: 'post_only' })
  if (Number(request.headers.get('content-length') ?? body_bytes_max + 1) > body_bytes_max) {
    return answer(413, { error: 'too_large' })
  }

  const body = await request.json().catch(() => null)
  if (body === null || typeof body !== 'object') return answer(400, { error: 'not_json' })

  if (url.pathname === '/claim') return claim(request, env, now_ms)

  const owned = await owner(env, body as Record<string, unknown>)
  if (owned === null) return answer(403, { error: 'not_yours' })

  // The path, the answer's door field, the error words and the door: and door_of: keys keep their
  // names: installed builds call them and the phone book's KV holds them.
  if (url.pathname === '/door') return handshake(env, owned, (body as any).secret)

  return answer(404, { error: 'no_such_door' })
}

async function claim(request: Request, env: Env, now_ms: number): Promise<Response> {
  assert(now_ms > 0, 'a claim happens at a real time')
  const ip = claimant(request.headers.get('cf-connecting-ip') ?? 'unknown')
  const hour = Math.floor(now_ms / 3_600_000)
  const counter = `claims:${ip}:${hour}`
  const count = Number((await env.NAMES.get(counter)) ?? 0)
  if (count >= claims_per_hour_max) return answer(429, { error: 'too_many_claims' })
  await env.NAMES.put(counter, String(count + 1), { expirationTtl: 7200 })

  for (let tries = 0; tries < 4; tries++) {
    const label = random_label(label_length)
    if ((await env.NAMES.get(`name:${label}`)) !== null) continue

    const secret = hex(crypto.getRandomValues(new Uint8Array(32)))
    const entry: Entry = { secret_sha256: await sha256_hex(secret), created_ms: now_ms }
    await env.NAMES.put(`name:${label}`, JSON.stringify(entry))
    return answer(200, { name: `${label}.${env.ZONE_NAME}`, secret })
  }

  return answer(503, { error: 'no_free_name' })
}

// Who is claiming, as far as the limit counts: one IPv4 address, or a whole IPv6 /64, as anyone
// given one /64 may send from any of its addresses.
export function claimant(ip: string): string {
  if (!ip.includes(':')) return ip

  const [head = '', tail] = ip.toLowerCase().split('::')
  const left = head === '' ? [] : head.split(':')
  const right = tail === undefined || tail === '' ? [] : tail.split(':')
  const zeros: string[] = Array(Math.max(8 - left.length - right.length, 0)).fill('0')
  const groups = [...left, ...zeros, ...right].slice(0, 4)
  const network = groups.map((group) => (parseInt(group, 16) || 0).toString(16)).join(':')
  assert(groups.length <= 4, 'a /64 is four groups')
  return `${network}::/64`
}

// The host a request may change: the one whose secret it carries.
async function owner(env: Env, body: Record<string, unknown>): Promise<string | null> {
  const { name, secret } = body
  if (typeof name !== 'string' || typeof secret !== 'string') return null
  if (!secret_pattern.test(secret) || !name.endsWith(`.${env.ZONE_NAME}`)) return null

  const label = name.slice(0, -(env.ZONE_NAME.length + 1))
  if (!label_pattern.test(label)) return null

  const stored = await env.NAMES.get(`name:${label}`)
  if (stored === null) return null

  const entry = JSON.parse(stored) as Entry
  return entry.secret_sha256 === (await sha256_hex(secret)) ? name : null
}

// The computer's handshake server (src/relay/worker.ts): an address of its own that no DNS record
// or certificate lists, reached by the wildcard record. It is asked for with the name's secret and
// kept with that secret's digest, which the handshake server checks when the computer calls it.
// The same name always gets the same handshake server, so a computer that lost its note of it
// finds it again.
async function handshake(env: Env, name: string, secret: string): Promise<Response> {
  assert(secret_pattern.test(secret), "a handshake server is asked for with the name's secret")
  const label = name.slice(0, -(env.ZONE_NAME.length + 1))
  const kept = await env.NAMES.get(`door_of:${label}`)

  if (kept !== null && handshake_pattern.test(kept)) {
    return answer(200, { door: `${kept}.${env.ZONE_NAME}` })
  }

  for (let tries = 0; tries < 4; tries++) {
    const handshake_label = random_label(handshake_length)
    if ((await env.NAMES.get(`door:${handshake_label}`)) !== null) continue

    const entry = { secret_sha256: await sha256_hex(secret), name }
    await env.NAMES.put(`door:${handshake_label}`, JSON.stringify(entry))
    await env.NAMES.put(`door_of:${label}`, handshake_label)
    assert(handshake_pattern.test(handshake_label), 'a handshake label is long and plain')
    return answer(200, { door: `${handshake_label}.${env.ZONE_NAME}` })
  }

  return answer(503, { error: 'no_free_door' })
}

function random_label(length: number): string {
  assert(256 % label_alphabet.length === 0, 'each character is as likely as any other')
  const bytes = crypto.getRandomValues(new Uint8Array(length))
  const label = [...bytes].map((byte) => label_alphabet[byte % label_alphabet.length]).join('')
  assert(label.length === length, 'a label is as long as asked')
  return label
}

function answer(status: number, body: object): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  })
}

async function sha256_hex(text: string): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))))
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}
