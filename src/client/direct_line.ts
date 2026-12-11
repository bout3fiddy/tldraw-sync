// The page's end of its own line to its computer (direct.ts): one channel, straight between
// the two, that carries every request the page makes and every live connection it opens, as
// streams of frames (shared/relay_visitor.ts) cut into parts the channel takes
// (shared/line_parts.ts). To the rest of the page a request made here is a fetch like any
// other, and a live connection a WebSocket like any other. The line knows nothing of how the
// channel came to be (direct_meet.ts): it is given a way to send a message and told each one
// that arrives, so a test may hold both ends.

import { assert } from '../shared/assert'
import {
  PartsJoiner,
  line_ping,
  line_ping_ms,
  line_silent_ms_max,
  line_word,
  parts_cut,
} from '../shared/line_parts'
import { Lanes, type Lane } from '../shared/line_lanes'
import { headers_crossing, piece_bytes_max, type Header } from '../shared/relay_frames'
import { VisitorCore, type VisitorAction } from '../shared/relay_visitor'

export type PageLineDeps = {
  // One message for the computer, and the channel it goes by (shared/line_lanes.ts). Called
  // only until the line is dropped.
  readonly send: (part: Uint8Array, lane: Lane) => void
  // Whether the line has a second channel, open now, for the live connections it opens: on a
  // line without one everything goes by the first.
  readonly live?: () => boolean
  // The line is over from this side: the channel is to be closed.
  readonly drop: (reason: string) => void
  readonly now_ms: () => number
  // How long an answer may go unread before it is let go: `unread_ms_max`, but for a test.
  readonly unread_ms?: number
}

type Asked = {
  readonly resolve: (response: Response) => void
  readonly reject: (error: Error) => void
  readonly method: string
  readonly body: Blob | null
  sent: number
  sending: boolean
  pulls: number
  answer: ReadableStreamDefaultController<Uint8Array> | null
  // Pieces of the answer the page has not yet read, and how many it has asked for.
  readonly pieces: Uint8Array[]
  wanted: number
  ended: boolean
  // Whether the page has begun to read the answer: one it never reads is let go in time.
  read: boolean
  readonly abort: (() => void) | null
  // Told how much of the body has been handed to the line, as it goes.
  readonly sent_told: ((bytes: number) => void) | null
}

const bodiless = new Set([101, 204, 205, 304])
// An answer the page was handed and never began to read is let go after this long, with the
// stream it holds: a caller that looked only at its status has long since gone on.
export const unread_ms_max = 60_000
// How many requests may wait for a stream on a full line.
const waiting_max = 1024

export class PageLine {
  private readonly core = new VisitorCore()
  // Each channel's parts are its own: the two are not in step with each other.
  private readonly joiners = { board: new PartsJoiner(), live: new PartsJoiner() }
  private readonly lanes = new Lanes()
  private readonly asked = new Map<number, Asked>()
  private readonly sockets = new Map<number, DirectSocket>()
  private heard_ms: number
  private heard_count = 0
  private over = false
  private readonly pinger: ReturnType<typeof setInterval>
  // Requests waiting for a stream on a full line, first come first.
  private readonly waiting: (() => void)[] = []

  constructor(private readonly deps: PageLineDeps) {
    assert(typeof deps.send === 'function', 'a line has a channel to send on')
    this.heard_ms = deps.now_ms()
    this.pinger = setInterval(() => this.ping(), line_ping_ms)
    ;(this.pinger as { unref?: () => void }).unref?.()
  }

  get ended(): boolean {
    return this.over
  }

  get streams_open(): number {
    return this.core.streams_open
  }

  // How many live connections are on the line's second channel: it cannot close under them.
  get live_streams(): number {
    return this.lanes.live_streams
  }

  // Asked now and then: is the computer still there? One silent too long has gone.
  ping(): void {
    if (this.over) return
    // A clock put back makes the line heard "later" than now: it is not silent for that.
    if (this.deps.now_ms() - this.heard_ms > line_silent_ms_max) return this.end('silent')
    this.deps.send(line_ping, 'board')
  }

  // Asked when the page has been away (asleep, out of sight, off the network): is the computer
  // there now? A line that hears nothing in `wait_ms` has gone, and is ended without waiting
  // out a long silence.
  probe(wait_ms: number): void {
    if (this.over) return
    assert(wait_ms > 0 && wait_ms < line_silent_ms_max, 'a probe is quicker than silence')
    const heard = this.heard_count
    this.deps.send(line_ping, 'board')
    const timer = setTimeout(() => {
      if (!this.over && this.heard_count === heard) this.end('silent')
    }, wait_ms)
    ;(timer as { unref?: () => void }).unref?.()
  }

  // One message from the computer, and the channel it came by.
  heard(part: Uint8Array, lane: Lane = 'board'): void {
    if (this.over) return
    assert(part instanceof Uint8Array, 'a message is bytes')
    this.heard_ms = this.deps.now_ms()
    this.heard_count += 1
    const word = line_word(part)

    if (word === 'pong') return
    if (word === 'ping') return this.end('a ping from a computer')

    const whole = this.joiners[lane].take(part)

    if (whole === null) return
    if (!(whole instanceof Uint8Array)) return this.end(whole.refused)

    this.lanes.heard(whole, lane)
    this.act(this.core.from_line(whole))
  }

  // The channel closed, or this side ends the line: every request on it fails, and every live
  // connection closes, as they would had the network gone.
  end(reason: string | null = null): void {
    if (this.over) return
    this.over = true
    clearInterval(this.pinger)
    this.act(this.core.line_closed())
    for (const wake of this.waiting.splice(0)) wake()
    // An answer that had ended whole stays the page's to read out.
    assert([...this.asked.values()].every((asked) => asked.ended), 'only whole answers outlast it')
    assert(this.sockets.size === 0, 'an ended line holds no live connection')
    if (reason !== null) this.deps.drop(reason)
  }

  // A request, as fetch makes one. It fails as fetch does, with a TypeError, when the line
  // cannot carry it: the caller may then make it another way, unless it was already sent.
  async fetch(
    request: Request,
    sent_told: ((bytes: number) => void) | null = null,
    given: Blob | null = null,
  ): Promise<Response> {
    const url = new URL(request.url)
    const method = request.method.toUpperCase()
    const sends = method !== 'GET' && method !== 'HEAD'
    assert(given === null || sends, 'only a request that sends is given a body')
    // A body the caller holds as a blob (`given`: a video, a file) is cut from as it goes, and
    // never read whole. Any other is read before anything is sent.
    const body = sends ? (given ?? (await request.blob())) : null
    const headers = this.headers(request.headers, body)

    // A full line is waited on, as a browser waits for a connection of its few to a server.
    while (this.core.full && !this.over && !request.signal.aborted) {
      if (this.waiting.length >= waiting_max) throw new TypeError('The line is too busy.')
      await new Promise<void>((free) => {
        const wake = () => {
          request.signal.removeEventListener('abort', wake)
          free()
        }
        this.waiting.push(wake)
        request.signal.addEventListener('abort', wake, { once: true })
      })
    }

    if (this.over || request.signal.aborted) throw failure(request.signal)

    const opened = this.core.request(method, url.pathname + url.search, headers, sends)

    if (opened === null) throw new TypeError('The line cannot carry this request.')

    return new Promise<Response>((resolve, reject) => {
      const abort = () => {
        const one = this.asked.get(opened.id)
        if (one === undefined) return
        this.asked.delete(opened.id)
        this.act(this.core.gone(opened.id))
        this.fail(one, failure(request.signal))
      }
      request.signal.addEventListener('abort', abort, { once: true })
      this.asked.set(opened.id, {
        resolve,
        reject,
        method,
        body,
        sent: 0,
        sending: false,
        pulls: 0,
        answer: null,
        pieces: [],
        wanted: 0,
        ended: false,
        read: false,
        abort: () => request.signal.removeEventListener('abort', abort),
        sent_told,
      })
      this.act(opened.actions)
    })
  }

  private headers(sent: Headers, body: Blob | null): Header[] {
    const named: [string, string][] = []
    sent.forEach((value, name) => {
      const lower = name.toLowerCase()
      if (lower !== 'content-length' && lower !== 'x-board-sw') named.push([name, value])
    })
    if (body !== null) {
      if (body.type !== '' && !sent.has('content-type')) named.push(['content-type', body.type])
      named.push(['content-length', String(body.size)])
    }
    const crossing = headers_crossing(named)
    assert(crossing.every(([name]) => name === name.toLowerCase()), 'header names are lower case')
    return crossing
  }

  // A live connection, as `new WebSocket` makes one.
  socket(href: string, protocols: string | string[] = []): DirectSocket {
    const url = new URL(href)
    const list = typeof protocols === 'string' ? [protocols] : protocols
    const headers: Header[] = list.length > 0 ? [['sec-websocket-protocol', list.join(', ')]] : []
    const opened = this.over ? null : this.core.live(url.pathname + url.search, headers)
    const socket = new DirectSocket(href, {
      say: (data) => opened !== null && this.act(this.core.say(opened.id, data)),
      close: (code, reason) => {
        if (opened === null || !this.sockets.delete(opened.id)) return false
        this.act(this.core.gone(opened.id, code, reason))
        return true
      },
    })

    if (opened === null) {
      // As a WebSocket that could not connect: it closes, after its maker has listened.
      queueMicrotask(() => socket.shut(1006, ''))
      return socket
    }

    this.sockets.set(opened.id, socket)
    this.act(opened.actions)
    return socket
  }

  private act(actions: VisitorAction[]): void {
    for (const a of actions) this.one(a)
    // A stream that ended made room: the request that waited longest takes it. The rest are
    // woken as theirs end.
    if (!this.core.full) this.waiting.shift()?.()
  }

  private one(a: VisitorAction): void {
    if (a.kind === 'line') {
      if (this.over) return
      const lane = this.lanes.sent(a.bytes, this.deps.live?.() === true)
      for (const part of parts_cut(a.bytes)) this.deps.send(part, lane)
      return
    }
    if (a.kind === 'leave') return this.end(a.reason)

    const asked = this.asked.get(a.id)
    const socket = this.sockets.get(a.id)

    switch (a.kind) {
      case 'pull':
        if (asked !== undefined) this.body_send(a.id, asked)
        return
      case 'head':
        if (asked !== undefined) this.answer_begin(a.id, asked, a.status, a.headers)
        return
      case 'piece':
        if (asked === undefined) return
        asked.pieces.push(a.bytes)
        return this.answer_feed(a.id, asked)
      case 'end':
        if (asked === undefined) return
        asked.ended = true
        return this.answer_feed(a.id, asked)
      case 'fail':
        if (asked === undefined) return
        this.asked.delete(a.id)
        return this.fail(asked, new TypeError('The request failed on the line.'))
      case 'accept':
        return socket?.opened(a.protocol)
      case 'live':
        return socket?.told(a.data)
      case 'shut':
        if (socket === undefined) return
        this.sockets.delete(a.id)
        return socket.shut(a.code, a.reason)
    }
  }

  private fail(asked: Asked, error: Error): void {
    asked.abort?.()
    asked.reject(error)
    try {
      asked.answer?.error(error)
    } catch {
      // The page already closed the answer.
    }
  }

  // The next piece of a request's body, each time the computer has room: read from the blob
  // only then, so a large upload is never held twice.
  private body_send(id: number, asked: Asked): void {
    asked.pulls += 1
    if (asked.sending) return
    asked.sending = true

    const next = async (): Promise<void> => {
      while (asked.pulls > 0 && this.asked.get(id) === asked) {
        asked.pulls -= 1
        const body = asked.body
        if (body === null || asked.sent >= body.size) {
          this.act(this.core.done(id))
          break
        }
        const piece = body.slice(asked.sent, asked.sent + piece_bytes_max)
        asked.sent += piece.size
        const bytes = new Uint8Array(await piece.arrayBuffer())
        if (this.asked.get(id) !== asked) break
        this.act(this.core.piece(id, bytes))
        asked.sent_told?.(asked.sent)
      }
      asked.sending = false
    }

    void next().catch(() => {
      if (this.asked.get(id) !== asked) return
      this.asked.delete(id)
      this.act(this.core.gone(id))
      this.fail(asked, new TypeError('The body could not be read.'))
    })
  }

  private answer_begin(id: number, asked: Asked, status: number, headers: Header[]): void {
    const empty = bodiless.has(status) || asked.method === 'HEAD'
    const stream = new ReadableStream<Uint8Array>(
      {
        start: (controller) => {
          asked.answer = controller
        },
        pull: () => {
          asked.read = true
          asked.wanted += 1
          this.answer_feed(id, asked)
        },
        cancel: () => {
          if (this.asked.get(id) !== asked) return
          this.asked.delete(id)
          asked.abort?.()
          this.act(this.core.gone(id))
        },
      },
      { highWaterMark: 0 },
    )
    const named = headers.map(([name, value]): [string, string] => [name, value])
    const init = { status, headers: named }
    asked.resolve(new Response(empty ? null : stream, init))
    if (!empty) this.unread_watch(id, asked)
    // An answer with no body to read still ends, and whatever came of it is let go.
    if (empty) asked.wanted = Number.MAX_SAFE_INTEGER
    this.answer_feed(id, asked)
  }

  // An answer handed over and never read holds a stream, and what has arrived of it, for as
  // long as the line lasts: it is let go once it is plain that nobody is reading.
  private unread_watch(id: number, asked: Asked): void {
    const timer = setTimeout(() => {
      if (asked.read || this.asked.get(id) !== asked) return
      this.asked.delete(id)
      asked.abort?.()
      asked.pieces.length = 0
      this.act(this.core.gone(id))
      this.fail(asked, new TypeError('The answer was never read.'))
    }, this.deps.unread_ms ?? unread_ms_max)
    ;(timer as { unref?: () => void }).unref?.()
  }

  // Hands the page each piece it has asked for, and tells the computer of the room: an answer
  // the page reads slowly is sent slowly, however large.
  private answer_feed(id: number, asked: Asked): void {
    if (asked.answer === null || this.asked.get(id) !== asked) return

    while (asked.wanted > 0 && asked.pieces.length > 0) {
      const piece = asked.pieces.shift()!
      asked.wanted -= 1
      if (asked.wanted < Number.MAX_SAFE_INTEGER / 2) asked.answer.enqueue(piece)
      this.act(this.core.took(id))
    }

    if (asked.ended && asked.pieces.length === 0) {
      this.asked.delete(id)
      asked.abort?.()
      try {
        asked.answer.close()
      } catch {
        // An answer with no body has no stream to close.
      }
    }
  }
}

// A live connection that cannot be made, as a WebSocket that could not connect: it closes
// once its maker has listened, and nothing was sent anywhere.
export function socket_unmade(href: string): DirectSocket {
  const socket = new DirectSocket(href, { say: () => undefined, close: () => false })
  queueMicrotask(() => socket.shut(1006, ''))
  assert(socket.readyState === socket.CONNECTING, 'it fails after it is handed over')
  return socket
}

function failure(signal: AbortSignal): Error {
  if (signal.aborted) return new DOMException('The request was given up.', 'AbortError')
  return new TypeError('The line is gone.')
}

type SocketDeps = {
  readonly say: (data: string | Uint8Array) => void
  // False when the connection was already over.
  readonly close: (code: number, reason: string) => boolean
}

type Listener = ((event: Event) => void) | null

// A live connection on the line, as a page knows a WebSocket: the same states, the same events,
// in the same order.
export class DirectSocket extends EventTarget {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3
  readonly CONNECTING = 0
  readonly OPEN = 1
  readonly CLOSING = 2
  readonly CLOSED = 3
  readyState = 0
  protocol = ''
  binaryType: 'blob' | 'arraybuffer' = 'blob'
  readonly extensions = ''
  readonly bufferedAmount = 0
  onopen: Listener = null
  onmessage: Listener = null
  onclose: Listener = null
  onerror: Listener = null

  constructor(
    readonly url: string,
    private readonly deps: SocketDeps,
  ) {
    super()
    assert(url.length > 0, 'a connection has an address')
  }

  send(data: string | ArrayBufferLike | ArrayBufferView | Blob): void {
    if (this.readyState === 0) throw new DOMException('Still connecting.', 'InvalidStateError')
    if (this.readyState !== 1) return
    if (typeof data === 'string') return this.deps.say(data)
    if (data instanceof Blob) {
      void data.arrayBuffer().then((bytes) => {
        if (this.readyState === 1) this.deps.say(new Uint8Array(bytes))
      })
      return
    }
    if (ArrayBuffer.isView(data)) {
      return this.deps.say(new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice())
    }
    this.deps.say(new Uint8Array(data).slice())
  }

  close(code = 1000, reason = ''): void {
    if (code !== 1000 && (code < 3000 || code > 4999)) {
      throw new DOMException('A page closes with 1000, or 3000 to 4999.', 'InvalidAccessError')
    }
    if (this.readyState >= 2) return
    const was_open = this.readyState === 1
    this.readyState = 2
    this.deps.close(code, reason)
    // The far side is told; this side is closed once the page has gone on.
    queueMicrotask(() => this.shut(was_open ? code : 1006, was_open ? reason : ''))
  }

  // The line's side of the connection.

  opened(protocol: string | null): void {
    if (this.readyState !== 0) return
    this.readyState = 1
    this.protocol = protocol ?? ''
    this.tell('open', new Event('open'))
  }

  told(data: string | Uint8Array): void {
    if (this.readyState !== 1) return
    const whole = typeof data === 'string' ? data : (data.slice().buffer as ArrayBuffer)
    const blob = typeof whole !== 'string' && this.binaryType === 'blob'
    const shown = blob ? new Blob([whole]) : whole
    this.tell('message', new MessageEvent('message', { data: shown }))
  }

  shut(code: number, reason: string): void {
    if (this.readyState === 3) return
    const clean = this.readyState !== 0 && code !== 1006
    this.readyState = 3
    if (!clean) this.tell('error', new Event('error'))
    this.tell('close', new CloseEvent('close', { code, reason, wasClean: clean }))
  }

  private tell(name: 'open' | 'message' | 'close' | 'error', event: Event): void {
    assert(event.type === name, 'an event is told by its own name')
    // What a listener throws is its own: the line goes on to tell the others, as a browser does.
    try {
      this[`on${name}`]?.call(this, event)
    } catch (error) {
      globalThis.reportError?.(error)
    }
    this.dispatchEvent(event)
  }
}
