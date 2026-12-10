// The Mac's own name under tldraw-sync.com, from the phone book (src/names/worker.ts). The name
// and the secret that owns it are kept in `https.name` beside the boards, readable only by this
// user; with them the Mac points its name at its address on the home network and proves the
// name to Let's Encrypt. Without that file the board asks the phone book for nothing.
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import { assert } from '../shared/assert'
import { private_read, private_write } from './own_https'

export const names_service = 'https://names.tldraw-sync.com'
export const https_name_file = 'https.name'
export const https_account_file = 'https.account'
// The file name stays: older installs read it from the data directory.
export const handshake_file = 'https.door'

const name_pattern = /^[a-z2-9]{12}\.tldraw-sync\.com$/
const handshake_pattern = /^[a-km-np-z2-9]{26}\.tldraw-sync\.com$/
const secret_pattern = /^[0-9a-f]{64}$/
const identity_bytes_max = 1024

export type Identity = { readonly name: string; readonly secret: string }

export function identity_read(directory: string): Identity | { refused: string } | null {
  assert(path.isAbsolute(directory), 'the data directory is an absolute path')
  const file = path.join(directory, https_name_file)
  const read = private_read(file, https_name_file, identity_bytes_max)

  if (read.kind === 'missing') return null
  if (read.kind === 'refused') return { refused: read.reason }
  assert(read.text.length <= identity_bytes_max, 'a name file was read with a bound')

  const parsed = JSON.parse(read.text) as Partial<Identity>
  if (typeof parsed.name !== 'string' || !name_pattern.test(parsed.name)) {
    return { refused: `${https_name_file} names no name of ours` }
  }
  if (typeof parsed.secret !== 'string' || !secret_pattern.test(parsed.secret)) {
    return { refused: `${https_name_file} holds no secret` }
  }
  return { name: parsed.name, secret: parsed.secret }
}

export function identity_write(directory: string, identity: Identity): void {
  assert(name_pattern.test(identity.name), 'only a name from the phone book is kept')
  assert(secret_pattern.test(identity.secret), 'a secret is 32 bytes of hex')
  private_write(path.join(directory, https_name_file), `${JSON.stringify(identity)}\n`)
}

export type Names = {
  claim(): Promise<Identity>
  address(identity: Identity, address: string): Promise<void>
  challenge(identity: Identity, value: string | null): Promise<void>
  handshake(identity: Identity): Promise<string>
}

export function names_client(base = names_service, request = fetch): Names {
  assert(/^https?:\/\//.test(base), 'the phone book is a web address')
  assert(typeof request === 'function', 'the phone book is reached by a request')
  const post = async (route: string, body: object) => {
    const response = await request(`${base}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const answer = (await response.json().catch(() => ({}))) as Record<string, unknown>
    if (!response.ok) throw new Error(`names ${route}: ${response.status} ${answer.error ?? ''}`)
    return answer
  }

  return {
    async claim() {
      const answer = await post('/claim', {})
      const identity = { name: String(answer.name), secret: String(answer.secret) }
      if (!name_pattern.test(identity.name) || !secret_pattern.test(identity.secret)) {
        throw new Error('names /claim: an answer that is not a name')
      }
      assert(name_pattern.test(identity.name), 'a claimed name is one of ours')
      assert(identity.secret !== identity.name, 'the secret is not the name')
      return identity
    },
    async address(identity, address) {
      assert(name_pattern.test(identity.name), 'only our own name is pointed')
      assert(/^\d{1,3}(\.\d{1,3}){3}$/.test(address), 'a name points at an IPv4 address')
      await post('/address', { ...identity, address })
    },
    async challenge(identity, value) {
      assert(name_pattern.test(identity.name), 'only our own name is proved')
      assert(value === null || /^[A-Za-z0-9_-]{43}$/.test(value), 'a challenge is a digest')
      await post(value === null ? '/challenge/clear' : '/challenge', { ...identity, value })
    },
    async handshake(identity) {
      assert(name_pattern.test(identity.name), 'a handshake server is asked for by our own name')
      // The phone book is asked at /door and answers in a door field: its deployed form.
      const handshake = String((await post('/door', identity)).door)
      if (!handshake_pattern.test(handshake)) {
        throw new Error('names /door: an answer that is not a handshake name')
      }
      assert(handshake !== identity.name, 'the handshake server is not the name')
      return handshake
    },
  }
}

// This Mac's handshake server (src/relay/worker.ts), asked of the phone book once and kept beside
// the name. Null until the Mac has a name, and while the phone book cannot be reached.
export async function handshake_ensure(directory: string, names: Names): Promise<string | null> {
  assert(path.isAbsolute(directory), 'the data directory is an absolute path')
  const file = path.join(directory, handshake_file)
  const read = private_read(file, handshake_file, identity_bytes_max)

  if (read.kind === 'read' && handshake_pattern.test(read.text.trim())) return read.text.trim()

  const identity = identity_read(directory)
  if (identity === null || 'refused' in identity) return null

  const handshake = await names.handshake(identity)
  assert(handshake !== identity.name, 'a handshake server is never the name')
  private_write(file, `${handshake}\n`)
  const kept = private_read(file, handshake_file, identity_bytes_max).kind === 'read'
  assert(kept, 'the handshake server is kept')
  assert(handshake_pattern.test(handshake), 'only a handshake server of ours is kept')
  return handshake
}

// This Mac's address on the home network: the first private IPv4 address of an interface that
// is up, the built-in ones first. A tailnet's (100.64/10) is left out: an iPad at home without
// Tailscale could not reach it.
export function home_address(interfaces = networkInterfaces()): string | null {
  assert(typeof interfaces === 'object' && interfaces !== null, 'interfaces are a map')
  const names = Object.keys(interfaces).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
  const home = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/
  const found = names
    .flatMap((name) => interfaces[name] ?? [])
    .find((entry) => entry.family === 'IPv4' && !entry.internal && home.test(entry.address))
  assert(found === undefined || !found.internal, 'a home address is not loopback')
  return found?.address ?? null
}

const rank = (name: string) =>
  name === 'en0' ? 0 : name === 'en1' ? 1 : /^en\d/.test(name) ? 2 : 3
