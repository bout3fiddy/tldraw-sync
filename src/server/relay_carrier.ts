// What one line carries, taken to this board's own relay listener on loopback (http.ts,
// relay_origin): each stream RelayClientCore opens becomes a request, or a live connection,
// there, and each answer goes back down the line as frames. The line is the connection to the
// handshake (relay_client.ts), or a device's own channel straight to this computer (direct.ts): the
// listener treats both as from elsewhere, and checks the device again.

import { assert, AssertionError } from '../shared/assert'
import {
  cookie_read,
  device_cookie,
  piece_bytes_max,
  relay_length_header,
  streams_max,
  type Header,
} from '../shared/relay_frames'
import { RelayClientCore, type ClientAction } from './relay_client_core'

export type CarrierOptions = {
  // The relay listener, http://127.0.0.1:<port>.
  readonly local: string
  // A frame for the far side of the line. Called only while the line is up.
  readonly send: (bytes: Uint8Array) => void
  // The far side broke the rules of its frames: the line is to be dropped. What it carried has
  // already ended here.
  readonly left: (reason: string) => void
  // The headers a stream reaches the listener with, from those the far side sent: a line that
  // knows who is at its far end says so here. As sent, when not given.
  readonly head?: (headers: Header[]) => Header[]
  // How many streams are taken at once, where more than the far side may open
  // (relay_client_core.ts): a line of two channels.
  readonly streams?: number
}

// Bun's WebSocket and Node's take headers as well, which the browser's type does not know.
type SocketOptions = { headers?: Record<string, string>; protocols?: string[] }
const SocketWithHeaders = WebSocket as unknown as new (url: string, o: SocketOptions) => WebSocket

type Fetching = {
  readonly abort: AbortController
  readonly pieces: Uint8Array[]
  done: boolean
  cancelled: boolean
  wake: (() => void) | null
}

export class RelayCarrier {
  readonly core: RelayClientCore
  private readonly fetches = new Map<number, Fetching>()
  private readonly lives = new Map<number, WebSocket>()

  constructor(private readonly options: CarrierOptions) {
    assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(options.local), 'the relay listener is on loopback')
    assert(typeof options.send === 'function', 'a carrier has a line to answer on')
    this.core = new RelayClientCore(options.streams)
  }

  // A frame from the far side. One the runtime chokes on ends the line, not the board: a failed
  // assertion is a bug here and still stops everything.
  heard(bytes: Uint8Array): void {
    assert(bytes instanceof Uint8Array, 'a frame is bytes')
    try {
      this.act(this.core.from_handshake(bytes))
    } catch (error) {
      if (error instanceof AssertionError) throw error
      this.act(this.core.handshake_closed())
      this.options.left((error as Error).message.slice(0, 200))
    }
  }

  // The line is over, however it ended: what it carried ends with it.
  closed(): void {
    this.act(this.core.handshake_closed())
    assert(this.core.streams_open === 0, 'nothing is carried without its line')
    assert(this.fetches.size === 0, 'no request outlives its line')
  }

  act(actions: ClientAction[]): void {
    assert(Array.isArray(actions), 'the core says what to do as a list')
    const only_handshake = actions.every((a) => a.kind === 'handshake')
    assert(actions.length <= 2 * streams_max + 1 || only_handshake, 'few acts')
    for (const a of actions) this.one(a)
  }

  private one(a: ClientAction): void {
    const streamed = a.kind === 'leave' || a.kind === 'handshake' || Number.isInteger(a.id)
    assert(streamed, 'an act has a stream')
    switch (a.kind) {
      case 'handshake':
        this.options.send(a.bytes)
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
        this.options.left(a.reason)
        return
    }
  }

  private async fetch(id: number, method: string, path: string, headers: Header[], sent: boolean) {
    // A handshake server woken from sleep counts its streams from one again: one of the same number
    // that is still finishing here is over, as far as the handshake server knows.
    this.fetch_forget(id)
    assert(!this.fetches.has(id), 'a stream is fetched once')
    assert(path.startsWith('/') && !path.startsWith('//'), 'a path stays at the listener')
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
        headers: headers_local(this.head(headers), sent ? declared : null),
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

      // Let go of before the far side is told: telling it may end the line under this.
      this.fetch_done(id, f)
      if (!f.cancelled) this.act(this.core.local_end(id))
    } catch {
      this.fetch_done(id, f)
      if (!f.cancelled) this.act(this.core.local_failed(id))
    } finally {
      this.fetch_done(id, f)
      // An answer that ended before its request's body did: the rest of the body is not
      // waited for, and the connection it was being sent on is not used again half-written.
      if (!f.done && !f.cancelled) {
        f.cancelled = true
        f.abort.abort()
        wake(f)
      }
    }
  }

  private fetch_done(id: number, f: Fetching): void {
    if (this.fetches.get(id) === f) this.fetches.delete(id)
    assert(this.fetches.get(id) !== f, 'a fetch that is done is not kept')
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

  // The request's body, read from the handshake server a piece at a time: each piece the board
  // takes gives the handshake server room for one more. It is as long as the visitor said, or it
  // fails: never longer.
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
    assert(path.startsWith('/') && !path.startsWith('//'), 'a path stays at the listener')
    const stamped = this.head(headers)
    const asked = stamped.find(([name]) => name === 'sec-websocket-protocol')?.[1]
    const protocols = asked?.split(',').map((one) => one.trim()).filter(Boolean) ?? []
    const named = stamped.filter(([name]) => name !== 'sec-websocket-protocol')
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

  private head(headers: Header[]): Header[] {
    const stamped = this.options.head?.(headers) ?? headers
    assert(Array.isArray(stamped), 'headers stay a list')
    assert(stamped.every(([name]) => !name.startsWith('x-relay-')), 'none of this side own names')
    return stamped
  }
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
// so the length goes in a header of this connection's own; whatever the handshake server sent by
// that name, or any of its own, is left out first. Of the cookies only the handshake server's
// device cookie goes on, as the handshake server already keeps: the plain one of the home network
// never pairs a device through the handshake server.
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
