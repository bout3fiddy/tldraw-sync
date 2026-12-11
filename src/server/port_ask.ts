// How this computer really asks its home router for a way in (port_map.ts): which router its
// traffic leaves by, a datagram to it and its answer, a search of the home network. Kept apart
// so the asking itself can be tested against a router the test holds.

import { execFile } from 'node:child_process'
import dgram from 'node:dgram'
import { assert } from '../shared/assert'
import type { PortMapDeps, Route } from './port_map'

const route_wait_ms = 2000
const answers_max = 32
const answer_bytes_max = 4096
const search_to = { address: '239.255.255.250', port: 1900 } as const

const ipv4 = /^\d{1,3}(\.\d{1,3}){3}$/

function said(command: string, args: string[]): Promise<string> {
  assert(command.startsWith('/'), 'a program is run by its whole path')
  assert(args.length > 0 && args.length <= 8, 'a few plain words')
  return new Promise((done) => {
    execFile(command, args, { timeout: route_wait_ms, encoding: 'utf8' }, (error, out) => {
      done(error === null ? out : '')
    })
  })
}

// The address this computer has toward `gateway`: no datagram is sent to learn it.
function local_toward(gateway: string): Promise<string | null> {
  assert(ipv4.test(gateway), 'a router has an IPv4 address')
  return new Promise((done) => {
    const socket = dgram.createSocket('udp4')
    socket.once('error', () => {
      socket.close()
      done(null)
    })
    socket.connect(9, gateway, () => {
      const { address } = socket.address()
      socket.close()
      done(ipv4.test(address) ? address : null)
    })
  })
}

export async function route_read(platform: string = process.platform): Promise<Route | null> {
  assert(typeof platform === 'string', 'a platform is named')
  const out =
    platform === 'darwin'
      ? await said('/sbin/route', ['-n', 'get', 'default'])
      : await said('/sbin/ip', ['-4', 'route', 'show', 'default'])
  const gateway = route_gateway(out)
  if (gateway === null) return null
  const local = await local_toward(gateway)
  return local === null ? null : { gateway, local }
}

// The router named by `route -n get default` (macOS) or `ip route show default` (Linux).
export function route_gateway(out: string): string | null {
  assert(typeof out === 'string', 'what a program said is text')
  const named = /^\s*gateway:\s*(\S+)\s*$/m.exec(out)?.[1] ?? /^default via (\S+)/m.exec(out)?.[1]
  return named !== undefined && ipv4.test(named) ? named : null
}

function udp(host: string, port: number, bytes: Uint8Array, wait_ms: number) {
  assert(ipv4.test(host) && port > 0 && port <= 0xffff, 'a router and its port')
  assert(wait_ms > 0 && wait_ms <= 5000, 'a router answers soon or not at all')
  return new Promise<Uint8Array | null>((done) => {
    const socket = dgram.createSocket('udp4')
    const end = (answer: Uint8Array | null) => {
      clearTimeout(timer)
      socket.removeAllListeners()
      socket.on('error', () => undefined)
      socket.close()
      done(answer)
    }
    const timer = setTimeout(() => end(null), wait_ms)
    socket.on('error', () => end(null))
    // Only the router asked is heard: anything else on the network may send here too.
    socket.on('message', (message, from) => {
      if (from.address === host && from.port === port) end(new Uint8Array(message))
    })
    socket.send(bytes, port, host, (error) => {
      if (error) end(null)
    })
  })
}

// The router is asked itself, and so is the whole home network, as some routers answer only
// the one and some only the other; macOS lets a program ask the whole network only once the
// person has allowed it to, so that asking may fail, and is let fail. Only what the router
// itself answers is heard.
function search(gateway: string, bytes: Uint8Array, wait_ms: number) {
  assert(ipv4.test(gateway), 'a router has an IPv4 address')
  assert(wait_ms > 0 && wait_ms <= 5000, 'a search is short')
  assert(bytes.length > 0 && bytes.length <= answer_bytes_max, 'a search is one small datagram')
  return new Promise<string[]>((done) => {
    const socket = dgram.createSocket('udp4')
    const answers: string[] = []
    const all = `${search_to.address}:${search_to.port}`
    const direct = new TextDecoder().decode(bytes).replace(all, `${gateway}:${search_to.port}`)
    const end = () => {
      clearTimeout(timer)
      socket.removeAllListeners()
      socket.on('error', () => undefined)
      socket.close()
      done(answers)
    }
    const timer = setTimeout(end, wait_ms)
    socket.on('error', end)
    socket.on('message', (message, from) => {
      if (from.address !== gateway) return
      if (answers.length >= answers_max || message.length > answer_bytes_max) return
      answers.push(message.toString('latin1'))
    })
    socket.send(direct, search_to.port, gateway, (error) => {
      if (error) return end()
      socket.send(bytes, search_to.port, search_to.address, () => undefined)
    })
  })
}

export function port_map_deps(log: (line: string) => void): PortMapDeps {
  assert(typeof log === 'function', 'what is found is said')
  assert(typeof fetch === 'function' && typeof crypto === 'object', 'the platform is here')
  return {
    route: () => route_read(),
    udp,
    search,
    fetch: (url, init) => fetch(url, init),
    nonce: () => crypto.getRandomValues(new Uint8Array(12)),
    now_ms: () => Date.now(),
    log,
  }
}
