// A stand-in for the door in a browser journey, with no Cloudflare in it: an https listener at
// a door's name on this machine that hands on to the computer's relay listener what the door
// hands on, and nothing else. The door serves the app and carries pairing, the asking for the
// home road, and the meeting a device's own line begins with. Nothing of the board goes by it:
// what a page asks of the board there is refused, and written down, so a journey can say that
// the page never tried.

import { headers_crossing } from '../src/shared/relay_frames'

export type Carried = { readonly method: string; readonly path: string }

export type DoorStandIn = {
  readonly origin: string
  // What was handed on to the computer, and what was turned away, in order.
  readonly carried: Carried[]
  readonly refused: Carried[]
  stop(): void
}

const carried_posts = ['/api/devices/pair', '/api/devices/cookie', '/api/direct', '/api/direct/more']

// Whether the door hands a request on: the app's own pages and files, and the few words a
// device and its computer must have through it.
export function door_carries(method: string, path: string): boolean {
  const board = path.startsWith('/api/') || path === '/sync'
  if (!board) return method === 'GET' || method === 'HEAD'
  if (method === 'GET' && path === '/api/road') return true
  return method === 'POST' && carried_posts.includes(path)
}

export function door_stand_in(
  port: number,
  name: string,
  tls: { cert: string; key: string },
  relay_port: number,
): DoorStandIn {
  const carried: Carried[] = []
  const refused: Carried[] = []
  const server = Bun.serve({
    port,
    hostname: '127.0.0.1',
    tls,
    async fetch(request) {
      const url = new URL(request.url)
      const said = { method: request.method, path: url.pathname }

      if (!door_carries(request.method, url.pathname)) {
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
