// A certificate request for one name, as Let's Encrypt takes it: PKCS #10 in DER, for a P-256
// key, naming the host in its subject and its one subjectAltName, signed with ECDSA SHA-256.
// Built here by hand, on WebCrypto: the platform signs and exports the key, and the few ASN.1
// shapes a request needs are written out below.
import { assert } from '../shared/assert'

const oid_common_name = [0x06, 0x03, 0x55, 0x04, 0x03]
const oid_extension_request = [0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x09, 0x0e]
const oid_subject_alt_name = [0x06, 0x03, 0x55, 0x1d, 0x11]
const oid_ecdsa_sha256 = [0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02]
const name_pattern = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/

export async function csr_create(name: string, key: CryptoKeyPair): Promise<Uint8Array> {
  assert(name_pattern.test(name) && name.length <= 253, 'a request names one plain host')
  assert(key.privateKey.algorithm.name === 'ECDSA', 'the key is an ECDSA key')
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', key.publicKey))
  const host = new TextEncoder().encode(name)
  const subject = seq(set(seq(bytes(oid_common_name), tlv(0x0c, host))))
  const alt_names = seq(tlv(0x82, host))
  const extension = seq(bytes(oid_subject_alt_name), tlv(0x04, alt_names))
  const attribute = seq(bytes(oid_extension_request), set(seq(extension)))
  const info = seq(tlv(0x02, [0x00]), subject, spki, tlv(0xa0, attribute))
  const signed = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key.privateKey,
    info as Uint8Array<ArrayBuffer>,
  )
  const signature = ecdsa_der(new Uint8Array(signed))
  const request = seq(info, seq(bytes(oid_ecdsa_sha256)), tlv(0x03, concat([[0x00], signature])))
  assert(request[0] === 0x30, 'a request is one sequence')
  return request
}

// WebCrypto signs ECDSA as r and s side by side; X.509 wants SEQUENCE { INTEGER r, INTEGER s }.
export function ecdsa_der(raw: Uint8Array): Uint8Array {
  assert(raw.length === 64, 'a P-256 signature is two 32-byte numbers')
  const integer = (half: Uint8Array) => {
    let start = 0
    while (start < half.length - 1 && half[start] === 0) start++
    const trimmed = half.subarray(start)
    return tlv(0x02, (trimmed[0]! & 0x80) === 0 ? trimmed : concat([[0x00], trimmed]))
  }
  const der = seq(integer(raw.subarray(0, 32)), integer(raw.subarray(32)))
  assert(der.length <= 72, 'a DER P-256 signature is at most 72 bytes')
  return der
}

function tlv(tag: number, value: ArrayLike<number>): Uint8Array {
  assert(tag >= 0 && tag <= 0xff, 'a tag is one byte')
  const length = value.length
  assert(length < 0x10000, 'nothing in a request is 64 KiB long')
  const head =
    length < 0x80 ? [length] : length < 0x100 ? [0x81, length] : [0x82, length >> 8, length & 0xff]
  return concat([[tag], head, value])
}

const seq = (...parts: Uint8Array[]) => tlv(0x30, concat(parts))
const set = (...parts: Uint8Array[]) => tlv(0x31, concat(parts))
const bytes = (values: number[]) => new Uint8Array(values)

function concat(parts: ArrayLike<number>[]): Uint8Array {
  assert(parts.length > 0, 'something is joined')
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  assert(at === total, 'every part was copied')
  return out
}
