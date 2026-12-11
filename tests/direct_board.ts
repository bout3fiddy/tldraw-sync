// One computer for the direct line's journey (direct.e2e.ts): its relay listener on loopback,
// as the handshake server's connection reaches it, and a stand-in for the handshake server in front (handshake_stand_in.ts)
// that carries only what the handshake server carries. It prints one line of JSON when it is ready. On a
// line of input it answers with what the handshake server has carried and refused so far (`handshake`), or
// drops every line a device holds (`drop`), as a computer that slept and woke would.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { time_real } from '../src/shared/time'
import { SimulatedDisk } from '../src/simulation/simulated_disk'
import { registry_environment_simulated } from '../src/simulation/simulated_registry'
import { BoardRegistry } from '../src/server/board_registry'
import { Devices } from '../src/server/devices'
import { server_start, static_files_load } from '../src/server/http'
import { agents_serve } from '../src/server/http_agents'
import { direct_peers, direct_peers_forget } from '../src/server/http_direct'
import { whiteboard_route } from '../src/server/http_whiteboard'
import { test_pair } from '../src/server/own_https_fixture'
import { pairing_create } from '../src/server/pairing'
import { handshake_stand_in } from './handshake_stand_in'

function tiny_mp4(): Uint8Array {
  const file = path.join(os.tmpdir(), `direct-test-${process.pid}.mp4`)
  const encoded = spawnSync(
    'ffmpeg',
    [
      '-y', '-v', 'error',
      '-f', 'lavfi', '-i', 'color=c=0x2F5D46:s=160x120:d=1',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      file,
    ],
    { encoding: 'utf8' },
  )
  if (encoded.status !== 0) throw new Error(`ffmpeg failed: ${encoded.stderr}`)
  const bytes = new Uint8Array(fs.readFileSync(file))
  fs.rmSync(file, { force: true })
  return bytes
}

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
const env = registry_environment_simulated(time_real)
const registry = BoardRegistry.open(env)
const key = '1'.repeat(64)
const owner = 'test-owner'
env.disk.write_atomic('whiteboard.key', Buffer.from(key))
const mk = (action: string, tok: string, val: object) => {
  const body = JSON.stringify(val)
  return new Request(`http://127.0.0.1/api/whiteboard/${action}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${tok}`,
      'x-board-owner': owner,
      'content-type': 'application/json',
      'content-length': `${body.length}`,
    },
    body,
  })
}
const binding = (await (
  await whiteboard_route(mk('link', key, { owner, protocol: 4 }), registry, 'default', key, true)
).json()) as { session: string; token: string }
const session = String(binding.session)
const token = String(binding.token)
const clip = tiny_mp4()
const up = new Request(`http://127.0.0.1/api/whiteboard/video?session=${session}`, {
  method: 'POST',
  headers: {
    'content-type': 'video/mp4',
    'content-length': String(clip.length),
    authorization: `Bearer ${token}`,
    'x-board-owner': owner,
  },
  body: new Blob([clip as BlobPart]),
})
const kept = (await (await whiteboard_route(up, registry, session, key, true)).json()) as {
  video: { sha256: string }
}
const shown = (await (
  await whiteboard_route(
    mk(`video/show?session=${session}`, token, { video: kept.video }),
    registry,
    session,
    key,
    true,
  )
).json()) as { asset_id: string }
await whiteboard_route(
  mk(`native/edit?session=${session}`, token, {
    request_id: 'direct_vid_01',
    base_sequence: 1,
    adds: [
      {
        id: 'shape:new-vid',
        type: 'video',
        x: 0,
        y: 0,
        props: { assetId: shown.asset_id, w: 320, h: 240, url: '', autoplay: false, playing: false },
      },
    ],
    updates: [],
    deletes: [],
  }),
  registry,
  session,
  key,
  true,
)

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
const ready = { handshake, session, code: devices.code(Date.now()), video_hash: kept.video.sha256 }
console.log(JSON.stringify(ready))

for await (const line of console) {
  const word = line.trim()

  if (word === 'drop') {
    direct_peers_forget()
    direct_peers({ stun: [] })
  }

  const lines = direct_peers().lines()
  const live = direct_peers().live_streams()
  console.log(JSON.stringify({ carried: stand_in.carried, refused: stand_in.refused, lines, live }))
}
