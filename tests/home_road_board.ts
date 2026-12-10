// One computer for the home road's journey (home_road.e2e.ts), with no Cloudflare in it: the
// relay listener its handshake server's connection reaches, a stand-in for the handshake server in front of it
// (handshake_stand_in.ts) that carries only what the handshake server carries, and the listener of its own
// https name. Both names are this machine's, with a certificate made for the test. It prints
// one line of JSON when it is ready, and on a line of input closes (`away`) or opens (`home`)
// the computer's own address, as leaving home and coming back do; each answer says what the
// handshake server has been asked for and refused so far.

import net from 'node:net'
import { time_real } from '../src/shared/time'
import { SimulatedDisk } from '../src/simulation/simulated_disk'
import { registry_environment_simulated } from '../src/simulation/simulated_registry'
import { BoardRegistry } from '../src/server/board_registry'
import { Devices } from '../src/server/devices'
import { server_start, static_files_load } from '../src/server/http'
import { agents_serve } from '../src/server/http_agents'
import { test_pair } from '../src/server/own_https_fixture'
import { direct_peers } from '../src/server/http_direct'
import { pairing_create } from '../src/server/pairing'
import { handshake_stand_in } from './handshake_stand_in'

async function port_free(): Promise<number> {
  const probe = net.createServer()
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done))
  const { port } = probe.address() as net.AddressInfo
  await new Promise((done) => probe.close(done))
  return port
}

const [handshake_port, home_port] = [await port_free(), await port_free()]
const handshake = `https://handshake.localhost:${handshake_port}`
const home = `https://home.localhost:${home_port}`
const tls = test_pair('board.localhost')
const devices = Devices.open(new SimulatedDisk())
agents_serve(devices)
// The two ends are on this machine: no one else's server is asked where it is.
direct_peers({ stun: [] })
const registry = BoardRegistry.open(registry_environment_simulated(time_real))
const linked = registry.link('test-owner')

if (linked.kind !== 'created') throw new Error('Could not create the disposable board.')

const shared = {
  registry,
  hostname: '127.0.0.1',
  tailnet_address: async () => null,
  pairing: pairing_create('mac.local', 50041),
  machine_key: '01'.repeat(32),
  canvas_license: null,
  own_origin: () => home,
  handshake_origin: () => handshake,
  static_files: static_files_load(`${import.meta.dir}/../dist`),
  on_fatal: (error: Error) => {
    throw error
  },
}
const relay = await server_start({ ...shared, port: 0, relay_origin: handshake })
const stand_in = handshake_stand_in(handshake_port, 'handshake.localhost', tls, relay.port)
const home_listen = () => server_start({ ...shared, tls, port: home_port })
let at_home: Awaited<ReturnType<typeof server_start>> | null = await home_listen()
const code = devices.code(Date.now())
const ready = { handshake, home, session: linked.session.id, code }
console.log(JSON.stringify(ready))

for await (const line of console) {
  const word = line.trim()

  if (word === 'away' && at_home !== null) {
    // Not waited for: with a live connection open, the listener's own stop does not settle.
    void at_home.stop(true)
    at_home = null
  }

  if (word === 'home' && at_home === null) {
    at_home = await home_listen()
  }

  const { refused } = stand_in
  console.log(JSON.stringify({ at_home: at_home !== null, refused }))
}
