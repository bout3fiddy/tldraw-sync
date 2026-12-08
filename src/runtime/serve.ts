// The board's server: pages, routes and live sync over WebSockets, on Bun's own server where it
// runs and on Node's http with the ws package otherwise. Both give the routes the same Request,
// and the sync room the same socket: the few members the board uses, and no more.

import { assert } from '../shared/assert'
import { serve_node } from './serve_node'

export type ServerSocket<T> = {
  readonly data: T
  readonly readyState: number
  send(message: string, compress?: boolean): number
  close(code?: number, reason?: string): void
}

export type Server<T> = {
  readonly port: number
  readonly hostname: string | undefined
  // From inside `fetch` only: true when the request asked for a WebSocket and will get one.
  upgrade(request: Request, options: { data: T }): boolean
  // The address the connection came from, never one the request names.
  requestIP(request: Request): { address: string } | null
  stop(close_active?: boolean): Promise<void>
}

export type ServeOptions<T> = {
  port: number
  hostname?: string
  tls?: { cert: string; key: string }
  // A body larger is refused before `fetch` sees it.
  max_body_bytes: number
  fetch(request: Request, server: Server<T>): Response | undefined | Promise<Response | undefined>
  websocket: {
    max_message_bytes: number
    open(socket: ServerSocket<T>): void
    message(socket: ServerSocket<T>, message: string | Buffer): void
    close(socket: ServerSocket<T>): void
  }
}

type BunServe = <T>(options: object) => Server<T>
const bun = (globalThis as { Bun?: { serve: BunServe } }).Bun

// Listening when it resolves; a port in use rejects with EADDRINUSE, as on both runtimes.
export async function serve<T>(options: ServeOptions<T>): Promise<Server<T>> {
  assert(Number.isInteger(options.port) && options.port >= 0, 'a port, or 0 for any')
  assert(options.max_body_bytes > 0, 'a body has a bound')
  const server = bun === undefined ? await serve_node(options) : serve_bun(options, bun.serve)
  assert(options.port === 0 || server.port === options.port, 'the server listens where asked')
  return server
}

function serve_bun<T>(options: ServeOptions<T>, bun_serve: BunServe): Server<T> {
  const { websocket } = options
  return bun_serve<T>({
    port: options.port,
    hostname: options.hostname,
    ...(options.tls ? { tls: options.tls } : {}),
    maxRequestBodySize: options.max_body_bytes,
    fetch: options.fetch,
    websocket: {
      maxPayloadLength: websocket.max_message_bytes,
      // One compressor for all sockets, reset after each message: no memory held per socket.
      perMessageDeflate: { compress: 'shared', decompress: 'shared' },
      open: websocket.open,
      message: websocket.message,
      close: websocket.close,
    },
  })
}
