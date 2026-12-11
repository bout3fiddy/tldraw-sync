// Part of `tldraw-sync install`: give this computer an identity under tldraw-sync.com before
// pairing, so the running board opens its handshake server (handshake_keep.ts) and the QR leads
// to https where voice, paste, and peer-to-peer WebRTC work at home and away. Never fails the
// install: without a connection to the names service the board serves plain http on the local
// network and says so.
import { assert } from '../shared/assert'
import { identity_read, identity_write, type Identity, type Names } from '../server/own_name'
import { machine_word } from './machine_word'

export type HttpsSetup = {
  readonly directory: string
  readonly names: Names
  // The running board's port, or null when it is not running.
  readonly port: number | null
  // The handshake server's address once the board is connected to it, which the QR then leads to.
  readonly handshake: () => Promise<string | null>
  readonly wait: (ms: number) => Promise<void>
  readonly say: (line: string) => void
}

export type HttpsOutcome = 'handshake' | 'later' | 'not_running' | 'no_name'

const wait_ms = 2000
const waits_max = 60

export async function https_setup(setup: HttpsSetup): Promise<HttpsOutcome> {
  assert(setup.port === null || (setup.port > 0 && setup.port < 65536), 'a port or none')
  const identity = await identity_ensure(setup)
  if (identity === null) return 'no_name'

  if (setup.port === null) {
    setup.say(`  ✓ This ${machine_word()} is ready to connect once the board runs`)
    return 'not_running'
  }

  setup.say(`  … Connecting this ${machine_word()} to the handshake server`)

  for (let tries = 0; tries < waits_max; tries++) {
    if (await setup.handshake().catch(() => null)) {
      setup.say('  ✓ Works at home and away over HTTPS')
      return 'handshake'
    }

    await setup.wait(wait_ms)
  }

  setup.say('  ! Still connecting: pair again in a moment for HTTPS')
  return 'later'
}

async function identity_ensure(setup: HttpsSetup): Promise<Identity | null> {
  const kept = identity_read(setup.directory)

  if (kept !== null && 'refused' in kept) {
    setup.say(`  ! No remote identity: ${kept.refused}`)
    return null
  }
  if (kept !== null) return kept

  try {
    const claimed = await setup.names.claim()
    identity_write(setup.directory, claimed)
    assert(identity_read(setup.directory) !== null, 'the identity is kept')
    return claimed
  } catch (error) {
    setup.say(`  ! Not reachable over HTTPS yet (${(error as Error).message}); serving plain http`)
    return null
  }
}
