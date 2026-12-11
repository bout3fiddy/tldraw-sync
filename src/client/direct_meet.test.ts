// The page's side of a meeting, on a connection the test holds: when the second channel opens,
// when it does not, and what its closing does to the line.

import { expect, test } from 'bun:test'
import { line_meet, type MeetDeps } from './direct_meet'

class Channel {
  readyState: 'connecting' | 'open' | 'closed' = 'connecting'
  binaryType = ''
  onopen: (() => void) | null = null
  onclose: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  readonly sent: Uint8Array[] = []
  constructor(readonly label: string) {}
  send(part: Uint8Array): void {
    this.sent.push(part)
  }
  open(): void {
    this.readyState = 'open'
    this.onopen?.()
  }
  close(): void {
    if (this.readyState === 'closed') return
    this.readyState = 'closed'
    this.onclose?.()
  }
}

class Peer {
  connectionState = 'connected'
  localDescription: { type: string; sdp: string } | null = null
  onicecandidate: unknown = null
  onconnectionstatechange: (() => void) | null = null
  readonly channels: Channel[] = []
  closed = false
  createDataChannel(label: string): Channel {
    const channel = new Channel(label)
    this.channels.push(channel)
    return channel
  }
  async createOffer() {
    return { type: 'offer', sdp: 'v=0' }
  }
  async setLocalDescription(description: { type: string; sdp: string }) {
    this.localDescription = description
  }
  async setRemoteDescription() {}
  async addIceCandidate() {}
  close(): void {
    this.closed = true
    for (const channel of this.channels) channel.close()
  }
}

// A meeting whose clock the test moves: `wait` ends only when its time has been passed.
function meeting(live: boolean) {
  const peer = new Peer()
  let now_ms = 0
  const waits: { at_ms: number; done: () => void }[] = []
  const deps: MeetDeps = {
    fetch: async () => Response.json({ id: 'm', answer: { type: 'answer', sdp: 'v=0' }, live }),
    connect: () => peer as unknown as RTCPeerConnection,
    now_ms: () => now_ms,
    wait: (ms) => new Promise((done) => waits.push({ at_ms: now_ms + ms, done })),
    timeout: () => new AbortController().signal,
  }
  const pass = async (ms: number) => {
    // What is about to wait has begun to.
    await settle()
    now_ms += ms
    for (const wait of waits.splice(0)) {
      if (wait.at_ms <= now_ms) wait.done()
      else waits.push(wait)
    }
    await settle()
  }
  let ended = 0
  const met = line_meet(deps, () => (ended += 1))
  return { peer, pass, met, ended: () => ended }
}

// Whatever was waiting on what just happened has gone on: an answer read is several turns.
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((turn) => setTimeout(turn, 0))
}

test('a computer that takes no second channel is given none', async () => {
  const { peer, pass, met } = meeting(false)
  await pass(150)
  expect(peer.channels.map((one) => one.label)).toEqual(['board'])
  peer.channels[0]!.open()
  const line = await met
  expect('line' in line).toBe(true)
  expect(peer.channels.length).toBe(1)
})

test('the second channel is opened after the answer, and the line waits for it', async () => {
  const { peer, pass, met } = meeting(true)
  await pass(150)
  peer.channels[0]!.open()
  await settle()
  expect(peer.channels.map((one) => one.label)).toEqual(['board', 'live'])
  let made = false
  void met.then(() => (made = true))
  await settle()
  expect(made).toBe(false)

  peer.channels[1]!.open()
  const line = await met
  if (!('line' in line)) throw new Error('no line')
  // A live connection it opens goes by the second channel; a ping by the first.
  line.line.socket('https://a.example/sync')
  expect(peer.channels[1]!.sent.length).toBe(1)
  expect(line.line.live_streams).toBe(1)
  line.line.ping()
  expect(peer.channels[0]!.sent.length).toBe(1)
  line.close()
})

test('a second channel that does not open in time is let go, and the line goes on', async () => {
  const { peer, pass, met, ended } = meeting(true)
  await pass(150)
  peer.channels[0]!.open()
  await settle()
  await pass(2000)
  const line = await met
  if (!('line' in line)) throw new Error('no line')
  expect(peer.channels[1]!.readyState).toBe('closed')
  line.line.socket('https://a.example/sync')
  expect(line.line.live_streams).toBe(0)
  expect(peer.channels[0]!.sent.length).toBe(1)
  expect(ended()).toBe(0)
  line.close()
})

test('a connection lost while the second channel is waited on makes no line', async () => {
  for (const lost of ['channel', 'peer'] as const) {
    const { peer, pass, met } = meeting(true)
    await pass(150)
    peer.channels[0]!.open()
    await settle()
    if (lost === 'peer') peer.connectionState = 'failed'
    else peer.channels[0]!.readyState = 'closed'
    await pass(2000)
    expect(await met).toEqual({ unmet: 'now' })
    expect(peer.closed).toBe(true)
  }
})

test('the second channel closing ends the line only while it carries a connection', async () => {
  const idle = meeting(true)
  await idle.pass(150)
  idle.peer.channels[0]!.open()
  await settle()
  idle.peer.channels[1]!.open()
  const quiet = await idle.met
  if (!('line' in quiet)) throw new Error('no line')
  idle.peer.channels[1]!.close()
  expect(quiet.line.ended).toBe(false)
  expect(idle.ended()).toBe(0)
  // What it opens next goes by the first.
  quiet.line.socket('https://a.example/sync')
  expect(idle.peer.channels[0]!.sent.length).toBe(1)
  quiet.close()

  const busy = meeting(true)
  await busy.pass(150)
  busy.peer.channels[0]!.open()
  await settle()
  busy.peer.channels[1]!.open()
  const carrying = await busy.met
  if (!('line' in carrying)) throw new Error('no line')
  const socket = carrying.line.socket('https://a.example/sync')
  const closed: number[] = []
  socket.onclose = (event) => closed.push((event as CloseEvent).code)
  busy.peer.channels[1]!.close()
  expect(carrying.line.ended).toBe(true)
  expect(busy.ended()).toBe(1)
  expect(busy.peer.closed).toBe(true)
  await settle()
  expect(closed).toEqual([1006])
})
