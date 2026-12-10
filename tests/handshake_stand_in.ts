// A stand-in for the handshake server in a browser journey, with no Cloudflare in it: an https listener at
// a handshake server's name on this machine that hands on to the computer's relay listener what the handshake server
// hands on (shared/handshake_carries.ts, the real handshake server's own rule), and nothing else. The handshake server serves the app and carries pairing, the asking for the
// home road, and the meeting a device's own line begins with. Nothing of the board goes by it:
// what a page asks of the board there is refused, and written down, so a journey can say that
// the page never tried.

import { handshake_carries } from '../src/shared/handshake_carries'
import { headers_crossing } from '../src/shared/relay_frames'

export type Carried = { readonly method: string; readonly path: string }

export type HandshakeStandIn = {
  readonly origin: string
  // What was handed on to the computer, and what was turned away, in order.
  readonly carried: Carried[]
  readonly refused: Carried[]
  stop(): void
}

export function handshake_stand_in(
  port: number,
  name: string,
  tls: { cert: string; key: string },
  relay_port: number,
): HandshakeStandIn {
  const carried: Carried[] = []
  const refused: Carried[] = []
  const server = Bun.serve({
    port,
    hostname: '127.0.0.1',
    tls,
    async fetch(request) {
      const url = new URL(request.url)
      const said = { method: request.method, path: url.pathname }

      if (!handshake_carries(request.method, url.pathname)) {
        refused.push(said)
        await request.arrayBuffer().catch(() => undefined)
        return new Response('Nothing here.\n', { status: 404 })
      }

      carried.push(said)
      const sends = request.method !== 'GET' && request.method !== 'HEAD'
      const answer = await fetch(`http://127.0.0.1:${relay_port}${url.pathname}${url.search}`, {
        method: request.method,
        headers: headers_crossing(request.headers) as [string, string][],
        body: sends ? await request.arrayBuffer() : undefined,
        redirect: 'manual',
        decompress: false,
      } as RequestInit)
      const headers = new Headers(answer.headers)
      headers.delete('content-length')
      return new Response(answer.body, { status: answer.status, headers })
    },
  })
  return { origin: `https://${name}:${server.port}`, carried, refused, stop: () => server.stop(true) }
}
