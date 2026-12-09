// The Mac's side of the door, with the network: it calls the door (src/relay/worker.ts) and keeps
// calling, and does what RelayClientCore says. Each visitor the door lets in becomes a request,
// or a live connection, to this board's relay listener on loopback (http.ts, relay_origin), which
// treats everything as from elsewhere and checks the device again. The door learns whom it may
// let in from this Mac: the digests of the paired devices' tokens and of the codes still good.

import { assert, AssertionError } from '../shared/assert'
import {
  cookie_read,
  device_cookie,
  piece_bytes_max,
  reason_cut,
  relay_length_header,
  streams_max,
  type Header,
} from '../shared/relay_frames'
import type { App } from '../shared/app_pack'
import type { Devices } from './devices'
import { RelayClientCore, type ClientAction } from './relay_client_core'

export type RelayOptions = {
  // Where the door is called: wss://<label>.tldraw-sync.com/.relay/mac.
  readonly door_url: string
  readonly secret: string
  // The relay listener, http://127.0.0.1:<port>.
  readonly local: string
  readonly devices: Devices
  // The build of the app this board serves, which the door serves in its place.
  readonly app: App
  readonly now_ms: () => number
  readonly log: (line: string) => void
  // How the door is called; tests reach a door on loopback by it.
  readonly connect?: (url: string, headers: Record<string, string>) => WebSocket
}

// Bun's WebSocket and Node's take headers as well, which the browser's type does not know.
type SocketOptions = { headers?: Record<string, string>; protocols?: string[] }
const SocketWithHeaders = WebSocket as unknown as new (url: string, o: SocketOptions) => WebSocket

const ping_ms = 25_000
const silent_ms_max = 70_000
const backoff_ms_min = 1000
const backoff_ms_max = 60_000

type Fetching = {
  readonly abort: AbortController
  readonly pieces: Uint8Array[]
  done: boolean
  cancelled: boolean
  wake: (() => void) | null
}

export class RelayClient {
  private readonly core = new RelayClientCore()
  private readonly fetches = new Map<number, Fetching>()
  private readonly lives = new Map<number, WebSocket>()
  private socket: WebSocket | null = null
  private heard_ms = 0
  private backoff_ms = backoff_ms_min
  private retry: ReturnType<typeof setTimeout> | null = null
  private stopped = false
  private readonly pinger: ReturnType<typeof setInterval>
  private told_up = false

  constructor(private readonly options: RelayOptions) {
    assert(options.door_url.startsWith('wss://') || options.door_url.startsWith('ws://'), 'a door')
    assert(/^[0-9a-f]{64}$/.test(options.secret), 'the door is called with its secret')
    assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(options.local), 'the relay listener is on loopback')
    assert(/^[0-9a-f]{64}$/.test(options.app.id), 'the door is told a build by its digest')
    options.devices.on_change(() => this.keys_send())
    this.pinger = setInterval(() => this.ping(), ping_ms)
    this.pinger.unref?.()
    this.call()
  }

  // Whether the door has this Mac now: its QR may lead there.
  get up(): boolean {
    return this.socket !== null && this.socket.readyState === WebSocket.OPEN
  }

  stop(): void {
    this.stopped = true
    clearInterval(this.pinger)
    if (this.retry !== null) clearTimeout(this.retry)
    this.dropped(this.socket)
    assert(this.socket === null, 'a stopped client calls no door')
    assert(this.core.streams_open === 0, 'a stopped client carries nothing')
  }

  private call(): void {
    assert(this.socket === null, 'one call to the door at a time')
    assert(this.core.streams_open === 0, 'a new call starts with nothing carried')
    if (this.stopped) return

    const headers = { authorization: `Bearer ${this.options.secret}` }
    const connect = this.options.connect ?? ((url, h) => new SocketWithHeaders(url, { headers: h }))
    const socket = connect(this.options.door_url, headers)
    socket.binaryType = 'arraybuffer'
    this.socket = socket
    socket.onopen = () => {
      if (this.socket !== socket) return
      this.heard_ms = this.options.now_ms()
      this.backoff_ms = backoff_ms_min
      if (!this.told_up) this.options.log('door: open, reachable from any network')
      this.told_up = true
      this.act(this.core.app(this.options.app.id, this.options.app.generation))
      this.keys_send()
    }
    socket.onmessage = (event) => {
      if (this.socket !== socket) return
      this.heard_ms = this.options.now_ms()
      if (typeof event.data === 'string') return
      // A frame the runtime chokes on ends the call to the door, not the board: a failed
      // assertion is a bug here and still stops everything.
      try {
        this.act(this.core.from_door(new Uint8Array(event.data as ArrayBuffer)))
      } catch (error) {
        if (error instanceof AssertionError) throw error
        this.one({ kind: 'leave', reason: (error as Error).message.slice(0, 200) })
      }
    }
    socket.onclose = (event) => {
      if (this.socket !== socket) return
      if (this.told_up) this.options.log(`door: closed (${closed_why(event)}), calling again`)
      this.told_up = false
      this.dropped(socket)
      this.later()
    }
  }

  // The call to the door is over, however it ended: what it carried ends with it.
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
    this.act(this.core.door_closed())
    assert(this.core.streams_open === 0, 'nothing is carried without the door')
  }

  private later(): void {
    if (this.stopped || this.retry !== null) return
    assert(this.socket === null, 'the door is called again only once the call is over')
    const wait = this.backoff_ms * (0.8 + Math.random() * 0.4)
    this.backoff_ms = Math.min(this.backoff_ms * 2, backoff_ms_max)
    assert(this.backoff_ms >= backoff_ms_min && this.backoff_ms <= backoff_ms_max, 'a bounded wait')
    this.retry = setTimeout(() => {
      this.retry = null
      this.call()
    }, wait)
  }

  // The door answers a ping by itself, even while asleep. A door silent too long, as after the
  // Mac slept, is called again.
  private ping(): void {
    const socket = this.socket
    if (socket === null || socket.readyState !== WebSocket.OPEN) return
    assert(socket === this.socket, 'only the current call is pinged')
    if (this.options.now_ms() - this.heard_ms > silent_ms_max) {
      this.options.log('door: silent, calling again')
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
    this.act(this.core.keys(devices, codes))
  }

  private act(actions: ClientAction[]): void {
    assert(Array.isArray(actions), 'the core says what to do as a list')
    assert(actions.length <= streams_max + 1 || actions.every((a) => a.kind === 'door'), 'few acts')
    for (const a of actions) this.one(a)
  }

  private one(a: ClientAction): void {
    assert(a.kind === 'leave' || a.kind === 'door' || Number.isInteger(a.id), 'an act has a stream')
    switch (a.kind) {
      case 'door':
        if (this.up) this.socket!.send(a.bytes)
        return
      case 'fetch':
        void this.fetch(a.id, a.method, a.path, a.headers, a.body)
        return
      case 'fetch_piece': {
        const f = this.fetches.get(a.id)
        if (f === undefined) return
        f.pieces.push(a.bytes)
        wake(f)
        return
      }
      case 'fetch_done': {
        const f = this.fetches.get(a.id)
        if (f === undefined) return
        f.done = true
        wake(f)
        return
      }
      case 'cancel':
        return this.fetch_forget(a.id)
      case 'resume': {
        const f = this.fetches.get(a.id)
        if (f !== undefined) wake(f)
        return
      }
      case 'ws_open':
        this.live(a.id, a.path, a.headers)
        return
      case 'ws_send':
        this.lives.get(a.id)?.send(a.data)
        return
      case 'ws_close': {
        const live = this.lives.get(a.id)
        this.lives.delete(a.id)
        if (live === undefined) return
        live.onclose = live.onmessage = live.onopen = null
        const code = a.code === 1000 || (a.code >= 3000 && a.code <= 4999) ? a.code : 1000
        live.close(code, a.reason)
        return
      }
      case 'leave':
        this.options.log(`door: left, ${a.reason}`)
        this.told_up = false
        this.dropped(this.socket)
        this.later()
        return
    }
  }

  private async fetch(id: number, method: string, path: string, headers: Header[], sent: boolean) {
    // A door woken from sleep counts its streams from one again: one of the same number that
    // is still finishing here is over, as far as the door knows.
    this.fetch_forget(id)
    assert(!this.fetches.has(id), 'a stream is fetched once')
    const f: Fetching = {
      abort: new AbortController(),
      pieces: [],
      done: !sent,
      cancelled: false,
      wake: null,
    }
    this.fetches.set(id, f)

    const declared = length_declared(headers)
    const body = sent ? this.body_stream(id, f, declared) : null
    assert(sent || body === null, 'only a request that sends has a body')

    try {
      const response = await fetch(this.options.local + path, {
        method,
        headers: headers_local(headers, sent ? declared : null),
        body,
        redirect: 'manual',
        decompress: false,
        signal: f.abort.signal,
      })
      if (f.cancelled) return
      this.act(this.core.local_head(id, response.status, response.headers))

      if (response.body !== null) {
        const reader = response.body.getReader()
        for (;;) {
          const read = await reader.read()
          if (read.done) break
          for (let at = 0; at < read.value.length; at += piece_bytes_max) {
            while (!this.core.can_send(id) && !f.cancelled) await asleep(f)
            if (f.cancelled) return void reader.cancel().catch(() => {})
            this.act(this.core.local_piece(id, read.value.subarray(at, at + piece_bytes_max)))
          }
        }
      }

      if (!f.cancelled) this.act(this.core.local_end(id))
    } catch {
      if (!f.cancelled) this.act(this.core.local_failed(id))
    } finally {
      if (this.fetches.get(id) === f) this.fetches.delete(id)
    }
  }

  private fetch_forget(id: number): void {
    const old = this.fetches.get(id)
    if (old === undefined) return
    this.fetches.delete(id)
    old.cancelled = true
    old.abort.abort()
    wake(old)
    assert(!this.fetches.has(id), 'a forgotten fetch is gone')
  }

  private live_forget(id: number): void {
    const old = this.lives.get(id)
    if (old === undefined) return
    this.lives.delete(id)
    old.onclose = old.onmessage = old.onopen = null
    old.close(1000)
    assert(!this.lives.has(id), 'a forgotten live connection is gone')
  }

  // The request's body, read from the door a piece at a time: each piece the board takes gives
  // the door room for one more. It is as long as the visitor said, or it fails: never longer.
  private body_stream(id: number, f: Fetching, declared: number | null): ReadableStream {
    assert(declared === null || Number.isSafeInteger(declared), 'a length is whole')
    let read = 0
    return new ReadableStream<Uint8Array>(
      {
        pull: async (controller) => {
          while (f.pieces.length === 0 && !f.done && !f.cancelled) await asleep(f)
          if (f.cancelled) return controller.error(new Error('cancelled'))
          const piece = f.pieces.shift()
          if (piece === undefined && (declared === null || read === declared)) {
            return controller.close()
          }
          read += piece?.length ?? 0
          if (piece === undefined || declared === null || read > declared) {
            f.abort.abort()
            return controller.error(new Error('a body unlike its length'))
          }
          assert(read <= declared, 'a body is never longer than it said')
          controller.enqueue(piece)
          this.act(this.core.local_took(id))
        },
      },
      { highWaterMark: 0 },
    )
  }

  private live(id: number, path: string, headers: Header[]): void {
    this.live_forget(id)
    assert(!this.lives.has(id), 'a live connection opens once')
    const asked = headers.find(([name]) => name === 'sec-websocket-protocol')?.[1]
    const protocols = asked?.split(',').map((one) => one.trim()).filter(Boolean) ?? []
    const named = headers.filter(([name]) => name !== 'sec-websocket-protocol')
    const rest = Object.fromEntries(headers_local(named, null))
    let live: WebSocket

    // A header or protocol the socket will not send ends this one connection, never the board.
    try {
      live = new SocketWithHeaders(`${this.options.local.replace('http', 'ws')}${path}`, {
        headers: rest,
        protocols,
      })
    } catch {
      return this.act(this.core.ws_closed(id, 1002, 'A connection the board cannot open.'))
    }

    live.binaryType = 'arraybuffer'
    this.lives.set(id, live)
    assert(this.lives.get(id) === live, 'the connection is kept by its stream')
    live.onopen = () => this.act(this.core.ws_opened(id, live.protocol || null))
    live.onmessage = (event) => {
      const data = event.data
      this.act(this.core.ws_message(id, typeof data === 'string' ? data : new Uint8Array(data)))
    }
    live.onclose = (event) => {
      if (this.lives.get(id) === live) this.lives.delete(id)
      this.act(this.core.ws_closed(id, event.code, event.reason))
    }
  }
}

// Why the door closed the call, as one plain line: the rule a door says the Mac broke is what
// finds the bug.
export function closed_why(event: { code: number; reason: string }): string {
  const reason = reason_cut(event.reason).replace(/[^\x20-\x7e]/g, ' ').trim()
  return reason === '' ? String(event.code) : `${event.code}: ${reason}`
}

// The length a visitor's body said it has: the board reads no body without one.
function length_declared(headers: readonly Header[]): number | null {
  const text = headers.find(([name]) => name === 'content-length')?.[1]
  if (text === undefined || !/^\d{1,12}$/.test(text)) return null
  const length = Number(text)
  assert(Number.isSafeInteger(length) && length >= 0, 'a length is a whole number')
  return length
}

// The headers the board's listener is sent. A body reaches it in chunks, which lose its length,
// so the length goes in a header of this connection's own; whatever the door sent by that name,
// or any of its own, is left out first. Of the cookies only the door's device cookie goes on, as
// the door already keeps: the plain one of the home network never pairs a device through the door.
export function headers_local(
  headers: readonly Header[],
  length: number | null,
): [string, string][] {
  const kept: [string, string][] = []
  for (const [name, value] of headers) {
    if (name === 'content-length' || name.startsWith('x-relay-')) continue
    if (name !== 'cookie') kept.push([name, value])
    const ours = name === 'cookie' ? cookie_read(value, device_cookie) : null
    if (ours !== null) kept.push(['cookie', `${device_cookie}=${ours}`])
  }
  if (length !== null) kept.push([relay_length_header, String(length)])
  assert(kept.every(([name]) => name !== 'content-length'), 'the length goes by its own name')
  return kept
}

function asleep(f: Fetching): Promise<void> {
  assert(f.wake === null, 'one wait at a time')
  return new Promise((resolve) => {
    f.wake = resolve
  })
}

function wake(f: Fetching): void {
  const woken = f.wake
  f.wake = null
  assert(f.wake === null, 'a wait is woken once')
  woken?.()
}
