// Deterministic simulation of the whole system: the production board, the production
// uploader, and real sync clients, joined by a simulated network and disk, all driven from
// one seed on a virtual clock.
//
// Each run injects the faults the real system meets (the iPad sleeping, the server dying,
// the server dying in the middle of a save) and checks, as it goes and at the end:
//
//   Fidelity     A fetch never returns an image of anything but the current document.
//   Durability   A restart restores exactly the last board written to disk, and no change
//                waits longer than `save_delay_ms_max` to be written.
//   Convergence  Once faults stop, every device and the disk hold the same document.
//   Liveness     Once faults stop, a fetch succeeds.
//
// The native scene runs in the same world: a host agent edits it and retries its requests
// (`simulated_agent.ts`), and both pens carry the board's shared Undo history
// (`simulated_pad.ts`), tapping Undo and Redo while revisions arrive, the socket drops and the
// board dies between a journal write and a room write. On top of the four above:
//
//   Acknowledged A revision the board acknowledged is still a revision after any restart.
//   Exactly once A request is written at most once, however often and whenever it is retried.
//   Settled      Once faults stop, the journal has nothing pending, each pen's history asks
//                nothing of the board and has seen its newest revision, and Undo tapped until
//                it ends leaves every device and the disk agreeing again.

import type { TLShape } from 'tldraw'
import { drawing_uploader_create, type DrawingUploader } from '../client/drawing_uploader'
import { revert_answer, type Revert } from '../client/native_history'
import { Board, type ImageResult } from '../server/board'
import { native_outcome_reply, native_reply_json } from '../server/http_native'
import { journal_read, type NativeOutcome } from '../server/native_scene'
import { envelope_decode } from '../server/storage'
import { assert } from '../shared/assert'
import { fetch_wait_ms_max, save_delay_ms_max } from '../shared/constants'
import { document_hash, shapes_count, type DocumentRecord } from '../shared/document_hash'
import { native_marker_read } from '../shared/native_scene'
import { Prng } from './prng'
import {
  agent_stats_zero,
  shape_token,
  SimulatedAgent,
  type AgentRequest,
} from './simulated_agent'
import { SimulatedClient, type Connection } from './simulated_client'
import { SimulatedCrash, SimulatedDisk } from './simulated_disk'
import { SimulatedPad } from './simulated_pad'
import { SimulatedTalker, talker_stats_zero } from './simulated_talker'
import { globals_install, microtasks_drain, VirtualTime } from './virtual_time'

export type SimulationOptions = { readonly seed: number; readonly steps_count: number }
export type SimulationResult = { readonly trace_hash: string; readonly stats: Stats }

const stats_zero = {
  edits: 0,
  connects: 0,
  disconnects: 0,
  crashes: 0,
  crashes_during_write: 0,
  restarts: 0,
  uploads: 0,
  fetches_image: 0,
  fetches_empty: 0,
  fetches_stale: 0,
  taps: 0,
  reverts_written: 0,
  reverts_refused: 0,
  ...agent_stats_zero,
  ...talker_stats_zero,
}
export type Stats = typeof stats_zero

const steps_count_max = 100_000
const seed_offset_library = 0x4000_0000
const step_ms_max = 600
const latency_ms_max = 40
const render_ms_max = 120
const shapes_pool_count = 24
const settle_ms = 20_000
const events_per_step_count_max = 100_000
const session = 'default'
const undo_walk_taps_max = 64
const undo_walk_tap_ms = 400
const png_signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

export async function simulate(options: SimulationOptions): Promise<SimulationResult> {
  assert(options.steps_count > 0, 'steps count is positive')
  assert(options.steps_count <= steps_count_max, 'steps count is bounded')
  // The sync library batches on animation frames, which do not exist here, unless it is told
  // it is under test. `bun test` sets this; `bun run simulate` sets it in its script.
  assert(process.env.NODE_ENV === 'test', 'simulation runs with NODE_ENV=test')

  const prng = new Prng(options.seed)
  const time = new VirtualTime()
  // The library draws random ids from a pool it refills now and then, so how much randomness
  // it consumes depends on what ran earlier in the process. It gets a stream of its own, so
  // that it can never shift the simulator's decisions.
  const globals_restore = globals_install(time, new Prng(options.seed + seed_offset_library))
  try {
    const simulator = new Simulator(prng, time)
    await simulator.run(options.steps_count)
    return simulator.result()
  } finally {
    globals_restore()
  }
}

class Simulator {
  private readonly disk = new SimulatedDisk()
  private readonly clients: SimulatedClient[] = []
  private readonly uploaders: DrawingUploader[] = []
  private readonly stats: Stats = { ...stats_zero }
  private board: Board | null
  private failure: unknown = null
  private trace_hash = 0x811c9dc5
  // The model the board is checked against.
  private durable_hash: string | null = null
  private clock_observed: number
  private clock_durable: number | null = null
  private unsaved_since_ms: number | null = null
  private readonly pads: SimulatedPad[] = []
  private readonly agent: SimulatedAgent
  private readonly talker: SimulatedTalker
  // The newest revision the board has acknowledged, to an agent or to a pen.
  private revision_acknowledged = 0

  constructor(private readonly prng: Prng, private readonly time: VirtualTime) {
    this.agent = new SimulatedAgent(prng, this.stats)
    this.talker = new SimulatedTalker(prng, this.stats)
    Board.initialize_native(this.disk, '0000000000000001', '0000000000000002')
    this.disk.on_write = (name, bytes) => {
      if (name === 'board.snapshot') this.board_written(bytes)
    }
    this.board = Board.open({ time, disk: this.disk })
    this.clock_observed = this.board.document_state().clock

    this.pad_create('ipad')
    this.pad_create('second-pen')
    this.stage_create('mac')
  }

  result(): SimulationResult {
    return { trace_hash: (this.trace_hash >>> 0).toString(16), stats: this.stats }
  }

  async run(steps_count: number): Promise<void> {
    for (let step = 0; step < steps_count; step += 1) {
      this.action_random()
      await this.run_for(this.prng.between(1, step_ms_max))
    }
    await this.settle()
    await this.undo_walk()
    for (const pad of this.pads) pad.close()
    for (const uploader of this.uploaders) uploader.stop()
    for (const client of this.clients) client.close()
    if (this.board !== null) this.board.destroy()
  }

  // Setup.

  private client_create(
    name: string,
    role: 'draw' | 'stage',
    on_load: () => void = () => undefined,
  ): SimulatedClient {
    const client = new SimulatedClient(
      name,
      role,
      (sender, message) => this.network_to_server(sender, message),
      (requester) => this.client_restart(requester),
      on_load,
    )
    this.clients.push(client)
    return client
  }

  // A pen is a pad from its first load on: the shared history is installed on a loaded board.
  private pad_create(name: string): void {
    const client = this.client_create(name, 'draw', () => {
      if (this.pads.every((pad) => pad.client !== client)) {
        this.pads.push(new SimulatedPad(client, this.revert_over_network()))
      }
    })
    assert(client.role === 'draw', 'a pad draws')
  }

  // A pen's revert is an HTTP request: it reaches the board with or without the socket, the
  // board's reply is put in the words a response carries, and the page reads them back.
  private revert_over_network(): Revert {
    return (sequence, seen) =>
      new Promise((resolve) => {
        const lost = { kind: 'failed', message: 'The computer did not answer. Try again.' } as const
        const answer = (outcome: NativeOutcome) => {
          this.revert_decided(outcome)
          const { status, body } = native_reply_json(native_outcome_reply(session, outcome))
          const read = revert_answer(status, body as Record<string, unknown>, sequence, seen)
          this.time.timeout_set(() => resolve(read), this.prng.between(1, latency_ms_max))
        }
        this.time.timeout_set(() => {
          const board = this.board

          if (board === null) resolve(lost)
          else void board.native.revert(sequence, seen, () => true).then(answer, this.failed)
        }, this.prng.between(1, latency_ms_max))
      })
  }

  private revert_decided(outcome: NativeOutcome): void {
    if (outcome.kind === 'written') {
      assert(outcome.reverts !== null, 'a revert takes one revision back')
      this.acknowledge(outcome.sequence)
      this.stats.reverts_written += 1
    } else if (outcome.kind !== 'unavailable') this.stats.reverts_refused += 1
  }

  private acknowledge(sequence: number): void {
    assert(this.board !== null, 'only a running board acknowledges')
    assert(sequence <= this.board.native.revision, 'an acknowledged revision exists')
    this.revision_acknowledged = Math.max(this.revision_acknowledged, sequence)
  }

  private readonly failed = (error: unknown): void => {
    this.failure ??= error
  }

  private stage_create(name: string): void {
    const stage = this.client_create(name, 'stage')
    const uploader = drawing_uploader_create({
      time: this.time,
      records: () => stage.records(),
      render: () => this.render(stage.records()),
      upload: (hash, bytes) => this.upload(hash, bytes),
    })
    stage.store.listen(() => uploader.change_notify(), { scope: 'document' })
    this.uploaders.push(uploader)
  }

  // The fake renderer: an "image" is the PNG signature followed by the hash of what was
  // drawn. That lets a check read back, from the bytes alone, which document an image shows.
  private render(records: readonly DocumentRecord[]): Promise<Uint8Array> {
    const image = new Uint8Array([...png_signature, ...encode(document_hash(records))])
    return new Promise((resolve) => {
      this.time.timeout_set(() => resolve(image), this.prng.between(1, render_ms_max))
    })
  }

  private upload(hash: string, bytes: Uint8Array): Promise<boolean> {
    assert(image_hash(bytes) === hash, 'an upload is labelled with what it shows')
    return new Promise((resolve) => {
      this.time.timeout_set(() => {
        const stored = this.server_run((board) => board.image_put(hash, bytes))
        if (stored === true) this.stats.uploads += 1
        resolve(stored === true)
      }, this.prng.between(1, latency_ms_max))
    })
  }

  // Time.

  private async run_for(duration_ms: number): Promise<void> {
    const until_ms = this.time.now_ms() + duration_ms
    // Whatever the last action resolved is observed before the world moves on.
    await microtasks_drain()
    if (this.failure !== null) throw this.failure
    for (let events = 0; events <= events_per_step_count_max; events += 1) {
      assert(events < events_per_step_count_max, 'a step runs a bounded number of events')
      let ran = false
      try {
        ran = this.time.run_next(until_ms)
      } catch (error) {
        if (!(error instanceof SimulatedCrash)) throw error
        this.crash(true)
        ran = true
      }
      await microtasks_drain()
      if (this.failure !== null) throw this.failure
      // A board whose disk died mid-write is dead, whatever it caught and went on to do.
      if (this.disk.dead && this.board !== null) this.crash(true)
      this.observe()
      if (!ran) break
    }
    assert(this.time.now_ms() === until_ms, 'the step ends on time')
  }

  // Runs one call into the server. A simulated crash inside it takes the server down.
  private server_run<T>(run: (board: Board) => T): T | undefined {
    if (this.board === null) return undefined
    try {
      return run(this.board)
    } catch (error) {
      if (!(error instanceof SimulatedCrash)) throw error
      this.crash(true)
      return undefined
    }
  }

  // Network.

  private network_to_server(client: SimulatedClient, message: object): void {
    const connection = client.connection
    if (connection === null) return
    const text = JSON.stringify(message)
    const at_ms = this.delivery_at_ms(connection.to_server_at_ms)
    connection.to_server_at_ms = at_ms
    this.time.timeout_set(() => {
      if (!connection.open) return
      this.trace(`to-server ${client.name}`)
      this.server_run((board) => {
        board.session_message(client.session_id, connection.server_socket, text)
      })
    }, at_ms - this.time.now_ms())
  }

  private network_to_client(client: SimulatedClient, connection: Connection, text: string): void {
    if (!connection.open) return
    const at_ms = this.delivery_at_ms(connection.to_client_at_ms)
    connection.to_client_at_ms = at_ms
    this.time.timeout_set(() => {
      if (!connection.open) return
      this.trace(`to-client ${client.name}`)
      client.socket.message_deliver(JSON.parse(text) as object)
    }, at_ms - this.time.now_ms())
  }

  // A WebSocket delivers in order, so a message never arrives before the one sent before it.
  private delivery_at_ms(previous_at_ms: number): number {
    const at_ms = this.time.now_ms() + this.prng.between(1, latency_ms_max)
    return Math.max(at_ms, previous_at_ms)
  }

  private connect(client: SimulatedClient): void {
    assert(this.board !== null, 'a client connects only to a running server')
    assert(client.connection === null, 'a client has one connection')
    const connection: Connection = {
      open: true,
      to_client_at_ms: 0,
      to_server_at_ms: 0,
      server_socket: {
        readyState: 1,
        send: (data) => this.network_to_client(client, connection, data),
        close: () => this.connection_drop(client, connection),
      },
    }
    client.connection = connection
    const accepted = this.board.session_open(
      client.session_id, client.role, connection.server_socket,
    )
    assert(accepted, 'the simulation stays under the session limit')
    client.socket.status_set('online')
    this.stats.connects += 1
    this.trace(`connect ${client.name}`)
  }

  private connection_drop(client: SimulatedClient, connection: Connection): void {
    if (!connection.open) return
    connection.open = false
    connection.server_socket.readyState = 3
    if (client.connection === connection) {
      client.connection = null
      client.socket.status_set('offline')
    }
  }

  private disconnect(client: SimulatedClient): void {
    const connection = client.connection
    assert(connection !== null, 'only a connected client disconnects')
    this.connection_drop(client, connection)
    this.server_run((board) => board.session_close(client.session_id, connection.server_socket))
    this.stats.disconnects += 1
    this.trace(`disconnect ${client.name}`)
  }

  // The sync client asks for a fresh socket when it stops hearing from the server.
  private client_restart(client: SimulatedClient): void {
    if (client.connection !== null) this.disconnect(client)
    this.time.timeout_set(() => {
      if (this.board !== null && client.connection === null) this.connect(client)
    }, this.prng.between(1, latency_ms_max))
  }

  // Server lifecycle.

  private crash(during_write: boolean): void {
    assert(this.board !== null, 'only a running server crashes')
    const board = this.board
    this.board = null
    board.destroy()
    for (const client of this.clients) {
      if (client.connection !== null) this.connection_drop(client, client.connection)
    }
    this.unsaved_since_ms = null
    this.stats.crashes += 1
    if (during_write) this.stats.crashes_during_write += 1
    this.trace(`crash ${during_write ? 'during write' : 'between events'}`)
  }

  private restart(): void {
    assert(this.board === null, 'only a stopped server restarts')
    this.disk.revive()
    this.board = Board.open({ time: this.time, disk: this.disk })
    const state = this.board.document_state()
    if (this.durable_hash !== null) {
      assert(state.hash === this.durable_hash, 'a restart restores the last board written')
    }
    const revision = this.board.native.revision
    assert(revision >= this.revision_acknowledged, 'an acknowledged revision survives a restart')
    this.native_check()
    this.talker.check(this.board.takes)
    this.clock_observed = state.clock
    this.stats.restarts += 1
    this.trace(`restart ${state.hash}`)
  }

  // Called by the disk when a board write has landed. The hash is recomputed from the bytes,
  // independently of the board, so the durability check does not trust the code under test.
  private board_written(bytes: Uint8Array): void {
    const decoded = envelope_decode(bytes, 'board')
    assert(decoded.ok, 'a written board decodes')
    const snapshot = JSON.parse(new TextDecoder().decode(decoded.envelope.payload)) as {
      clock: number
      documentClock?: number
      documents: Array<{ state: DocumentRecord }>
    }
    this.durable_hash = document_hash(snapshot.documents.map((document) => document.state))
    // A native write changes the room and saves it in one turn, before anything is observed.
    this.clock_durable = snapshot.documentClock ?? snapshot.clock
    this.unsaved_since_ms = null
  }

  private observe(): void {
    if (this.board === null) return
    const clock = this.board.document_state().clock
    if (clock !== this.clock_observed) {
      this.clock_observed = clock
      const unsaved = clock !== this.clock_durable
      if (unsaved && this.unsaved_since_ms === null) this.unsaved_since_ms = this.time.now_ms()
    }
    if (this.unsaved_since_ms !== null) {
      const unsaved_ms = this.time.now_ms() - this.unsaved_since_ms
      assert(unsaved_ms <= save_delay_ms_max, 'no change stays unsaved past the limit')
    }
  }

  // Workload.

  private action_random(): void {
    const roll = this.prng.below(100)
    if (roll < 34) return this.edit()
    if (roll < 38) return this.talk()
    if (roll < 44) return this.fetch()
    if (roll < 54) return this.agent_edit()
    if (roll < 58) return this.agent_retry()
    if (roll < 70) return this.tap()
    if (this.board === null) {
      if (roll < 88) this.restart()
      return
    }
    if (roll < 80) return this.connect_random()
    if (roll < 88) return this.disconnect_random()
    if (roll < 90) return this.crash(false)
    if (roll < 94) {
      // The next write to disk will not complete. Either the server dies in the middle of it,
      // or that one write fails and the server lives to recover what it can in place.
      this.disk.dies_on_fault = this.prng.chance(0.7)
      this.disk.write_fault_armed = true
    }
  }

  // A person talks while they sketch, or their listener hears them. A piece the board
  // acknowledged is in its take after any restart (`simulated_talker.ts`).
  private talk(): void {
    const done = this.server_run((board) => this.talker.act(board.takes))
    if (done !== undefined) this.trace(done)
  }

  // The agent reads the scene and asks for an edit; the request and its answer each travel.
  private agent_edit(): void {
    if (this.board === null) return
    const request = this.agent.create(this.board.native.scene_read())
    this.trace(`agent edit ${request.edit.request_id}`)
    this.agent_send(request)
  }

  private agent_retry(): void {
    const request = this.agent.retry()
    if (request === null) return
    this.trace(`agent retry ${request.edit.request_id}`)
    this.agent_send(request)
  }

  private agent_send(request: AgentRequest): void {
    this.time.timeout_set(() => {
      const board = this.board
      if (board === null) return
      const decided = (outcome: NativeOutcome) => {
        this.trace(`agent ${request.edit.request_id} ${outcome.kind}`)
        const sequence = this.agent.decided(request, outcome)
        if (sequence !== null && this.board === board) this.acknowledge(sequence)
      }
      void board.native.edit(request.edit, () => true).then(decided).catch(this.failed)
    }, this.prng.between(1, latency_ms_max))
  }

  // A pen taps Undo or Redo, if its button is live.
  private tap(): void {
    const pad = this.pads[this.prng.below(this.pads.length + 1)]
    if (pad === undefined) return
    const direction = this.prng.chance(0.7) ? 'undo' : 'redo'
    if (pad.tap(direction)) {
      this.stats.taps += 1
      this.trace(`tap ${pad.client.name} ${direction}`)
    }
  }

  private connect_random(): void {
    const candidates = this.clients.filter((client) => client.connection === null)
    const client = candidates[this.prng.below(candidates.length + 1)]
    if (client !== undefined) this.connect(client)
  }

  private disconnect_random(): void {
    const candidates = this.clients.filter((client) => client.connection !== null)
    const client = candidates[this.prng.below(candidates.length + 1)]
    if (client !== undefined) this.disconnect(client)
  }

  // A device draws, moves, or erases a shape. It may be offline while it does.
  private edit(): void {
    const candidates = this.clients.filter((client) => client.role === 'draw' && client.loaded)
    const client = candidates[this.prng.below(candidates.length + 1)]
    if (client === undefined) return

    const id = this.edit_target(client)
    const shape = client.store.get(id)
    const pad = this.pads.find((candidate) => candidate.client === client)
    assert(pad !== undefined, 'a loaded pen is a pad')
    pad.person(() => {
      if (shape === undefined) {
        client.store.put([shape_create(id, this.prng)])
      } else if (this.prng.chance(0.3)) {
        client.store.remove([id])
      } else {
        client.store.put([{ ...shape, x: this.prng.below(2000), y: this.prng.below(2000) }])
      }
    })
    this.stats.edits += 1
    this.trace(`edit ${client.name} ${id}`)
  }

  // Mostly one of the pool, which may not exist yet; sometimes any shape on the page, so the
  // person and the agent meet on the same records.
  private edit_target(client: SimulatedClient): TLShape['id'] {
    const pooled = `shape:s${this.prng.below(shapes_pool_count)}` as TLShape['id']
    if (!this.prng.chance(0.3)) return pooled
    const shapes = client.records().filter((record) => record.typeName === 'shape')
    const shape = shapes[this.prng.below(shapes.length + 1)]
    return shape === undefined ? pooled : (shape.id as TLShape['id'])
  }

  private fetch(): void {
    if (this.board === null) return
    this.trace('fetch')
    void this.board.image_get().then((result) => {
      try {
        this.fetch_check(result)
      } catch (error) {
        this.failure = error
      }
    })
  }

  // Fidelity: whatever a fetch returns describes the document as it is at that instant.
  private fetch_check(result: ImageResult): void {
    this.trace(`fetched ${result.kind}`)
    if (result.kind === 'stale') {
      this.stats.fetches_stale += 1
      return
    }
    assert(this.board !== null, 'only a running server answers a fetch')
    const state = this.board.document_state()
    if (result.kind === 'empty') {
      assert(state.shapes_count === 0, 'an empty answer means an empty board')
      this.stats.fetches_empty += 1
    } else {
      assert(state.shapes_count > 0, 'an image answer means a drawing exists')
      assert(image_hash(result.bytes) === state.hash, 'the image shows the current document')
      this.stats.fetches_image += 1
    }
  }

  // The end of the run.

  // What holds of the native scene whenever the board is up and nothing is being written.
  private native_check(): void {
    assert(this.board !== null, 'a running board is checked')
    const journal = journal_read(this.disk)
    assert(journal !== null && journal.pending === null, 'the journal has nothing pending')
    assert(journal.sequence_next - 1 === this.board.native.revision, 'disk and board agree')

    const tokens = new Set<number>()
    for (const record of this.board.shapes()) {
      const token = shape_token(record)
      if (token === null) continue
      assert(!tokens.has(token), `the edit that made ${record.id} was applied once`)
      tokens.add(token)
    }
  }

  // Each pen's history has come to rest and has seen the board's newest revision.
  private pads_check(): void {
    assert(this.board !== null, 'pens rest against a running board')
    const revision = this.board.native.revision
    const document = this.board.native_document_meta()
    const marker = native_marker_read(document)
    assert(revision === 0 || marker?.sequence === revision, 'the room names its newest revision')

    for (const pad of this.pads) {
      const flow = pad.flow()
      const name = pad.client.name
      assert(flow.phase.kind === 'idle', `${name} asks nothing of the board at rest`)
      assert(flow.queued.length === 0, `${name} has no tap left waiting`)
      assert(flow.timeline.seen === revision, `${name} has seen the newest revision`)
    }
  }

  // Undo, tapped on one pen until it ends: the walk back through the person's steps and the
  // agent's revisions together, which must leave everyone agreeing again.
  private async undo_walk(): Promise<void> {
    const pad = this.pads[this.prng.below(this.pads.length + 1)]
    for (let taps = 0; pad !== undefined && taps < undo_walk_taps_max; taps += 1) {
      if (!pad.tap('undo')) break
      this.stats.taps += 1
      this.trace(`walk ${pad.client.name} undo`)
      await this.run_for(undo_walk_tap_ms)
    }
    await this.settle()
  }

  private async settle(): Promise<void> {
    this.disk.revive()
    if (this.board === null) this.restart()
    for (const client of this.clients) {
      if (client.connection === null) this.connect(client)
    }
    await this.run_for(settle_ms)
    assert(this.board !== null, 'the server stays up once faults stop')

    const state = this.board.document_state()
    for (const client of this.clients) {
      assert(client.loaded, `${client.name} loaded the document`)
      const records = client.records()
      assert(document_hash(records) === state.hash, `${client.name} converged with the server`)
      assert(shapes_count(records) === state.shapes_count, `${client.name} has the same shapes`)
    }
    assert(this.unsaved_since_ms === null, 'everything is saved once changes stop')
    assert(this.durable_hash === null || this.durable_hash === state.hash, 'disk converged')
    assert(this.pads.length === 2, 'both pens loaded the board')
    this.native_check()
    this.talker.check(this.board.takes)
    this.pads_check()

    let result: ImageResult | null = null
    void this.board.image_get().then((settled) => {
      result = settled
    })
    await this.run_for(fetch_wait_ms_max + 1)
    const fetched = result as ImageResult | null
    assert(fetched !== null, 'a fetch settles within its wait')
    assert(fetched.kind !== 'stale', 'a fetch succeeds once faults stop')
    this.fetch_check(fetched)
  }

  private trace(event: string): void {
    const line = `${this.time.now_ms()} ${event}\n`
    // Set TRACE to print the run: the first place two traces differ is where to look.
    if (process.env.TRACE !== undefined) process.stdout.write(line)
    for (let index = 0; index < line.length; index += 1) {
      this.trace_hash = Math.imul(this.trace_hash ^ line.charCodeAt(index), 16777619)
    }
  }
}

function encode(text: string): number[] {
  return [...new TextEncoder().encode(text)]
}

function image_hash(bytes: Uint8Array): string {
  assert(png_signature.every((byte, index) => bytes[index] === byte), 'image is a PNG')
  return new TextDecoder().decode(bytes.subarray(png_signature.length))
}

function shape_create(id: TLShape['id'], prng: Prng): TLShape {
  return {
    id,
    typeName: 'shape',
    type: 'geo',
    x: prng.below(2000),
    y: prng.below(2000),
    rotation: 0,
    index: 'a1',
    // The fixed first page of a fresh board. See `snapshot_empty` in the board.
    parentId: 'page:page',
    isLocked: false,
    opacity: 1,
    meta: {},
    props: {
      w: 100, h: 100, geo: 'rectangle', color: 'black', labelColor: 'black', fill: 'none',
      dash: 'draw', size: 'm', font: 'draw', align: 'middle', verticalAlign: 'middle',
      growY: 0, url: '', scale: 1, flipX: false, flipY: false,
      richText: { type: 'doc', content: [] },
    },
  } as unknown as TLShape
}
