// Keeps this Mac reachable from any network while the board runs, through its handshake server
// (src/relay/worker.ts): the handshake server is asked of the phone book once and kept beside the
// name; a listener on loopback takes what comes through it, treating every request as from
// elsewhere (http.ts, relay_origin); and one connection to the handshake server, kept open, carries
// visitors to that listener (relay_client.ts). Without a name from `tldraw-sync install` nothing is
// asked.

import path from 'node:path'
import type { App } from '../shared/app_pack'
import type { Server } from '../runtime/serve'
import { assert } from '../shared/assert'
import type { Devices } from './devices'
import { handshake_ensure, identity_read, type Names } from './own_name'
import { RelayClient } from './relay_client'

export type HandshakeDeps = {
  readonly directory: string
  readonly names: Names
  readonly devices: Devices
  // The build of the app this board serves, by its id, which the handshake server is told.
  readonly app: Promise<App>
  // Opens the listener the handshake server's connection reaches, for requests from this origin.
  readonly listen: (relay_origin: string) => Promise<Server<unknown>>
  readonly now_ms: () => number
  readonly log: (line: string) => void
  // Whether this Mac can meet its devices itself (direct.ts): the handshake server is told, and
  // then carries nothing of the board.
  readonly direct?: () => Promise<boolean>
}

export type HandshakeKeep = {
  // The handshake server's address while the Mac is connected to it: the QR may lead there.
  origin(): string | null
  // The handshake server's address once it is known, connected or not: a page of it is this Mac's
  // own.
  name(): string | null
  servers(): Server<unknown>[]
}

const ask_again_ms = 60_000
// Until install has named this Mac, the name is looked for often: install waits on the handshake
// server.
const look_again_ms = 5_000

export function handshake_keep(deps: HandshakeDeps): HandshakeKeep {
  assert(path.isAbsolute(deps.directory), 'the data directory is an absolute path')
  let origin: string | null = null
  let server: Server<unknown> | null = null
  let client: RelayClient | null = null

  const look = async () => {
    const handshake = await handshake_ensure(deps.directory, deps.names).catch((error: Error) => {
      deps.log(`handshake: ${error.message}`)
      return null
    })
    const identity = identity_read(deps.directory)

    if (handshake === null || identity === null || 'refused' in identity) {
      setTimeout(look, identity === null ? look_again_ms : ask_again_ms).unref()
      return
    }

    assert(server === null && client === null, 'a handshake server opens once')
    origin = `https://${handshake}`
    server = await deps.listen(origin)
    assert(server.hostname === '127.0.0.1', 'the handshake server reaches only a loopback listener')
    assert(server.port > 0, 'the handshake server reaches a listener already listening')
    client = new RelayClient({
      handshake_url: `wss://${handshake}/.relay/mac`,
      secret: identity.secret,
      local: `http://127.0.0.1:${server.port}`,
      devices: deps.devices,
      app: await deps.app,
      direct: (await deps.direct?.()) ?? false,
      now_ms: deps.now_ms,
      log: deps.log,
    })
  }

  void look()
  return {
    origin: () => (client?.up ? origin : null),
    name: () => origin,
    servers: () => (server ? [server] : []),
  }
}
