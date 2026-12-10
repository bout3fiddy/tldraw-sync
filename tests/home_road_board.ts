// One computer for the home road's journey (home_road.e2e.ts), with no Cloudflare in it: the
// listener its door's connection would reach, served over https at a door's name, and the
// listener of its own https name. Both are names of this machine, with a certificate made for
// the test. It prints one line of JSON when it is ready, and on a line of input closes (`away`)
// or opens (`home`) the computer's own address, as leaving home and coming back do.

import net from 'node:net'
import { time_real } from '../src/shared/time'
import { SimulatedDisk } from '../src/simulation/simulated_disk'
import { registry_environment_simulated } from '../src/simulation/simulated_registry'
import { BoardRegistry } from '../src/server/board_registry'
import { Devices } from '../src/server/devices'
import { server_start, static_files_load } from '../src/server/http'
import { agents_serve } from '../src/server/http_agents'
import { test_pair } from '../src/server/own_https_fixture'
import { pairing_create } from '../src/server/pairing'

async function port_free(): Promise<number> {
  const probe = net.createServer()
  await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done))
  const { port } = probe.address() as net.AddressInfo
  await new Promise((done) => probe.close(done))
  return port
}

const [door_port, home_port] = [await port_free(), await port_free()]
const door = `https://door.localhost:${door_port}`
const home = `https://home.localhost:${home_port}`
const tls = test_pair('board.localhost')
const devices = Devices.open(new SimulatedDisk())
agents_serve(devices)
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
  door_origin: () => door,
  static_files: static_files_load(`${import.meta.dir}/../dist`),
  tls,
  on_fatal: (error: Error) => {
    throw error
  },
}
await server_start({ ...shared, port: door_port, relay_origin: door })
let at_home: Awaited<ReturnType<typeof server_start>> | null = await server_start({
  ...shared,
  port: home_port,
})
const code = devices.code(Date.now())
const ready = { door, home, session: linked.session.id, code }
console.log(JSON.stringify(ready))

for await (const line of console) {
  const word = line.trim()

  if (word === 'away' && at_home !== null) {
    // Not waited for: with a live connection open, the listener's own stop does not settle.
    void at_home.stop(true)
    at_home = null
  }

  if (word === 'home' && at_home === null) {
    at_home = await server_start({ ...shared, port: home_port })
  }

  console.log(JSON.stringify({ at_home: at_home !== null }))
}
