// For node.test.ts: a device meets its computer, as a release would have it, in one built
// file run by Node or by Bun. A listener stands for the board, the computer's side
// (server/direct.ts) takes an offer, a channel opens between two peers on this machine, and
// a request crosses it. Prints `met <what the board answered>`, or exits 1 with why not.

import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { RTCPeerConnection } from 'werift'
import { PageLine } from '../client/direct_line'
import { DirectPeers } from '../server/direct'

const origin = 'https://a2b3c4d5e6f7g8h9j2k3m4n5p6.tldraw-sync.com'
const device = 'ab'.repeat(32)

async function main(): Promise<void> {
  const board = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end(`${request.method} ${request.url} ${request.headers.origin}`)
  })
  await new Promise<void>((listening) => board.listen(0, '127.0.0.1', listening))
  const local = `http://127.0.0.1:${(board.address() as AddressInfo).port}`

  const peers = new DirectPeers({
    now_ms: () => Date.now(),
    log: (line) => console.error(line),
    paired: (token) => token === device,
    stun: [],
  })
  if (!(await peers.able())) throw new Error('this runtime cannot meet')

  const page = new RTCPeerConnection({ iceServers: [] })
  const channel = page.createDataChannel('board')
  await page.setLocalDescription(await page.createOffer())
  const offer = { type: 'offer', sdp: page.localDescription!.sdp }
  const met = await peers.meet(device, local, origin, offer)
  if (met === null || 'full' in met) throw new Error('the offer was not answered')
  await page.setRemoteDescription(met.answer)

  await new Promise<void>((open, fail) => {
    const timer = setTimeout(() => fail(new Error('the channel did not open')), 10_000)
    channel.stateChanged.subscribe((state) => {
      if (state !== 'open') return
      clearTimeout(timer)
      open()
    })
  })

  const line = new PageLine({
    send: (part) => channel.send(Buffer.from(part)),
    drop: (reason) => console.error(`dropped: ${reason}`),
    now_ms: () => Date.now(),
  })
  channel.onMessage.subscribe((data) => line.heard(new Uint8Array(data as Buffer)))

  const answer = await line.fetch(new Request(`${origin}/api/thing?x=1`))
  console.log(`met ${answer.status} ${await answer.text()}`)

  line.end()
  await page.close()
  peers.stop()
  board.close()
}

main().then(
  () => process.exit(0),
  (error: Error) => {
    console.error(error.message)
    process.exit(1)
  },
)
