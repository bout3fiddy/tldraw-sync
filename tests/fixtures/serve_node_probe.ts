// Run on Node by src/runtime/node.test.ts: the Node server tried as a stranger on the network
// would try it. Prints what it found as one line of JSON; a crash of the server is its exit.

import net from 'node:net'
import { serve_node } from '../../src/runtime/serve_node'

const idle_ms = 300
const body_bytes_max = 1024
// A certificate the test made, for the https server; its WebSocket is let past its trust.
const tls = JSON.parse(process.env.PROBE_TLS!) as { cert: string; key: string }

function probe_serve(secure: boolean) {
  return serve_node<null>(
    {
      port: 0,
      hostname: '127.0.0.1',
      ...(secure ? { tls } : {}),
      max_body_bytes: body_bytes_max,
      async fetch(request, server) {
        const { pathname } = new URL(request.url)
        if (pathname === '/slow') await sleep(100)
        if (pathname === '/never') await new Promise(() => undefined)
        if (pathname === '/big') return new Response('x'.repeat(1 << 20), { status: 403 })
        if (pathname === '/echo') return new Response(await request.text())
        if (pathname === '/live' && server.upgrade(request, { data: null })) return undefined
        return new Response('no', { status: 403 })
      },
      websocket: { max_message_bytes: 1024, open() {}, message() {}, close() {} },
    },
    idle_ms,
  )
}

const server = await probe_serve(false)
const { port } = server

function upgrade_text(path: string, protocol = 'websocket', more: string[] = []): string {
  return [
    `GET ${path} HTTP/1.1`,
    'Host: 127.0.0.1',
    'Connection: Upgrade',
    `Upgrade: ${protocol}`,
    'Sec-WebSocket-Version: 13',
    'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
    ...more,
    '',
    '',
  ].join('\r\n')
}

function open(url: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    socket.addEventListener('open', () => resolve(socket))
    socket.addEventListener('error', reject)
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// What the server says to `text`, and whether it closes the connection itself within `wait_ms`.
function exchange(
  text: string,
  wait_ms: number,
  to = port,
): Promise<{ said: string; closed: boolean }> {
  return new Promise((resolve) => {
    const socket = net.connect(to, '127.0.0.1')
    let said = ''
    const timer = setTimeout(() => {
      socket.destroy()
      resolve({ said, closed: false })
    }, wait_ms)
    socket.on('data', (chunk) => (said += chunk.toString('latin1')))
    socket.on('error', () => undefined)
    socket.on('close', () => {
      clearTimeout(timer)
      resolve({ said, closed: true })
    })
    socket.write(text)
  })
}

// A refused upgrade, read and then reset by its peer; and one reset while its route still works.
async function resets(): Promise<void> {
  for (let round = 0; round < 5; round++) {
    await new Promise<void>((resolve) => {
      const socket = net.connect(port, '127.0.0.1', () => socket.write(upgrade_text('/x')))
      socket.on('error', () => undefined)
      socket.once('data', () => {
        socket.resetAndDestroy()
        resolve()
      })
    })
  }
  const early = net.connect(port, '127.0.0.1', () => {
    early.write(upgrade_text('/slow'))
    setTimeout(() => early.resetAndDestroy(), 20)
  })
  early.on('error', () => undefined)
  await sleep(300)
}

function status(said: string): string {
  return said.split('\r\n')[0] ?? ''
}

await resets()
// An upgrade with a body still to come: Node hands over no connection, and the process ended.
await exchange(upgrade_text('/x', 'websocket', ['Content-Length: 1']), 200)
await exchange(upgrade_text('/x', 'websocket', ['Transfer-Encoding: chunked']), 200)
const alive = (await fetch(`http://127.0.0.1:${port}/`)).status
const refused = await exchange(upgrade_text('/x'), 1000)
const other = await exchange(upgrade_text('/x', 'h2c-not'), 1000)
const big = await exchange(upgrade_text('/big'), 1000)
const over = 'x'.repeat(body_bytes_max * 2)
const chunked = await exchange(
  `POST /echo HTTP/1.1\r\nHost: a\r\nTransfer-Encoding: chunked\r\n\r\n` +
    `${over.length.toString(16)}\r\n${over}\r\n0\r\n\r\n`,
  1000,
)
const stalled = await exchange(
  'POST /echo HTTP/1.1\r\nHost: a\r\nContent-Length: 500\r\n\r\nabc',
  idle_ms * 4,
)

// Stopped with a body stalled, an upgrade its route never answers and a live socket, it stops.
const holders = [net.connect(port, '127.0.0.1'), net.connect(port, '127.0.0.1')]
for (const holder of holders) holder.on('error', () => undefined)
holders[0]!.write('POST /echo HTTP/1.1\r\nHost: a\r\nContent-Length: 500\r\n\r\nabc')
holders[1]!.write(upgrade_text('/never'))
const live = await open(`ws://127.0.0.1:${port}/live`)
await sleep(50)
const stop_began = Date.now()
await server.stop(true)
const stop_ms = Date.now() - stop_began
live.close()

// On https, a connection that never finishes its handshake is closed when silent, and holds no
// stop open, as a certificate's rotation stops the server to start it again.
const secure = await probe_serve(true)
const secure_live = await open(`wss://127.0.0.1:${secure.port}/live`)
secure_live.close()
const silent = await exchange('', idle_ms * 4, secure.port)
const holder = net.connect(secure.port, '127.0.0.1')
holder.on('error', () => undefined)
await sleep(50)
const secure_began = Date.now()
await secure.stop(true)
const secure_stop_ms = Date.now() - secure_began

console.log(
  JSON.stringify({
    alive,
    refused: { status: status(refused.said), closed: refused.closed },
    other: status(other.said),
    big: { status: status(big.said), empty: /content-length: 0\r\n/i.test(big.said) },
    chunked: status(chunked.said),
    stalled_closed: stalled.closed,
    stop_ms,
    port_after_stop: server.port,
    secure: { live: true, silent_closed: silent.closed, stop_ms: secure_stop_ms },
  }),
)
process.exit(0)
