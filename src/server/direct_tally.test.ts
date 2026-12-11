// The tally of how meetings end: kept across restarts, and never in a meeting's way.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test } from 'bun:test'
import { RTCPeerConnection } from 'werift'
import { DirectPeers, type Ended } from './direct'
import { tally_keep, tally_name, tally_read } from './direct_tally'

const made: string[] = []
const closing: (() => void)[] = []
function directory(): string {
  const at = fs.mkdtempSync(path.join(os.tmpdir(), 'direct-tally-'))
  made.push(at)
  return at
}
afterEach(() => {
  for (const close of closing.splice(0)) close()
  for (const at of made.splice(0)) fs.rmSync(at, { recursive: true, force: true })
})

test('counts are kept across restarts, each end on its own', () => {
  const at = directory()
  expect(tally_read(at).opened).toBe(0)
  const first = tally_keep(at, () => undefined)
  first('opened')
  first('no_way_between')
  const second = tally_keep(at, () => undefined)
  second('opened')
  expect(tally_read(at)).toEqual({
    opened: 2, web_only: 0, no_way_between: 1, turned_away: 0, computer_unseen: 0,
    pages_full: 0, browser_cannot: 0,
  })
})

test('a tally that cannot be read begins again; one that cannot be written is said', () => {
  const at = directory()
  fs.writeFileSync(path.join(at, tally_name), '{"opened": -4, "web_only": "many", "other": 1')
  expect(tally_read(at).opened).toBe(0)
  const odd = '{"opened": -4, "web_only": "many", "turned_away": 3}'
  fs.writeFileSync(path.join(at, tally_name), odd)
  expect(tally_read(at)).toMatchObject({ opened: 0, web_only: 0, turned_away: 3 })

  const said: string[] = []
  const keep = tally_keep(at, (line) => said.push(line))
  fs.rmSync(at, { recursive: true })
  keep('opened')
  expect(said.length).toBe(1)
  expect(said[0]).toStartWith('direct: the tally was not kept')
})

// A page's offer that names one place, of the kind asked for.
async function offer(place: string) {
  const peer = new RTCPeerConnection({ iceServers: [] })
  closing.push(() => void peer.close())
  peer.createDataChannel('board')
  await peer.setLocalDescription(await peer.createOffer())
  const said = peer.localDescription!.sdp.split('\r\n')
  const lines = said.filter((line) => !line.startsWith('a=candidate:'))
  const at = lines.findIndex((line) => line.startsWith('a=mid:'))
  lines.splice(at, 0, `a=candidate:${place}`)
  return { type: 'offer', sdp: lines.join('\r\n') }
}

test('a meeting that never opens is counted once, by why; stopping counts none', async () => {
  let now_ms = 1_000_000
  const ended: Ended[] = []
  const said: string[] = []
  const peers = new DirectPeers({
    now_ms: () => now_ms,
    log: (line) => said.push(line),
    paired: () => true,
    stun: [],
    tallied: (how) => ended.push(how),
  })
  closing.push(() => peers.stop())
  const device = 'ab'.repeat(32)
  const local = 'http://127.0.0.1:1'
  const origin = 'https://a2b3c4d5e6f7g8h9j2k3m4n5p6.tldraw-sync.com'

  // Seen from outside at an address nothing answers at: found, and no way between.
  const outside = '1 1 udp 1694498815 192.0.2.7 50000 typ srflx raddr 0.0.0.0 rport 0'
  expect(await peers.meet(device, local, origin, await offer(outside))).not.toBeNull()
  // Only its own address, which no one outside saw: nothing but web pages gets out.
  const inside = '1 1 udp 2122260223 192.0.2.8 50000 typ host'
  expect(await peers.meet(device, local, origin, await offer(inside))).not.toBeNull()
  expect(ended).toEqual([])

  now_ms += 60_000
  peers.sweep()
  peers.sweep()
  expect(ended).toEqual(['no_way_between', 'web_only'])
  expect(said.filter((line) => line.startsWith('direct: a meeting did not open'))).toEqual([
    'direct: a meeting did not open (no_way_between)',
    'direct: a meeting did not open (web_only)',
  ])

  expect(await peers.meet(device, local, origin, await offer(inside))).not.toBeNull()
  peers.stop()
  expect(ended.length).toBe(2)
})
