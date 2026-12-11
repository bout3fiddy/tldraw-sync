// What the command line does on this machine, as opposed to over HTTP: find the repository,
// build the client when its sources changed, pick a port, start the board in the background,
// and open a browser.

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert } from '../shared/assert'
import { run_sync } from '../runtime/runtime'
import { https_port_offset } from '../server/own_https'

// The command runs from any folder, through a link; every path is relative to its folder: the
// repository, from this file in src/cli, or an install, from the one built file in lib/ that a
// release holds in its place (`bun run build:cli`).
const module_file = fileURLToPath(import.meta.url)
export const built = !module_file.endsWith('.ts')
export const repo_root = path.resolve(path.dirname(module_file), built ? '..' : '../..')
export const static_directory = path.join(repo_root, 'dist')
export const cli_entry = built ? module_file : path.join(repo_root, 'src', 'cli', 'main.ts')

export function data_directory(): string {
  return path.resolve(process.env.BOARD_DATA_DIR ?? path.join(repo_root, 'data'))
}

export function log_file(directory: string): string {
  return path.join(directory, 'server.log')
}

// A release holds what it runs; the repository needs its packages installed.
export function installed(): boolean {
  return built || fs.existsSync(path.join(repo_root, 'node_modules', 'tldraw', 'package.json'))
}

// Everything the client build reads. A build is needed when any of it is newer than the last
// build, which covers a `git pull` as well as an edit.
const build_inputs = ['index.html', 'vite.config.ts', 'package.json', 'bun.lock', 'public',
  'src/client', 'src/shared']
const build_input_files_count_max = 10_000

export function build_stale(): boolean {
  const page = path.join(static_directory, 'index.html')
  if (!fs.existsSync(page)) return true
  if (built) return false
  const built_ms = fs.statSync(page).mtimeMs
  const pending = build_inputs.map((input) => path.join(repo_root, input))
  let files_count = 0

  while (pending.length > 0) {
    const file = pending.pop() as string
    const stat = fs.statSync(file, { throwIfNoEntry: false })
    if (stat === undefined) continue
    files_count += 1
    assert(files_count <= build_input_files_count_max, 'build inputs are bounded')
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(file)) pending.push(path.join(file, entry))
    } else if (stat.mtimeMs > built_ms) {
      return true
    }
  }
  return false
}

export function build(): { ok: true } | { ok: false; output: string } {
  assert(!built, 'a release comes with its page built')
  const result = run_sync([process.execPath, 'run', 'build', '--logLevel', 'warn'], {
    cwd: repo_root,
  })
  if (result.exit_code === 0) return { ok: true }
  const output = `${result.stdout}${result.stderr}`
  return { ok: false, output: output.trim().split('\n').slice(-20).join('\n') }
}

// A port is free when nothing answers on it locally and this process can listen on it. Both
// checks matter: a dev server listening only on localhost does not stop a listen on all
// interfaces, but it would still answer every request sent to localhost.
export async function port_free(port: number): Promise<boolean> {
  assert(Number.isInteger(port) && port > 0 && port < 65536, 'port fits sixteen bits')
  const release = await port_hold(port)
  let answered = false
  for (const host of ['127.0.0.1', '::1']) {
    answered = answered || await port_answers(host, port)
  }
  await release()
  if (answered) return false
  return (await port_listen(port)) !== null
}

// Any free port among those the system keeps for passing use, with room above it for the board's
// https port. Chosen here at random: this Mac hands its own out in order, and near the top of the
// range every one it offered left no room, so a board given one failed as it started.
export async function port_any(): Promise<number> {
  for (let tries = 0; tries < port_any_tries_max; tries++) {
    const port = port_any_first + Math.floor(Math.random() * (port_any_last - port_any_first + 1))
    if (await port_free(port)) return port
  }
  throw new Error('No free port was found for the board. Choose one with --port.')
}

const port_any_first = 49152
const port_any_last = 65535 - https_port_offset
const port_any_tries_max = 64

export function port_answers(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port })
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('error', () => resolve(false))
  })
}

// Keeps the port's number out of the system's hands while the port is asked for an answer, and
// gives back what lets go of it. Linux gives a connection a port to leave from out of the range
// a board's port may lie in, and now and then the very port it is going to: with nothing
// listening there the connection meets itself and opens. That echo was taken for a program, and
// lingered on the port for a minute besides, so `serve` called a free port taken and `start` said
// the board did not start. Linux does not give out a port a listener holds on any address, so one
// is held on an address nothing is asked at. Linux has every 127.x address. A Mac has only
// 127.0.0.1, where this holds nothing, and it refuses a connection to itself anyway.
export function port_hold(port: number): Promise<() => Promise<void>> {
  return new Promise((resolve) => {
    const holder = net.createServer((caller) => caller.destroy())
    holder.once('error', () => resolve(async () => {}))
    holder.listen(port, port_hold_address, () => {
      resolve(() => new Promise((released) => holder.close(() => released())))
    })
  })
}

const port_hold_address = '127.0.0.2'

// Listens on all interfaces and lets go at once: the port it had, or null when it could not.
// A caller already trying the port, as a page does while its board restarts, can connect in
// that moment. It is let go of too: a listener closes only once its connections have, and one
// held open, waiting for an answer that never comes, kept the board from ever starting.
function port_listen(port: number): Promise<number | null> {
  return new Promise((resolve) => {
    const listener = net.createServer((caller) => caller.destroy())
    listener.once('error', () => resolve(null))
    listener.listen(port, '0.0.0.0', () => {
      const address = listener.address() as net.AddressInfo
      listener.close(() => resolve(address.port))
    })
  })
}

export type Spawned = { pid: number; exited: () => boolean }

// Starts `serve` in a process of its own that outlives this one. Its output goes to a log.
export function server_spawn(port: number, directory: string): Spawned {
  assert(Number.isInteger(port) && port > 0, 'a background board has a definite port')
  fs.mkdirSync(directory, { recursive: true })
  const log = fs.openSync(log_file(directory), 'w')
  const child = spawn(process.execPath, [cli_entry, 'serve', '--port', String(port)], {
    cwd: repo_root,
    detached: true,
    stdio: ['ignore', log, log],
    env: { ...process.env, BOARD_DATA_DIR: directory },
  })
  fs.closeSync(log)
  let exited = false
  child.on('exit', () => {
    exited = true
  })
  child.unref()
  assert(child.pid !== undefined, 'a spawned process has a pid')
  return { pid: child.pid, exited: () => exited }
}

export function log_tail(directory: string): string {
  try {
    return fs.readFileSync(log_file(directory), 'utf8').trim().split('\n').slice(-10).join('\n')
  } catch {
    return ''
  }
}

// Opens a page in the default browser. Returns false where there is no way to do that.
export function browser_open(url: string): boolean {
  assert(url.startsWith('http://'), 'only the board is ever opened')
  const command = process.platform === 'darwin' ? 'open'
    : process.platform === 'linux' ? 'xdg-open'
      : null
  if (command === null) return false
  return run_sync([command, url]).exit_code === 0
}
