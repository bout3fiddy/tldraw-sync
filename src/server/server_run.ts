// The board's process: claim the data directory, open the saved board, and serve it. The
// command line runs this, in the foreground for `serve` and in a background process for
// `start`. Each way it can fail to start is returned, so the caller can report it plainly.

import { license_read } from './canvas_license'
import fs from 'node:fs'
import path from 'node:path'
import { binding_directory, binding_install } from '../cli/whiteboard_file'
import { context_home, folder_remove } from '../cli/board_context'
import { repo_root } from '../cli/board_process'
import { BindingArchiveFull, type PrepareBinding } from './http_attach'
import { assert } from '../shared/assert'
import { time_real } from '../shared/time'
import { StorageError } from './board'
import { HttpWork } from './http_work'
import { BoardWake } from './board_wake'
import { BoardRegistry } from './board_registry'
import { server_start, static_files_load, type ServerOptions } from './http'
import { sleep } from '../runtime/runtime'
import { pairing_create, pairing_host, type Pairing } from './pairing'
import { Devices } from './devices'
import { agents_serve } from './http_agents'
import { settings_serve } from './http_settings'
import { models_ask } from './agent_models'
import { agents_model_save } from './agents_config'
import { server_state_claim, server_state_release, type ServerState } from './server_state'
import { secure_discovery, tailnet_discovery } from './tailnet'
import { acme_production } from './acme'
import {
  https_port,
  own_https_enabled,
  own_https_read,
  own_origin,
  type OwnHttps,
} from './own_https'
import { dns_seen, HttpsKeeper, keeper_tick_ms } from './own_https_keeper'
import { home_address, names_client } from './own_name'
import { app_files, app_id } from '../shared/app_pack'
import { handshake_keep, type HandshakeKeep } from './handshake_keep'
import { tally_keep } from './direct_tally'
import { port_map_deps } from './port_ask'
import { PortMap } from './port_map'
import { direct_peers, direct_peers_forget } from './http_direct'
import { machine_key, takeover_key } from './whiteboard_keys'
import { disk_open, session_storage } from './storage'

export type ServerRunOptions = {
  readonly port: number
  readonly data_directory: string
  readonly static_directory: string
}

export type ServerRunResult =
  | { kind: 'serving'; pairing: Pairing; port: number }
  | { kind: 'held'; state: ServerState }
  | { kind: 'not_built' }
  | { kind: 'port_busy' }
  | { kind: 'storage_damaged'; message: string }

export async function server_run(options: ServerRunOptions): Promise<ServerRunResult> {
  assert(Number.isInteger(options.port), 'port is an integer')
  assert(options.port > 0 && options.port < 65536, 'port fits sixteen bits')
  assert(path.isAbsolute(options.data_directory), 'data directory is an absolute path')
  assert(path.isAbsolute(options.static_directory), 'static directory is an absolute path')
  if (!fs.existsSync(path.join(options.static_directory, 'index.html'))) {
    return { kind: 'not_built' }
  }

  const claim = server_state_claim(options.data_directory, {
    pid: process.pid,
    port: options.port,
  })
  if (claim.kind === 'held') return claim

  const result = await board_serve(options)
  if (result.kind !== 'serving') server_state_release(options.data_directory)
  return result
}

// The boards, the machine's key and the paired devices, from the data directory; or why not.
type Opened =
  | { registry: BoardRegistry; key: string; devices: Devices; wake: BoardWake }
  | { damaged: string }

function storage_open(options: ServerRunOptions, on_fatal: (error: Error) => void): Opened {
  assert(path.isAbsolute(options.data_directory), 'storage is opened by its full path')

  try {
    const disk = disk_open(options.data_directory)
    const storage = session_storage(options.data_directory)
    const home = context_home(options.data_directory, path.join(repo_root, 'data'))
    const registry = BoardRegistry.open({
      time: time_real,
      disk,
      ...storage,
      disk_remove: (id) => {
        storage.disk_remove(id)
        folder_gone(home, id)
      },
      id_create: board_id_random,
    })
    const key = machine_key(disk)
    const devices = Devices.open(disk)
    // Each agent's program is asked which models it offers; the one chosen is kept in agents.toml.
    const models = { ask: models_ask, save: agents_model_save }
    agents_serve(devices, undefined, undefined, undefined, models)
    settings_serve(home)
    assert(registry.generation === null || registry.generation.length > 0, 'a generation or none')
    assert(/^[0-9a-f]{64}$/.test(key), 'the machine key is 32 bytes of hex')
    const wake = new BoardWake({ registry, disk, key, time: time_real, on_fatal })
    disk.write_atomic('takeover.key', Buffer.from(takeover_key(key, registry.generation)))
    wake.recover()
    return { registry, key, devices, wake }
  } catch (error) {
    if (!(error instanceof StorageError)) throw error
    return { damaged: error.message }
  }
}

// A deleted board's folder goes with its data. A folder that cannot be removed is left: the
// board is deleted all the same, and its agents have left it.
function folder_gone(home: string, id: string): void {
  try {
    folder_remove(home, id)
  } catch (error) {
    console.error(`The folder of deleted board ${id} was left: ${String(error)}`)
  }
}

async function board_serve(options: ServerRunOptions): Promise<ServerRunResult> {
  assert(Number.isInteger(options.port), 'port is an integer')
  const on_fatal = (error: Error) => {
    server_state_release(options.data_directory)
    console.error(error.stack ?? error.message)
    process.exit(1)
  }
  const opened = storage_open(options, on_fatal)

  if ('damaged' in opened) return { kind: 'storage_damaged', message: opened.damaged }

  const { registry, key, devices, wake } = opened
  const pairing = pairing_create(pairing_host(), options.port)
  const work = new HttpWork()
  // Set once the https port listens: until then, and without it, the QR stays plain http.
  const own: { origin: string | null } = { origin: null }
  const handshake: { keep: HandshakeKeep | null } = { keep: null }
  const shared = {
    work,
    registry,
    wake,
    machine_key: key,
    prepare_binding: binding_archive(options.data_directory),
    // All interfaces: the iPad reaches the board over the local network.
    hostname: '0.0.0.0',
    static_files: static_files_load(options.static_directory),
    pairing,
    tailnet_address: tailnet_discovery(),
    secure_origin: secure_discovery(),
    canvas_license: license_read(options.data_directory),
    own_origin: () => own.origin,
    handshake_origin: () => handshake.keep?.origin() ?? null,
    handshake_name: () => handshake.keep?.name() ?? null,
    on_fatal,
  }
  let server

  try {
    server = await server_start({ ...shared, port: options.port })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
    void wake.close().catch(on_fatal)
    registry.close()
    return { kind: 'port_busy' }
  }

  // TLDRAW_SYNC_OWN_HTTPS=0 skips the computer's own https port and Let's Encrypt keeper so
  // devices at home connect peer to peer through the handshake server.
  const https = own_https_enabled() ? await https_handshake(options, shared, own) : null
  if (https !== null) https_keep(options, https, on_fatal)
  else console.error('https: own https off (TLDRAW_SYNC_OWN_HTTPS=0)')
  handshake.keep = shared.canvas_license ? handshake_open(options, shared, devices) : null
  const servers = () => [
    server,
    ...(https?.servers() ?? []),
    ...(handshake.keep?.servers() ?? []),
  ]
  shutdown_install(options.data_directory, servers, work, wake, registry, on_fatal)
  assert(pairing.url.includes(`:${options.port}/`), 'the QR code carries the real port')
  return { kind: 'serving', pairing, port: options.port }
}

// The https port is the same board: a second handshake server, not a second board. It opens with
// the certificate on disk, and again with each new one the keeper brings. Without one, or with its
// port taken, the board serves plain http alone, as it always has.
type Server = Awaited<ReturnType<typeof server_start>>

type HttpsHandshake = {
  readonly opened: string | null
  open(https: OwnHttps): void
  servers(): Server[]
}

async function https_handshake(
  options: ServerRunOptions,
  shared: Omit<ServerOptions, 'port' | 'tls'>,
  own: { origin: string | null },
): Promise<HttpsHandshake> {
  assert(own.origin === null, 'the https handshake is made once')
  const port = https_port(options.port)
  let server: Server | null = null

  const listen = async (https: OwnHttps) => {
    try {
      const opened = await server_start({ ...shared, port, tls: https })
      server = opened
      own.origin = own_origin(https, options.port)
      assert(opened.port === port, 'the https handshake listens where its QR says')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
      console.error(`No https: port ${port} is in use. Serving plain http.`)
    }
  }

  // A new certificate: the port is let go of before it is listened on again.
  let opening = Promise.resolve()
  const open = (https: OwnHttps) => {
    const previous = server
    server = null
    own.origin = null
    opening = opening
      .then(() => previous?.stop(true))
      .then(() => listen(https))
      .catch(shared.on_fatal)
  }

  const read = own_https_read(options.data_directory, Date.now())
  if (read.kind === 'refused') console.error(`No https: ${read.reason}. Serving plain http.`)
  if (read.kind === 'ready') await listen(read.https)

  return {
    opened: read.kind === 'ready' && server !== null ? read.https.cert : null,
    open,
    servers: () => (server ? [server] : []),
  }
}

// The handshake server, which reaches this Mac from any network, is opened only where the board has
// a tldraw key: without one the canvas is blank on any https address, the handshake server's as
// well.
function handshake_open(
  options: ServerRunOptions,
  shared: Omit<ServerOptions, 'port' | 'tls'>,
  devices: Devices,
): HandshakeKeep {
  assert(Boolean(shared.canvas_license), 'a handshake server opens only for a board with its key')
  assert(path.isAbsolute(options.data_directory), 'the handshake server is kept beside the boards')
  const files = app_files(shared.static_files)
  const log = (line: string) => console.error(line)
  // Made here, with the tally of how its meetings end kept beside the boards. Lines left by a
  // server this process ran before are not this one's.
  direct_peers_forget()
  // The home router is asked for ways in without the person's doing (their word, 2026-12-11:
  // it happens by itself): a port of theirs is open to the internet only for as long as a
  // device's meeting lasts. TLDRAW_SYNC_WAY_IN=0 asks the router for nothing.
  const asked = process.env.TLDRAW_SYNC_WAY_IN !== '0'
  const ways = new PortMap(port_map_deps(log, options.data_directory))
  ways_held = ways
  // What a computer that fell left open on the router is given back before anything is asked,
  // and also where no more are to be asked for.
  void ways
    .recover()
    .then(() => (asked ? ways.look() : undefined))
    .catch((error: Error) => log(`way in: ${error.message.slice(0, 160)}`))
  direct_peers({ tallied: tally_keep(options.data_directory, log), ...(asked ? { ways } : {}) })
  const generation = shared.registry.generation
  return handshake_keep({
    directory: options.data_directory,
    names: names_client(),
    devices,
    app: app_id(files).then((id) => ({ id, generation })),
    listen: (relay_origin) =>
      server_start({ ...shared, hostname: '127.0.0.1', port: 0, relay_origin }),
    now_ms: () => Date.now(),
    log: (line) => console.error(line),
    direct: () => direct_peers().able(),
  })
}

// Once `tldraw-sync install` has given this Mac a name, keep it pointed here and its certificate
// fresh. Without that name each look is one missing file and nothing more.
function https_keep(
  options: ServerRunOptions,
  handshake: HttpsHandshake,
  on_fatal: (error: Error) => void,
) {
  assert(path.isAbsolute(options.data_directory), 'the keeper works in the data directory')
  const certified = handshake.opened === null || handshake.opened.length > 0
  assert(certified, 'an open handshake holds a certificate')
  const keeper = new HttpsKeeper(
    {
      directory: options.data_directory,
      names: names_client(),
      acme_directory: acme_production,
      home_address: () => home_address(),
      seen: dns_seen,
      now_ms: () => Date.now(),
      wait: sleep,
      open: handshake.open,
      log: (line) => console.error(line),
    },
    handshake.opened,
  )
  const look = () => void keeper.tick().catch(on_fatal)
  look()
  setInterval(look, keeper_tick_ms).unref()
}

// The home router's ways in, for this process: given back when it stops.
let ways_held: PortMap | null = null
const ways_given_wait_ms = 500

function shutdown_install(
  root: string,
  servers: () => Server[],
  work: HttpWork,
  wake: BoardWake,
  registry: BoardRegistry,
  on_fatal: (error: Error) => void,
) {
  assert(path.isAbsolute(root), 'the board stops in its own data directory')
  assert(servers().length >= 1, 'the board serves at least plain http')
  let stopping = false
  const stop = async () => {
    if (stopping) return

    stopping = true
    const drained = work.close()
    direct_peers_forget()
    // Each meeting gave its way in back as it ended: the router is given a moment to hear it.
    const given = ways_held?.close_all().catch(() => undefined)
    await Promise.race([given, new Promise((moment) => setTimeout(moment, ways_given_wait_ms))])
    for (const server of servers()) void server.stop(true).catch(on_fatal)
    await Promise.all([drained, wake.close()])
    registry.close()
    server_state_release(root)
    process.exit(0)
  }

  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => void stop().catch(on_fatal))
  }
}

// Retain private, immutable files across lost responses. Never recycle a pathname that an old
// listener might reopen. Refuse overload before moving; the operator can archive obsolete files.
const bindings_count_max = 256

function binding_archive(root: string): PrepareBinding {
  assert(path.isAbsolute(root), 'prepared bindings stay inside the private data root')
  return (revision, binding) => {
    assert(/^[0-9a-f]{64}$/.test(revision), 'a private file name is one exact term')
    const file = path.join(root, 'bindings', `${revision}.json`)
    const parent = binding_directory(file, true)
    const entries = fs.opendirSync(parent)

    try {
      let count = 0
      while (entries.readSync() !== null) {
        if (++count >= bindings_count_max) throw new BindingArchiveFull()
      }
    } finally {
      entries.closeSync()
    }

    binding_install(file, binding)
  }
}

// Sixty-four random bits, so an id cannot be guessed from another or from the time.
function board_id_random(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8))
  const id = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  assert(id.length === 16, 'an id is sixteen hex digits')
  return id
}
