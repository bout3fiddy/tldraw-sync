// Keeps the Mac's own https working while the board runs, once `tldraw-sync install` has given
// it a name: the name points at the Mac's address on the home network, moved when that changes,
// and its certificate is renewed from Let's Encrypt three weeks before it ends. Each new
// certificate reopens the board's https handshake. A certificate put in place by hand, with no name
// from the phone book beside it, is left alone.
import path from 'node:path'
import { assert, AssertionError } from '../shared/assert'
import { acme_account_create, acme_issue, private_import, private_pem } from './acme'
import {
  own_https_read,
  own_https_write,
  private_read,
  private_write,
  type OwnHttps,
} from './own_https'
import { https_account_file, identity_read, type Identity, type Names } from './own_name'

// A look is a few small file reads; a new name gets its certificate within seconds of one.
export const keeper_tick_ms = 10_000
const renew_before_ms = 21 * 24 * 3_600_000
const retry_after_ms = 3_600_000
const account_bytes_max = 4096

export type KeeperDeps = {
  readonly directory: string
  readonly names: Names
  readonly acme_directory: string
  readonly home_address: () => string | null
  readonly seen: (record: string, value: string) => Promise<boolean>
  readonly now_ms: () => number
  readonly wait: (ms: number) => Promise<void>
  readonly open: (https: OwnHttps) => void
  readonly log: (line: string) => void
}

export class HttpsKeeper {
  private pushed: string | null = null
  private retry_at_ms = 0
  private running = false

  constructor(
    private readonly deps: KeeperDeps,
    private opened: string | null,
  ) {
    assert(path.isAbsolute(deps.directory), 'the data directory is an absolute path')
  }

  // One look: never two at once, and a failure waits for the next.
  async tick(): Promise<void> {
    assert(this.retry_at_ms >= 0, 'a retry time is a time')
    if (this.running) return
    this.running = true

    try {
      await this.keep()
    } catch (error) {
      if (error instanceof AssertionError) throw error
      this.deps.log(`https: ${(error as Error).message}`)
    } finally {
      this.running = false
    }
    assert(!this.running, 'a look always ends')
  }

  private async keep(): Promise<void> {
    const identity = identity_read(this.deps.directory)
    if (identity === null) return
    if ('refused' in identity) return this.deps.log(`https: ${identity.refused}`)

    await this.point(identity)

    const now = this.deps.now_ms()
    assert(now > 0, 'the keeper looks at a real time')
    const read = own_https_read(this.deps.directory, now)
    const current =
      read.kind === 'ready' &&
      read.https.name === identity.name &&
      read.https.expires_ms - now > renew_before_ms

    if (current) return this.open(read.https)
    if (now < this.retry_at_ms) return

    this.retry_at_ms = now + retry_after_ms
    this.deps.log(`https: asking Let's Encrypt for ${identity.name}`)
    const issued = await acme_issue({
      directory: this.deps.acme_directory,
      account: await this.account(),
      name: identity.name,
      wait: this.deps.wait,
      dns: {
        set: (value) => this.deps.names.challenge(identity, value),
        seen: (value) => this.deps.seen(`_acme-challenge.${identity.name}`, value),
        clear: () => this.deps.names.challenge(identity, null),
      },
    })
    own_https_write(this.deps.directory, issued.chain, issued.key)
    const fresh = own_https_read(this.deps.directory, this.deps.now_ms())
    assert(fresh.kind === 'ready' && fresh.https.name === identity.name, 'the new pair is ours')
    this.retry_at_ms = 0
    const until = new Date(fresh.https.expires_ms).toISOString()
    this.deps.log(`https: certificate for ${identity.name} until ${until}`)
    this.open(fresh.https)
  }

  // The name follows the Mac: told once at start, and again whenever the address moves.
  private async point(identity: Identity): Promise<void> {
    assert(identity.name.endsWith('.tldraw-sync.com'), 'only our own name is pointed')
    const address = this.deps.home_address()
    if (address === null || address === this.pushed) return

    await this.deps.names.address(identity, address)
    this.pushed = address
    assert(this.pushed === address, 'the address told is the address kept')
    this.deps.log(`https: ${identity.name} points at ${address}`)
  }

  private open(https: OwnHttps): void {
    assert(https.cert.length > 0, 'a handshake server opens with a certificate')
    assert(https.key.length > 0, 'a handshake server opens with its key')
    if (this.opened === https.cert) return

    this.deps.open(https)
    this.opened = https.cert
  }

  private async account(): Promise<CryptoKey> {
    const file = path.join(this.deps.directory, https_account_file)
    assert(path.isAbsolute(file), 'the account is kept in the data directory')
    const read = private_read(file, https_account_file, account_bytes_max)
    if (read.kind === 'read') return private_import(read.text)
    if (read.kind === 'refused') throw new Error(read.reason)

    const account = await acme_account_create()
    private_write(file, await private_pem(account))
    assert(account.type === 'private', 'a new account is a private key')
    return account
  }
}

// Whether the world's DNS already answers a TXT record with this value: asked of Cloudflare's
// resolver, which serves tldraw-sync.com's own records.
export async function dns_seen(record: string, value: string): Promise<boolean> {
  assert(record.startsWith('_acme-challenge.'), 'only a challenge record is looked up')
  assert(value.length === 43, 'a challenge value is a digest')
  const url = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(record)}&type=TXT`
  const response = await fetch(url, { headers: { accept: 'application/dns-json' } })
  if (!response.ok) return false
  const body = (await response.json()) as { Answer?: { data?: string }[] }
  return (body.Answer ?? []).some((answer) => String(answer.data).includes(value))
}
