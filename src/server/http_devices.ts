// The paired devices, as a paired device's own Settings shows them: the list, a name a device
// gives itself, and one device removed. Who may call each is decided here, route by route, and
// never left to the gate (http.ts), which a request over loopback does not pass:
// - a paired device, by the token it shows, from anywhere, the handshake server too: the list,
// removing
//     any one device (itself among them), and its own name;
//   - the Mac itself (`mac`: over loopback, with the machine's key): the list and removing one.
//     It has no entry, so it names none.
// Loopback alone is no one: any program on the Mac could ask. A device not paired gets nothing.

import { assert } from '../shared/assert'
import { device_name_length_max, devices_max } from './devices'
import { device_named, device_paired, devices_serving, unpaired } from './http_agents'
import { body_discard, body_read, json_error } from './http_body'
import { device_token } from './http_gate'
import { json_no_store } from './http_sessions'

export const device_paths = ['/api/devices', '/api/devices/name', '/api/devices/forget-one']

// `closed` closes the live connections of the one device named, by its id, and no other's.
export async function devices_settings_route(
  request: Request,
  pathname: string,
  mac: boolean,
  relay: boolean,
  closed: (id: string) => void,
): Promise<Response> {
  assert(device_paths.includes(pathname), 'only the settings routes come here')
  assert(!mac || !relay, 'nothing over the handshake server is the Mac')
  const serving = devices_serving()
  const token = device_token(request, relay, device_paired)

  if (serving === null || (token === null && !mac)) {
    await body_discard(request)
    return unpaired()
  }

  if (request.method === 'GET' && pathname === '/api/devices') {
    const devices = serving.devices.list(token)
    assert(devices.length <= devices_max, 'the devices listed are few')
    return json_no_store({ devices })
  }

  if (request.method !== 'POST' || pathname === '/api/devices') {
    await body_discard(request)
    return json_error(405, 'method_not_allowed', 'Use GET for the list, POST to change it.')
  }

  const body = await body_read(request, 1024)

  if (!body.ok) return body.response

  // The devices may have changed while the body was read: the token is judged again.
  const shown = device_token(request, relay, device_paired)

  if (shown === null && !mac) return unpaired()

  if (pathname === '/api/devices/name') return device_name(request, shown, body.value)

  return device_forget_one(request, mac && shown === null, body.value, closed)
}

function device_name(request: Request, token: string | null, body: unknown): Response {
  const serving = devices_serving()
  assert(serving !== null, 'a name is given on a board that serves devices')

  // The Mac's key is no device: there is no entry of its own to name.
  if (token === null) return unpaired()

  const name = (body as { name?: unknown } | null)?.name

  if (!serving.devices.name(token, name)) {
    const words = `A name is 1 to ${device_name_length_max} characters on one line.`
    return json_error(400, 'invalid_name', words)
  }

  const own = serving.devices.list(token).find((device) => device.this)
  assert(own !== undefined, 'a device that named itself is listed')
  console.error(`pairing: ${device_named(request)} named itself`)
  return json_no_store({ status: 'success', code: 'named', name: own.name })
}

function device_forget_one(
  request: Request,
  mac: boolean,
  body: unknown,
  closed: (id: string) => void,
): Response {
  const serving = devices_serving()
  assert(serving !== null, 'a device is forgotten on a board that serves devices')
  const id = (body as { id?: unknown } | null)?.id

  if (typeof id !== 'string' || !serving.devices.forget_one(id)) {
    return json_error(404, 'unknown_device', 'No such device is paired.')
  }

  assert(!serving.devices.list(null).some((device) => device.id === id), 'a forgotten device left')
  closed(id)
  console.error(`pairing: one device forgotten by ${mac ? 'this computer' : device_named(request)}`)
  return json_no_store({ status: 'success', code: 'forgotten', id })
}
