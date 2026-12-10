// Let's Encrypt, spoken directly (RFC 8555), for one name proved by DNS: an account key of the
// Mac's own, one order, one dns-01 challenge that the caller puts in the phone book, and the
// certificate with a new P-256 key. Every request is signed with WebCrypto; nothing else is
// needed. The waits are the caller's, so a test can run them at once.
import { assert } from '../shared/assert'
import { csr_create } from './csr'

export const acme_production = 'https://acme-v02.api.letsencrypt.org/directory'
export const acme_staging = 'https://acme-staging-v02.api.letsencrypt.org/directory'

const ecdsa = { name: 'ECDSA', namedCurve: 'P-256' } as const
const polls_max = 60
const poll_ms = 2000

// The TXT record a challenge asks for: put in place, seen by the world's DNS, taken away.
export type AcmeDns = {
  set(value: string): Promise<void>
  seen(value: string): Promise<boolean>
  clear(): Promise<void>
}

export type AcmeIssue = {
  readonly directory: string
  readonly account: CryptoKey
  readonly name: string
  readonly dns: AcmeDns
  readonly wait: (ms: number) => Promise<void>
}

export class AcmeError extends Error {}

export async function acme_account_create(): Promise<CryptoKey> {
  const pair = await crypto.subtle.generateKey(ecdsa, true, ['sign', 'verify'])
  assert(pair.privateKey.extractable, 'an account key can be kept')
  assert(pair.privateKey.algorithm.name === 'ECDSA', 'an account key signs ES256')
  return pair.privateKey
}

// A certificate chain and its private key, both PEM.
export async function acme_issue(issue: AcmeIssue): Promise<{ chain: string; key: string }> {
  assert(issue.account.type === 'private', 'requests are signed with a private key')
  assert(/^https:\/\//.test(issue.directory), 'the directory is an https address')
  const session = await AcmeSession.open(issue.directory, issue.account)
  const ordered = await session.post(session.urls.newOrder, {
    identifiers: [{ type: 'dns', value: issue.name }],
  })
  const order_url = ordered.response.headers.get('location')
  if (!order_url) throw new AcmeError('the order has no address')

  try {
    for (const url of ordered.body.authorizations as string[]) {
      await authorize(session, url, issue)
    }
  } finally {
    await issue.dns.clear().catch(() => {})
  }

  const key = await crypto.subtle.generateKey(ecdsa, true, ['sign', 'verify'])
  const csr = await csr_create(issue.name, key)
  await session.post(ordered.body.finalize as string, { csr: base64url(csr) })
  const order = await poll(session, order_url, issue.wait, 'valid', ['processing', 'ready'])
  const chain = await session.post(order.certificate as string, null, 'text')
  assert(typeof chain.body === 'string', 'a certificate chain is text')
  if (!chain.body.includes('-----BEGIN CERTIFICATE-----')) throw new AcmeError('no certificate')

  return { chain: chain.body, key: await private_pem(key.privateKey) }
}

async function authorize(session: AcmeSession, url: string, issue: AcmeIssue): Promise<void> {
  assert(typeof url === 'string', 'an authorization has an address')
  const { body } = await session.post(url, null)
  if (body.status === 'valid') return

  const challenge = (body.challenges as { type: string; url: string; token: string }[]).find(
    (each) => each.type === 'dns-01',
  )
  if (!challenge) throw new AcmeError('no dns-01 challenge offered')

  const digest = await sha256(`${challenge.token}.${session.thumbprint}`)
  const value = base64url(digest)
  assert(value.length === 43, 'a dns-01 value is a SHA-256 digest in base64url')
  await issue.dns.set(value)

  // Let's Encrypt asks the zone's own servers; ask until the record is there, then tell it.
  for (let tries = 0; !(await issue.dns.seen(value)); tries++) {
    if (tries >= polls_max) throw new AcmeError('the challenge never reached the DNS')
    await issue.wait(poll_ms)
  }

  await session.post(challenge.url, {})
  await poll(session, url, issue.wait, 'valid', ['pending', 'processing'])
}

async function poll(
  session: AcmeSession,
  url: string,
  wait: (ms: number) => Promise<void>,
  goal: string,
  waiting: string[],
): Promise<Record<string, unknown>> {
  assert(!waiting.includes(goal), 'the goal is not a state to wait in')
  assert(/^https?:\/\//.test(url), 'a polled resource is a web address')

  for (let tries = 0; tries < polls_max; tries++) {
    const { body } = await session.post(url, null)
    if (body.status === goal) return body
    if (!waiting.includes(body.status as string)) {
      throw new AcmeError(`${url} is ${body.status}: ${JSON.stringify(body).slice(0, 400)}`)
    }
    await wait(poll_ms)
  }

  throw new AcmeError(`${url} never became ${goal}`)
}

type Posted = { response: Response; body: any }

class AcmeSession {
  private nonce = ''
  private kid: string | null = null

  private constructor(
    readonly urls: { newNonce: string; newAccount: string; newOrder: string },
    private readonly key: CryptoKey,
    private readonly jwk: { kty: string; crv: string; x: string; y: string },
    readonly thumbprint: string,
  ) {}

  static async open(directory: string, key: CryptoKey): Promise<AcmeSession> {
    const urls = await (await fetch(directory)).json()
    assert(typeof urls.newOrder === 'string', 'the directory names its endpoints')
    const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', key)
    assert(kty === 'EC' && crv === 'P-256', 'the account key is P-256')
    assert(typeof x === 'string' && typeof y === 'string', 'a P-256 key has both coordinates')
    const jwk = { kty, crv, x, y }
    // RFC 7638: the members in this order, with no space.
    const canonical = `{"crv":"${crv}","kty":"${kty}","x":"${x}","y":"${y}"}`
    const session = new AcmeSession(urls, key, jwk, base64url(await sha256(canonical)))
    const account = await session.post(urls.newAccount, { termsOfServiceAgreed: true })
    session.kid = account.response.headers.get('location')
    if (!session.kid) throw new AcmeError('the account has no address')
    return session
  }

  // A signed POST, or a POST-as-GET when there is no payload.
  async post(url: string, payload: object | null, read: 'json' | 'text' = 'json'): Promise<Posted> {
    assert(/^https?:\/\//.test(url), 'a request goes to a web address')
    assert(payload === null || typeof payload === 'object', 'a payload is an object or nothing')

    for (let attempt = 0; ; attempt++) {
      if (this.nonce === '') await this.nonce_fetch()
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/jose+json' },
        body: JSON.stringify(await this.sign(url, payload)),
      })
      this.nonce = response.headers.get('replay-nonce') ?? ''

      if (response.ok) {
        return { response, body: read === 'text' ? await response.text() : await response.json() }
      }

      const problem = await response.json().catch(() => ({}))
      if (problem.type === 'urn:ietf:params:acme:error:badNonce' && attempt === 0) continue
      throw new AcmeError(`${response.status} ${problem.type ?? ''}: ${problem.detail ?? ''}`)
    }
  }

  private async nonce_fetch(): Promise<void> {
    assert(/^https?:\/\//.test(this.urls.newNonce), 'nonces come from a web address')
    const response = await fetch(this.urls.newNonce, { method: 'HEAD' })
    this.nonce = response.headers.get('replay-nonce') ?? ''
    if (this.nonce === '') throw new AcmeError('no nonce')
    assert(this.nonce.length > 0, 'a fresh nonce is held')
  }

  private async sign(url: string, payload: object | null) {
    assert(this.nonce !== '', 'every request carries a fresh nonce')
    const head = this.kid ? { kid: this.kid } : { jwk: this.jwk }
    const protect = base64url(JSON.stringify({ alg: 'ES256', nonce: this.nonce, url, ...head }))
    const body = payload === null ? '' : base64url(JSON.stringify(payload))
    const signed = await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      this.key,
      new TextEncoder().encode(`${protect}.${body}`),
    )
    assert(signed.byteLength === 64, 'an ES256 signature is two 32-byte numbers')
    return { protected: protect, payload: body, signature: base64url(new Uint8Array(signed)) }
  }
}

export function base64url(data: string | Uint8Array): string {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
  const text = Buffer.from(bytes).toString('base64url')
  assert(!/[+/=]/.test(text), 'base64url has no padding or plus or slash')
  assert(text.length === Math.ceil((bytes.length * 4) / 3), 'four characters for three bytes')
  return text
}

async function sha256(text: string): Promise<Uint8Array> {
  assert(text.length > 0, 'something is hashed')
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  assert(digest.byteLength === 32, 'SHA-256 is 32 bytes')
  return new Uint8Array(digest)
}

export async function private_pem(key: CryptoKey): Promise<string> {
  assert(key.type === 'private' && key.extractable, 'only a keepable private key is written')
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', key)).toString('base64')
  const lines = der.match(/.{1,64}/g)!
  assert(lines.length > 1, 'a P-256 key in PKCS #8 spans more than one line')
  return `-----BEGIN PRIVATE KEY-----\n${lines.join('\n')}\n-----END PRIVATE KEY-----\n`
}

export async function private_import(pem: string): Promise<CryptoKey> {
  const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '')
  assert(body.length > 0 && body.length < 4096, 'a private key is a short block')
  const key = await crypto.subtle.importKey('pkcs8', Buffer.from(body, 'base64'), ecdsa, true, [
    'sign',
  ])
  assert(key.type === 'private', 'an account key is private')
  return key
}
