// The two requests a meeting takes (direct.ts), as the handshake server's own listener answers
// them: a paired device's page asks to be met, and may then say more of where it is and ask what
// this computer has found. Asked anywhere but through the handshake server there is no one to meet:
// at home a page has the home road (home_road.ts), and on the Mac itself nothing is in the way.

import { assert } from '../shared/assert'
import { DirectPeers, direct_more_path, direct_path, type DirectDeps } from './direct'
import { device_paired, unpaired } from './http_agents'
import { body_read, json_error } from './http_body'
import { device_token } from './http_gate'

const body_bytes_max = 64 * 1024

let peers: DirectPeers | null = null

// Every line of every device, for this process: tests give their own.
export function direct_peers(deps: Partial<DirectDeps> = {}): DirectPeers {
  assert(peers === null || Object.keys(deps).length === 0, 'the lines are made once')
  peers ??= new DirectPeers({
    now_ms: () => Date.now(),
    log: (line) => console.error(line),
    paired: (token) => device_paired(token),
    ...deps,
  })
  assert(peers.size >= 0, 'the lines are counted')
  return peers
}

export function direct_peers_forget(): void {
  peers?.stop()
  assert(peers === null || peers.size === 0, 'forgotten lines are closed')
  peers = null
}

const answered = (value: object) =>
  Response.json(value, { headers: { 'cache-control': 'no-store' } })

export const direct_paths = [direct_path, direct_more_path]

export async function direct_route(
  request: Request,
  url: URL,
  relay_origin: string | undefined,
  port: number,
): Promise<Response> {
  assert(direct_paths.includes(url.pathname), 'only a meeting is asked for here')
  assert(Number.isInteger(port) && port > 0, 'a listener answering has its port')

  if (request.method !== 'POST') {
    return json_error(405, 'method_not_allowed', 'A meeting is asked for with POST.')
  }
  if (relay_origin === undefined) {
    const words = 'A device is met only from away, through the handshake server.'
    return json_error(404, 'no_meeting_here', words)
  }

  const device = device_token(request, true, device_paired)
  if (device === null) return unpaired()

  const body = await body_read(request, body_bytes_max)
  if (!body.ok) return body.response

  const said = (body.value ?? {}) as Record<string, unknown>
  assert(/^[0-9a-f]{64}$/.test(device), 'a device asking is known by its token')
  const local = `http://127.0.0.1:${port}`

  if (url.pathname === direct_path) {
    const met = await direct_peers().meet(device, local, relay_origin, said.offer)
    if (met === null) {
      return json_error(503, 'not_met', 'This computer could not take the meeting now.')
    }
    if ('full' in met) {
      return json_error(429, 'pages_full', 'This device has a line for every page it may have.')
    }
    return answered(met)
  }

  const id = typeof said.id === 'string' ? said.id : ''
  const found = await direct_peers().more(device, id, said.candidates, said.from)
  if (found !== null) return answered({ candidates: found })
  return json_error(404, 'meeting_over', 'That meeting is over, or was never this device own.')
}
