// The Mac's own https name. Browsers give a page the microphone and paste only over https, and
// https needs a certificate for a name. When the data directory holds one, `https.crt` (the
// chain) and `https.key` (its private key), for a name that points at this Mac on the home
// network, the board also listens with https on its own port, beside plain http, which stays.
// Nothing here fetches or renews the certificate: a board started with an expired, broken or
// unsafe pair serves plain http alone and says why.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { assert } from '../shared/assert'

export const https_certificate_file = 'https.crt'
export const https_key_file = 'https.key'

// The https port sits a fixed step above the board's own: 50041 listens with https on 50443.
export const https_port_offset = 402

// Whether this computer opens its own https port and keeps a Let's Encrypt certificate.
// TLDRAW_SYNC_OWN_HTTPS=0 turns both off so devices at home use peer to peer through the
// handshake server, like away devices.
export function own_https_enabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  assert(typeof env === 'object' && env !== null, 'the environment is a map')
  const value = env.TLDRAW_SYNC_OWN_HTTPS
  assert(value === undefined || typeof value === 'string', 'an environment entry is text')
  return value !== '0'
}

const certificate_bytes_max = 64 * 1024
const key_bytes_max = 16 * 1024
const name_pattern = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/
const name_bytes_max = 253

export type OwnHttps = {
  readonly name: string
  readonly cert: string
  readonly key: string
  readonly expires_ms: number
}

export type OwnHttpsRead =
  | { kind: 'none' }
  | { kind: 'ready'; https: OwnHttps }
  | { kind: 'refused'; reason: string }

export function https_port(port: number): number {
  assert(Number.isInteger(port) && port > 0 && port < 65536, 'the board listens on a real port')
  const secure = port + https_port_offset
  assert(secure < 65536, 'the https port fits sixteen bits')
  return secure
}

// The https address a page of this board has, for the QR and nothing else.
export function own_origin(https: OwnHttps, port: number): string {
  assert(name_pattern.test(https.name), 'a certificate names one plain host')
  assert(https.expires_ms > 0, 'a certificate in use has an end')
  return `https://${https.name}:${https_port(port)}`
}

export function own_https_read(directory: string, now_ms: number): OwnHttpsRead {
  assert(path.isAbsolute(directory), 'the data directory is an absolute path')
  assert(Number.isFinite(now_ms) && now_ms > 0, 'now is a real time')
  const certificate = certificate_read(path.join(directory, https_certificate_file))
  const key = key_read(path.join(directory, https_key_file))

  if (certificate.kind === 'missing' && key.kind === 'missing') return { kind: 'none' }
  if (certificate.kind === 'refused') return certificate
  if (key.kind === 'refused') return key
  if (certificate.kind === 'missing') {
    return refused(`${https_key_file} has no ${https_certificate_file}`)
  }
  if (key.kind === 'missing') return refused(`${https_certificate_file} has no ${https_key_file}`)

  return own_https_check(certificate.text, key.text, now_ms)
}

// Whether a certificate and key are one usable pair for one name, now.
export function own_https_check(cert: string, key: string, now_ms: number): OwnHttpsRead {
  assert(cert.length <= certificate_bytes_max, 'a certificate was read with a bound')
  assert(key.length <= key_bytes_max, 'a key was read with a bound')
  let x509: crypto.X509Certificate
  let private_key: crypto.KeyObject

  try {
    x509 = new crypto.X509Certificate(cert)
  } catch {
    return refused(`${https_certificate_file} is not a certificate`)
  }

  try {
    private_key = crypto.createPrivateKey(key)
  } catch {
    return refused(`${https_key_file} is not a private key`)
  }

  if (!x509.checkPrivateKey(private_key)) {
    return refused(`${https_key_file} is not the key of ${https_certificate_file}`)
  }

  const names = (x509.subjectAltName ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.startsWith('DNS:'))
    .map((entry) => entry.slice('DNS:'.length).toLowerCase())
  const name = names[0]

  if (name === undefined) return refused(`${https_certificate_file} names no host`)

  // One name for one Mac: a wildcard would let one Mac answer for every other.
  if (name.length > name_bytes_max || !name_pattern.test(name)) {
    return refused(`${https_certificate_file} names ${name}, not one plain host`)
  }

  const starts_ms = Date.parse(x509.validFrom)
  const expires_ms = Date.parse(x509.validTo)
  assert(Number.isFinite(starts_ms) && Number.isFinite(expires_ms), 'a certificate has dates')

  if (now_ms < starts_ms) return refused(`${https_certificate_file} is not valid yet`)
  if (now_ms >= expires_ms) return refused(`${https_certificate_file} expired ${x509.validTo}`)

  return { kind: 'ready', https: { name, cert, key, expires_ms } }
}

export type FileRead =
  | { kind: 'missing' }
  | { kind: 'read'; text: string }
  | { kind: 'refused'; reason: string }

function refused(reason: string): { kind: 'refused'; reason: string } {
  assert(reason.length > 0, 'a refusal says why')
  assert(reason.length < 400, 'a refusal is one line')
  return { kind: 'refused', reason }
}

function certificate_read(file: string): FileRead {
  assert(path.isAbsolute(file), 'a certificate is read by its full path')
  assert(path.basename(file) === https_certificate_file, 'only the https certificate is read here')
  const stat = fs.lstatSync(file, { throwIfNoEntry: false })

  if (!stat) return { kind: 'missing' }
  if (!stat.isFile()) return refused(`${https_certificate_file} is not a plain file`)
  if (stat.size > certificate_bytes_max) return refused(`${https_certificate_file} is too large`)

  return { kind: 'read', text: fs.readFileSync(file, 'utf8') }
}

function key_read(file: string): FileRead {
  assert(path.isAbsolute(file), 'a key is read by its full path')
  assert(path.basename(file) === https_key_file, 'only the https key is read here')
  return private_read(file, https_key_file, key_bytes_max)
}

// A private file (the certificate's key, the Mac's name and secret, its Let's Encrypt account)
// is used only if it is this user's and nobody else can read it, checked on the open
// descriptor, not on a path checked before it was opened.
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

// The certificate and its key together, the key first. A board reading between the two finds
// a pair that does not match and refuses it: never a wrong pair, only none for a moment.
export function own_https_write(directory: string, cert: string, key: string): void {
  assert(path.isAbsolute(directory), 'the data directory is an absolute path')
  assert(cert.includes('-----BEGIN CERTIFICATE-----'), 'a certificate chain is PEM')
  private_write(path.join(directory, https_key_file), key)
  const file = path.join(directory, https_certificate_file)
  const temporary = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temporary, cert, { mode: 0o644, flag: 'wx' })
  fs.renameSync(temporary, file)
}
