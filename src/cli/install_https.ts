// Part of `tldraw-sync install`: give this Mac a name of its own under tldraw-sync.com before
// the iPad is paired, so the code it scans leads to https and voice works from the first page.
// The name is asked of the phone book once and kept beside the boards (https.name); the running
// board then points it here and fetches its certificate by itself (own_https_keeper.ts). This
// waits for that, about half a minute, and never fails the install: without a name, or without
// a tldraw key, the board serves plain http as before, and says so.
import { assert } from '../shared/assert'
import { https_port } from '../server/own_https'
import { identity_read, identity_write, type Identity, type Names } from '../server/own_name'

export type HttpsSetup = {
  readonly directory: string
  readonly names: Names
  // The running board's port, or null when it is not running.
  readonly port: number | null
  // Whether https on this name answers with a certificate the system trusts.
  readonly serving: (origin: string) => Promise<boolean>
  // The address the board's own QR leads to now.
  readonly shown: () => Promise<string | null>
  readonly wait: (ms: number) => Promise<void>
  readonly say: (line: string) => void
}

export type HttpsOutcome = 'https' | 'no_key' | 'later' | 'not_running' | 'no_name'

const wait_ms = 2000
const waits_max = 60

export async function https_setup(setup: HttpsSetup): Promise<HttpsOutcome> {
  assert(setup.port === null || (setup.port > 0 && setup.port < 65536), 'a port or none')
  const identity = await identity_ensure(setup)
  if (identity === null) return 'no_name'

  if (setup.port === null) {
    setup.say(`  ✓ This Mac is ${identity.name}; the board serves it once it runs`)
    return 'not_running'
  }

  const origin = `https://${identity.name}:${https_port(setup.port)}`
  setup.say(`  … This Mac is ${identity.name}: getting its certificate`)

  for (let tries = 0; tries < waits_max; tries++) {
    if (await setup.serving(origin).catch(() => false)) {
      const shown = await setup.shown().catch(() => null)

      if (shown?.startsWith(origin)) {
        setup.say(`  ✓ https at ${origin}: voice and paste work on the iPad`)
        return 'https'
      }

      setup.say('  ! The board has no tldraw key, so its QR code stays plain http')
      return 'no_key'
    }

    await setup.wait(wait_ms)
  }

  setup.say('  ! The certificate is still on its way: pair again in a minute for https')
  return 'later'
}

async function identity_ensure(setup: HttpsSetup): Promise<Identity | null> {
  const kept = identity_read(setup.directory)

  if (kept !== null && 'refused' in kept) {
    setup.say(`  ! No https name: ${kept.refused}`)
    return null
  }
  if (kept !== null) return kept

  try {
    const claimed = await setup.names.claim()
    identity_write(setup.directory, claimed)
    assert(identity_read(setup.directory) !== null, 'the name is kept')
    return claimed
  } catch (error) {
    setup.say(`  ! No https name yet (${(error as Error).message}); the board serves plain http`)
    return null
  }
}
