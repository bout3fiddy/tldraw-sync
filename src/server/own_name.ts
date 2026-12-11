// This computer's identity and handshake address under tldraw-sync.com, from the names service
// (src/names/worker.ts). The name and secret are kept in `https.name` beside the boards, readable
// only by this user, and its handshake address in `https.door`. Without `https.name` the board
// asks the names service for nothing. File names stay for compatibility with existing installs.
import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'

export const names_service = 'https://names.tldraw-sync.com'
export const https_name_file = 'https.name'
// The file name stays: older installs read it from the data directory.
export const handshake_file = 'https.door'

const name_pattern = /^[a-z2-9]{12}\.tldraw-sync\.com$/
const handshake_pattern = /^[a-km-np-z2-9]{26}\.tldraw-sync\.com$/
const secret_pattern = /^[0-9a-f]{64}$/
const identity_bytes_max = 1024

export type Identity = { readonly name: string; readonly secret: string }

export type FileRead =
  | { kind: 'missing' }
  | { kind: 'read'; text: string }
  | { kind: 'refused'; reason: string }

function refused(reason: string): { kind: 'refused'; reason: string } {
  assert(reason.length > 0, 'a refusal says why')
  assert(reason.length < 400, 'a refusal is one line')
  return { kind: 'refused', reason }
}

// A private file (this computer's name and secret, or its handshake address) is used only if it is
// this user's and nobody else can read it, checked on the open descriptor, not on a path checked
// before it was opened.
export function private_read(file: string, label: string, bytes_max: number): FileRead {
  assert(path.isAbsolute(file), 'a private file is read by its full path')
  assert(bytes_max > 0 && bytes_max <= 64 * 1024, 'a private file is small')
  const flags = fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  let fd: number

  try {
    fd = fs.openSync(file, flags)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' }

    return refused(`${label} cannot be opened`)
  }

  try {
    const stat = fs.fstatSync(fd)

    if (!stat.isFile() || stat.nlink !== 1) return refused(`${label} is not a plain file`)
    if (stat.uid !== process.getuid?.()) return refused(`${label} is not this user's`)
    if ((stat.mode & 0o077) !== 0) return refused(`${label} is readable by others`)
    if (stat.size > bytes_max) return refused(`${label} is too large`)

    const bytes = Buffer.alloc(stat.size)
    const count = fs.readSync(fd, bytes, 0, bytes.length, 0)

    if (count !== bytes.length) return refused(`${label} was cut short`)

    return { kind: 'read', text: bytes.toString('utf8') }
  } finally {
    fs.closeSync(fd)
  }
}

// Replace a private file whole: written beside it with only this user able to read it, then
// renamed over it, so a crash leaves the old one or the new one.
export function private_write(file: string, text: string): void {
  assert(path.isAbsolute(file), 'a private file is written by its full path')
  assert(text.length > 0 && text.length <= 64 * 1024, 'a private file is small and not empty')
  const temporary = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' })
  fs.renameSync(temporary, file)
}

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

// This computer's handshake server (src/relay/worker.ts), asked of the names service once and kept
// beside the identity. Null until the computer has an identity, and while the names service cannot
// be reached.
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
