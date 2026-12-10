// One computer for the direct line's journey (direct.e2e.ts): its relay listener on loopback,
// as the handshake server's connection reaches it, and a stand-in for the handshake server in front (handshake_stand_in.ts)
// that carries only what the handshake server carries. It prints one line of JSON when it is ready. On a
// line of input it answers with what the handshake server has carried and refused so far (`handshake`), or
// drops every line a device holds (`drop`), as a computer that slept and woke would.

import net from 'node:net'
import { time_real } from '../src/shared/time'
import { SimulatedDisk } from '../src/simulation/simulated_disk'
import { registry_environment_simulated } from '../src/simulation/simulated_registry'
import { BoardRegistry } from '../src/server/board_registry'
import { Devices } from '../src/server/devices'
import { server_start, static_files_load } from '../src/server/http'
import { agents_serve } from '../src/server/http_agents'
import { direct_peers, direct_peers_forget } from '../src/server/http_direct'
import { test_pair } from '../src/server/own_https_fixture'
import { pairing_create } from '../src/server/pairing'
import { handshake_stand_in } from './handshake_stand_in'

async function port_free(): Promise<number> {
  const probe = net.createServer()
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done))
  const { port } = probe.address() as net.AddressInfo
  await new Promise((done) => probe.close(done))
  return port
}

const handshake_port = await port_free()
const handshake = `https://handshake.localhost:${handshake_port}`
const devices = Devices.open(new SimulatedDisk())
agents_serve(devices)
// The two ends are on this machine: no one else's server is asked where it is.
direct_peers({ stun: [] })
const registry = BoardRegistry.open(registry_environment_simulated(time_real))
const linked = registry.link('test-owner')

if (linked.kind !== 'created') throw new Error('Could not create the disposable board.')

const relay = await server_start({
  registry,
  hostname: '127.0.0.1',
  port: 0,
  tailnet_address: async () => null,
  pairing: pairing_create('mac.local', 50041),
  machine_key: '01'.repeat(32),
  canvas_license: null,
  own_origin: () => null,
  handshake_origin: () => handshake,
  handshake_name: () => handshake,
  static_files: static_files_load(`${import.meta.dir}/../dist`),
  relay_origin: handshake,
  on_fatal: (error: Error) => {
    throw error
  },
})
const stand_in = handshake_stand_in(handshake_port, 'handshake.localhost', test_pair('board.localhost'), relay.port)
const ready = { handshake, session: linked.session.id, code: devices.code(Date.now()) }
console.log(JSON.stringify(ready))

for await (const line of console) {
  const word = line.trim()

  if (word === 'drop') {
    direct_peers_forget()
    direct_peers({ stun: [] })
  }

  const lines = direct_peers().lines()
  console.log(JSON.stringify({ carried: stand_in.carried, refused: stand_in.refused, lines }))
}
