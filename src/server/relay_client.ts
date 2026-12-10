// The Mac's side of the handshake server, with the network: it calls the handshake server
// (src/relay/worker.ts) and keeps calling, and does what RelayClientCore says. Each visitor the
// handshake server lets in becomes a request, or a live connection, to this board's relay listener
// on loopback (http.ts, relay_origin), which treats everything as from elsewhere and checks the
// device again. The handshake server learns whom it may let in from this Mac: the digests of the
// paired devices' tokens and of the codes still good.

import { assert } from '../shared/assert'
import { reason_cut } from '../shared/relay_frames'
import type { App } from '../shared/app_pack'
import type { Devices } from './devices'
import { RelayCarrier } from './relay_carrier'

export { headers_local } from './relay_carrier'

export type RelayOptions = {
  // Where the handshake server is called: wss://<label>.tldraw-sync.com/.relay/mac.
  readonly handshake_url: string
  readonly secret: string
  // The relay listener, http://127.0.0.1:<port>.
  readonly local: string
  readonly devices: Devices
  // The build of the app this board serves, which the handshake server serves in its place.
  readonly app: App
  // Whether this Mac meets its devices itself (direct.ts): the handshake server then carries
  // nothing of its board, so it is said only by a Mac that can.
  readonly direct?: boolean
  readonly now_ms: () => number
  readonly log: (line: string) => void
  // How the handshake server is called; tests reach a handshake server on loopback by it.
  readonly connect?: (url: string, headers: Record<string, string>) => WebSocket
}

// Bun's WebSocket and Node's take headers as well, which the browser's type does not know.
type SocketOptions = { headers?: Record<string, string>; protocols?: string[] }
const SocketWithHeaders = WebSocket as unknown as new (url: string, o: SocketOptions) => WebSocket

const ping_ms = 25_000
const silent_ms_max = 70_000
const backoff_ms_min = 1000
const backoff_ms_max = 60_000

export class RelayClient {
  private readonly carrier: RelayCarrier
  private socket: WebSocket | null = null
  private heard_ms = 0
  private backoff_ms = backoff_ms_min
  private retry: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  private readonly pinger: ReturnType<typeof setInterval>
  // Ends this client's hearing of the devices, when it stops.
  private readonly unheard: () => void
  private told_up = false

  constructor(private readonly options: RelayOptions) {
    const url = options.handshake_url
    assert(url.startsWith('wss://') || url.startsWith('ws://'), 'a handshake server')
    assert(/^[0-9a-f]{64}$/.test(options.secret), 'the handshake server is called with its secret')
    assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(options.local), 'the relay listener is on loopback')
    const digest = /^[0-9a-f]{64}$/.test(options.app.id)
    assert(digest, 'the handshake server is told a build by its digest')
    this.carrier = new RelayCarrier({
      local: options.local,
      send: (bytes) => {
        if (this.up) this.socket!.send(bytes)
      },
      left: (reason) => this.left(reason),
    })
    this.unheard = options.devices.on_change(() => this.keys_send())
    this.pinger = setInterval(() => this.ping(), ping_ms)
    this.pinger.unref?.()
    this.call()
  }

  // Whether the handshake server has this Mac now: its QR may lead there.
  get up(): boolean {
    return this.socket !== null && this.socket.readyState === WebSocket.OPEN
  }

  stop(): void {
    this.stopped = true
    this.unheard()
    clearInterval(this.pinger)
    if (this.retry !== null) clearTimeout(this.retry)
    this.dropped(this.socket)
    assert(this.socket === null, 'a stopped client calls no handshake server')
    assert(this.carrier.core.streams_open === 0, 'a stopped client carries nothing')
  }

  private call(): void {
    assert(this.socket === null, 'one call to the handshake server at a time')
    assert(this.carrier.core.streams_open === 0, 'a new call starts with nothing carried')
    if (this.stopped) return

    const headers = { authorization: `Bearer ${this.options.secret}` }
    const connect = this.options.connect ?? ((url, h) => new SocketWithHeaders(url, { headers: h }))
    const socket = connect(this.options.handshake_url, headers)
    socket.binaryType = 'arraybuffer'
    this.socket = socket
    socket.onopen = () => {
      if (this.socket !== socket) return
      this.heard_ms = this.options.now_ms()
      this.backoff_ms = backoff_ms_min
      if (!this.told_up) this.options.log('handshake: open, reachable from any network')
      this.told_up = true
      const { id, generation } = this.options.app
      this.carrier.act(this.carrier.core.app(id, generation, this.options.direct === true))
      this.keys_send()
    }
    socket.onmessage = (event) => {
      if (this.socket !== socket) return
      this.heard_ms = this.options.now_ms()
      if (typeof event.data === 'string') return
      this.carrier.heard(new Uint8Array(event.data as ArrayBuffer))
    }
    socket.onclose = (event) => {
      if (this.socket !== socket) return
      if (this.told_up) this.options.log(`handshake: closed (${closed_why(event)}), calling again`)
      this.told_up = false
      this.dropped(socket)
      this.later()
    }
  }

  // The call to the handshake server is over, however it ended: what it carried ends with it.
  private dropped(socket: WebSocket | null): void {
    if (socket === null || this.socket !== socket) return
    assert(this.socket !== null, 'only the current call is dropped')
    this.socket = null
    socket.onopen = socket.onmessage = socket.onclose = null
    try {
      socket.close(1000)
    } catch {
      // Already closing.
    }
    this.carrier.closed()
    assert(this.carrier.core.streams_open === 0, 'nothing is carried without the handshake server')
  }

  private later(): void {
    if (this.stopped || this.retry !== null) return
    assert(this.socket === null, 'the handshake server is called again only once the call is over')
    const wait = this.backoff_ms * (0.8 + Math.random() * 0.4)
    this.backoff_ms = Math.min(this.backoff_ms * 2, backoff_ms_max)
    assert(this.backoff_ms >= backoff_ms_min && this.backoff_ms <= backoff_ms_max, 'a bounded wait')
    this.retry = setTimeout(() => {
      this.retry = null
      this.call()
    }, wait)
  }

  // The handshake server answers a ping by itself, even while asleep. A handshake server silent too
  // long, as after the Mac slept, is called again.
  private ping(): void {
    const socket = this.socket
    if (socket === null || socket.readyState !== WebSocket.OPEN) return
    assert(socket === this.socket, 'only the current call is pinged')
    if (this.options.now_ms() - this.heard_ms > silent_ms_max) {
      this.options.log('handshake: silent, calling again')
      this.told_up = false
      this.dropped(socket)
      this.later()
      return
    }
    socket.send('ping')
  }

  private keys_send(): void {
    if (!this.up) return
    const { devices, codes } = this.options.devices.admitted(this.options.now_ms())
    assert(devices.every((d) => /^[0-9a-f]{64}$/.test(d)), 'only digests leave this Mac')
    assert(codes.every(([d]) => /^[0-9a-f]{64}$/.test(d)), 'only digests of codes leave it')
    this.carrier.act(this.carrier.core.keys(devices, codes))
  }

  private left(reason: string): void {
    assert(reason.length > 0, 'leaving says why')
    this.options.log(`handshake: left, ${reason}`)
    this.told_up = false
    this.dropped(this.socket)
    this.later()
  }
}

// Why the handshake server closed the call, as one plain line: the rule a handshake server says the
// Mac broke is what finds the bug.
export function closed_why(event: { code: number; reason: string }): string {
  const reason = reason_cut(event.reason).replace(/[^\x20-\x7e]/g, ' ').trim()
  return reason === '' ? String(event.code) : `${event.code}: ${reason}`
}
