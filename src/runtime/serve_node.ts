// The board's server on Node: node:http (https with a certificate) turned into the Request and
// Response the routes take, and the ws package for live sync, shaped as Bun gives them. Bun runs
// its own server instead (serve.ts).

import http from 'node:http'
import https from 'node:https'
import type { AddressInfo, Socket } from 'node:net'
import { type Duplex, Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import { assert } from '../shared/assert'
import type { ServeOptions, Server, ServerSocket } from './serve'

// An upgrade asked for, held until `fetch` says whether to take it.
type Upgrade<T> = { taken: { data: T } | null }

const header_bytes_max = 64 * 1024
// Bun's own bounds, kept here: a connection silent this long is closed, and a WebSocket whose peer
// stops answering pings is closed within twice this.
const connection_idle_ms = 10_000
const socket_heard_ms = 60_000
// A peer this far behind in reading has stopped; it is let go, and opens afresh.
const socket_backlog_bytes_max = 16 * 1024 * 1024
// A refused upgrade is answered from memory; a longer answer goes without its body.
const refusal_bytes_max = 64 * 1024

export async function serve_node<T>(
  options: ServeOptions<T>,
  idle_ms = connection_idle_ms,
): Promise<Server<T>> {
  const server = new NodeServer(options, idle_ms)
  await server.listen()
  return server
}

class NodeServer<T> implements Server<T> {
  readonly hostname: string
  private readonly secure: boolean
  private readonly addresses = new WeakMap<Request, string>()
  private readonly upgrades = new WeakMap<Request, Upgrade<T>>()
  // Bodies that passed their bound: the request is refused, whatever its route made of it.
  private readonly over = new WeakSet<http.IncomingMessage>()
  // Every connection open, from its first byte: one still in its TLS handshake is not yet known
  // to the http server, and would hold `stop` open.
  private readonly connections = new Set<Socket>()
  private readonly live = new Set<WebSocket>()
  // Live sockets heard from since the last ping.
  private readonly heard = new WeakSet<WebSocket>()
  private readonly sockets: WebSocketServer
  private readonly listener: http.Server
  private bound_port = 0
  private heartbeat: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly options: ServeOptions<T>,
    private readonly idle_ms: number,
  ) {
    this.secure = options.tls !== undefined
    this.hostname = options.hostname ?? '0.0.0.0'
    this.sockets = new WebSocketServer({
      noServer: true,
      maxPayload: options.websocket.max_message_bytes,
      // Compressed when the board asks, whatever its size, and nothing kept between messages.
      perMessageDeflate: {
        threshold: 0,
        serverNoContextTakeover: true,
        clientNoContextTakeover: true,
      },
    })
    // A video may take long to arrive; Bun ends no request for its length either.
    const limits = { maxHeaderSize: header_bytes_max, requestTimeout: 0 }
    const tls = options.tls && { handshakeTimeout: idle_ms, ...options.tls }
    this.listener = tls ? https.createServer({ ...limits, ...tls }) : http.createServer(limits)
    this.listener.on('connection', (connection: Socket) => {
      this.connections.add(connection)
      connection.once('close', () => this.connections.delete(connection))
    })
    // Silent for its length, a connection is closed; a request still being sent keeps it open.
    this.listener.timeout = idle_ms
    this.listener.on('request', (incoming, outgoing) => {
      this.handle(incoming, outgoing).catch(() => {
        // Begun, an answer is cut off rather than ended as if whole.
        if (outgoing.headersSent) outgoing.destroy()
        else outgoing.writeHead(this.over.has(incoming) ? 413 : 500, { connection: 'close' }).end()
      })
    })
    this.listener.on('upgrade', (incoming, socket: Duplex, head) => {
      this.upgrade_handle(incoming, socket, head)
    })
  }

  get port(): number {
    return this.bound_port
  }

  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.listener.once('error', reject)
      this.listener.listen(this.options.port, this.hostname, () => {
        this.listener.off('error', reject)
        this.bound_port = (this.listener.address() as AddressInfo).port
        this.heartbeat = setInterval(() => this.sockets_ping(), socket_heard_ms)
        this.heartbeat.unref()
        resolve()
      })
    })
  }

  upgrade(request: Request, { data }: { data: T }): boolean {
    const upgrade = this.upgrades.get(request)

    if (upgrade === undefined || upgrade.taken !== null) return false

    upgrade.taken = { data }
    return true
  }

  requestIP(request: Request): { address: string } | null {
    const address = this.addresses.get(request)
    return address === undefined ? null : { address }
  }

  stop(close_active = false): Promise<void> {
    if (this.heartbeat !== null) clearInterval(this.heartbeat)
    this.heartbeat = null
    return new Promise((resolve) => {
      this.listener.close(() => resolve())
      if (!close_active) return

      for (const socket of this.live) socket.terminate()
      for (const connection of this.connections) connection.destroy()
    })
  }

  private request_make(incoming: http.IncomingMessage, body: boolean, signal?: AbortSignal) {
    const headers = new Headers()

    for (let at = 0; at + 1 < incoming.rawHeaders.length; at += 2) {
      headers.append(incoming.rawHeaders[at]!, incoming.rawHeaders[at + 1]!)
    }

    const host = incoming.headers.host ?? `${this.hostname}:${this.port}`
    const url = `${this.secure ? 'https' : 'http'}://${host}${incoming.url ?? '/'}`
    const sent = body_stream(incoming, this.options.max_body_bytes, () => this.over.add(incoming))
    const request = new Request(url, {
      method: incoming.method,
      headers,
      signal,
      ...(body ? { body: sent, duplex: 'half' } : {}),
    } as RequestInit)
    this.addresses.set(request, address_plain(incoming.socket.remoteAddress))
    return request
  }

  private async handle(incoming: http.IncomingMessage, outgoing: http.ServerResponse) {
    const length = Number(incoming.headers['content-length'] ?? 0)

    if (length > this.options.max_body_bytes) {
      outgoing.writeHead(413, { connection: 'close' }).end()
      return
    }

    // A request whose page has gone is told so, as Bun tells it, while it is still worked on.
    const gone = new AbortController()
    outgoing.on('close', () => {
      if (!outgoing.writableFinished) gone.abort()
    })
    const body = incoming.method !== 'GET' && incoming.method !== 'HEAD'
    let request: Request

    try {
      request = this.request_make(incoming, body, gone.signal)
    } catch {
      outgoing.writeHead(400).end()
      return
    }

    const answered = await this.options.fetch(request, this)
    const response = answered ?? new Response(null, { status: 400 })

    if (this.over.has(incoming)) {
      await response.body?.cancel()
      outgoing.writeHead(413, { connection: 'close' }).end()
      return
    }

    await response_send(response, outgoing, incoming.method === 'HEAD')
  }

  private upgrade_handle(incoming: http.IncomingMessage, stream: Duplex, head: Buffer) {
    // Node hands the connection over with no handler for its errors: a peer that reset it would
    // end the process.
    stream.on('error', () => stream.destroy())

    // A handshake has no body. Node hands over an upgrade whose body is still coming as a stream
    // that is not the connection, with no address and no timer: it is closed, and its connection.
    const bodied =
      incoming.headers['transfer-encoding'] !== undefined ||
      Number(incoming.headers['content-length'] ?? 0) !== 0
    if (bodied || stream !== incoming.socket) {
      stream.destroy()
      incoming.socket.destroy()
      return
    }

    // Until it is a WebSocket it is closed when silent, as any connection is.
    const socket = stream as Socket
    socket.setTimeout(this.idle_ms, () => socket.destroy())
    let request: Request

    try {
      request = this.request_make(incoming, false)
    } catch {
      void refusal_send(socket, undefined)
      return
    }

    // Only a WebSocket is taken; any other upgrade is refused before a route sees it.
    if (incoming.headers.upgrade?.toLowerCase() !== 'websocket') {
      void refusal_send(socket, undefined)
      return
    }

    const upgrade: Upgrade<T> = { taken: null }
    this.upgrades.set(request, upgrade)
    Promise.resolve()
      .then(() => this.options.fetch(request, this))
      .then((response) => {
        if (upgrade.taken === null) return refusal_send(socket, response)

        const { data } = upgrade.taken
        this.sockets.handleUpgrade(incoming, socket, head, (open) => this.socket_open(open, data))
      })
      .catch(() => socket.destroy())
  }

  private socket_open(socket: WebSocket, data: T) {
    const { websocket } = this.options
    this.live.add(socket)
    this.heard.add(socket)
    const wrapped = socket_wrap(socket, data)
    socket.on('message', (message: RawData, binary: boolean) => {
      this.heard.add(socket)
      const bytes = Buffer.isBuffer(message)
        ? message
        : Array.isArray(message) ? Buffer.concat(message) : Buffer.from(message)
      websocket.message(wrapped, binary ? bytes : bytes.toString('utf8'))
    })
    socket.on('pong', () => this.heard.add(socket))
    socket.on('close', () => {
      this.live.delete(socket)
      websocket.close(wrapped)
    })
    socket.on('error', () => socket.terminate())
    websocket.open(wrapped)
  }

  // A peer gone without a word, as a computer asleep, leaves its socket open; one not heard from
  // since the last ping is closed, so its member can come back.
  private sockets_ping() {
    for (const socket of this.live) {
      if (!this.heard.has(socket)) {
        socket.terminate()
        continue
      }
      this.heard.delete(socket)
      socket.ping()
    }
  }
}

function socket_wrap<T>(socket: WebSocket, data: T): ServerSocket<T> {
  return {
    data,
    get readyState() {
      return socket.readyState
    },
    send(message, compress = false) {
      if (socket.readyState !== socket.OPEN) return 0

      if (socket.bufferedAmount > socket_backlog_bytes_max) {
        socket.terminate()
        return 0
      }

      socket.send(message, { compress })
      return Buffer.byteLength(message)
    },
    close(code, reason) {
      if (socket.readyState >= socket.CLOSING) return

      socket.close(code, reason)
    },
  }
}

// What came, stopped where it passes the bound, as Bun stops it.
function body_stream(
  incoming: http.IncomingMessage,
  bytes_max: number,
  on_over: () => void,
): ReadableStream {
  let seen = 0
  const bound = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      seen += chunk.byteLength
      if (seen <= bytes_max) return controller.enqueue(chunk)

      on_over()
      controller.error(new Error('The body is larger than allowed.'))
    },
  })
  return (Readable.toWeb(incoming) as unknown as ReadableStream<Uint8Array>).pipeThrough(bound)
}

async function response_send(response: Response, outgoing: http.ServerResponse, head: boolean) {
  const cookies = response.headers.getSetCookie()
  const headers: Record<string, string | string[]> = {}

  for (const [name, value] of response.headers) {
    if (name !== 'set-cookie') headers[name] = value
  }

  if (cookies.length > 0) headers['set-cookie'] = cookies

  outgoing.writeHead(response.status, response.statusText || undefined, headers)

  if (response.body === null || head) {
    outgoing.end()
    return
  }

  // A page that has gone ends what was being sent to it; that is no error of the board's.
  await pipeline(Readable.fromWeb(response.body as never), outgoing).catch(() => undefined)
}

// A refused upgrade is answered on the bare connection, which is then closed: nothing more is
// read from it.
async function refusal_send(socket: Socket, response: Response | undefined) {
  const status = response?.status ?? 400
  assert(status !== 101, 'a refused upgrade is not switched')
  const body = response === undefined ? Buffer.alloc(0) : await body_bounded(response)
  const lines = [`HTTP/1.1 ${status} ${http.STATUS_CODES[status] ?? ''}`]
  response?.headers.forEach((value, name) => {
    if (name !== 'content-length' && name !== 'connection') lines.push(`${name}: ${value}`)
  })
  lines.push(`content-length: ${body.byteLength}`, 'connection: close', '', '')
  socket.end(Buffer.concat([Buffer.from(lines.join('\r\n')), body]), () => socket.destroy())
}

// The body whole when it is short, as a refusal is; nothing when it is longer.
async function body_bounded(response: Response): Promise<Buffer> {
  if (response.body === null) return Buffer.alloc(0)

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let seen = 0

  for (;;) {
    const { done, value } = await reader.read()
    if (done) return Buffer.concat(chunks)

    seen += value.byteLength
    if (seen > refusal_bytes_max) {
      await reader.cancel()
      return Buffer.alloc(0)
    }
    chunks.push(value)
  }
}

// Node names an IPv4 peer of a socket open to both as ::ffff:a.b.c.d; Bun names it a.b.c.d.
function address_plain(address: string | undefined): string {
  if (address === undefined) return ''

  return address.startsWith('::ffff:') && address.includes('.') ? address.slice(7) : address
}
