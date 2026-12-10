// For tests: the page's end of a line (direct_line.ts) joined in memory to the computer's side
// of the same frames (server/relay_client_core.ts), with a board behind it that a test
// scripts. A message crosses after the code that sent it has gone on, in the order sent, as on
// a channel; a test can hold the computer's back, cut the line, or count what crossed.

import { PartsJoiner, line_pong, line_word, parts_cut } from '../shared/line_parts'
import type { Header } from '../shared/relay_frames'
import { RelayClientCore, type ClientAction } from '../server/relay_client_core'
import { PageLine } from './direct_line'

export type Seen = {
  readonly id: number
  readonly method: string
  readonly path: string
  readonly headers: Header[]
  readonly body: Uint8Array[]
  done: boolean
  cancelled: boolean
}

export type LiveSeen = { readonly id: number; readonly path: string; readonly heard: string[] }

type Sending = { bytes: Uint8Array; at: number; sent: number }

const piece_bytes = 64 * 1024

export class LineFixture {
  readonly computer = new RelayClientCore()
  readonly seen: Seen[] = []
  readonly lives: LiveSeen[] = []
  readonly dropped: string[] = []
  readonly state = { holding: false, cut: false, to_computer: 0, to_page: 0 }
  readonly line: PageLine
  // What the board does with a request once its body is whole, and with a live connection
  // asked for: a test replaces either.
  readonly board = {
    answer: (one: Seen): void => {
      const said = new TextEncoder().encode(one.path)
      this.respond(one.id, 200, [['content-type', 'text/plain']], said)
    },
    live: (one: LiveSeen): void => this.act(this.computer.ws_opened(one.id, null)),
  }
  private readonly from_page = new PartsJoiner()
  private readonly held: Uint8Array[] = []
  // What is crossing, either way, in the order it was sent.
  private readonly crossing: (() => void)[] = []
  private draining = false
  // Answers still being sent, a piece at a time as the page gives room.
  private readonly sending = new Map<number, Sending>()

  constructor(now_ms: () => number = () => 0, unread_ms?: number) {
    this.line = new PageLine({
      send: (part) => this.from_line(part),
      drop: (reason) => this.dropped.push(reason),
      now_ms,
      ...(unread_ms === undefined ? {} : { unread_ms }),
    })
  }

  private cross(arrive: () => void): void {
    this.crossing.push(arrive)
    if (this.draining) return
    this.draining = true
    queueMicrotask(() => {
      for (let next = this.crossing.shift(); next !== undefined; next = this.crossing.shift()) {
        next()
      }
      this.draining = false
    })
  }

  private from_line(part: Uint8Array): void {
    if (this.state.cut) return
    this.state.to_computer += 1
    if (line_word(part) === 'ping') return this.to_page(line_pong)
    const sent = part.slice()
    this.cross(() => {
      if (this.state.cut) return
      const whole = this.from_page.take(sent)
      if (whole instanceof Uint8Array) this.act(this.computer.from_handshake(whole))
      else if (whole !== null) throw new Error(`the page broke the line: ${whole.refused}`)
    })
  }

  private to_page(part: Uint8Array): void {
    if (this.state.cut) return
    this.state.to_page += 1
    if (this.state.holding) this.held.push(part)
    else this.cross(() => this.line.heard(part))
  }

  private act(actions: ClientAction[]): void {
    for (const a of actions) this.one(a)
  }

  private one(a: ClientAction): void {
    switch (a.kind) {
      case 'handshake':
        return parts_cut(a.bytes).forEach((part) => this.to_page(part))
      case 'leave':
        throw new Error(`the computer left the page: ${a.reason}`)
      case 'fetch': {
        const { id, method, path, headers } = a
        this.seen.push({ id, method, path, headers, body: [], done: false, cancelled: false })
        return
      }
      case 'fetch_piece':
        this.seen.find((s) => s.id === a.id)!.body.push(a.bytes)
        return this.act(this.computer.local_took(a.id))
      case 'fetch_done': {
        const request = this.seen.find((s) => s.id === a.id)!
        request.done = true
        return this.board.answer(request)
      }
      case 'cancel':
        this.seen.filter((s) => s.id === a.id).forEach((s) => (s.cancelled = true))
        return
      case 'resume':
        return this.pump(a.id)
      case 'ws_open': {
        const live = { id: a.id, path: a.path, heard: [] }
        this.lives.push(live)
        return this.board.live(live)
      }
      case 'ws_send':
        this.lives.find((l) => l.id === a.id)!.heard.push(String(a.data))
        return
      case 'ws_close':
        this.lives.find((l) => l.id === a.id)?.heard.push(`closed ${a.code}`)
        return
    }
  }

  private pump(id: number): void {
    const s = this.sending.get(id)
    if (s === undefined) return
    while (s.at < s.bytes.length && this.computer.can_send(id)) {
      this.act(this.computer.local_piece(id, s.bytes.subarray(s.at, s.at + piece_bytes)))
      s.at += piece_bytes
      s.sent += 1
    }
    if (s.at >= s.bytes.length) {
      this.sending.delete(id)
      this.act(this.computer.local_end(id))
    }
  }

  // The board answers a request.
  respond = (id: number, status: number, headers: [string, string][], body: Uint8Array) => {
    this.act(this.computer.local_head(id, status, headers))
    this.sending.set(id, { bytes: body, at: 0, sent: 0 })
    this.pump(id)
  }

  // How many pieces of an answer have been sent so far.
  pieces_sent = (id: number): number | null => {
    return this.sending.get(id)?.sent ?? null
  }

  say = (id: number, text: string): void => {
    this.act(this.computer.ws_message(id, text))
  }

  close_live = (id: number, code: number): void => {
    this.act(this.computer.ws_closed(id, code, ''))
  }

  fail = (id: number): void => {
    this.sending.delete(id)
    this.act(this.computer.local_failed(id))
  }

  // Each of these is its own function, so a test may take them apart from the fixture.

  // What the computer sends is held back until let go.
  hold = (): void => {
    this.state.holding = true
  }

  release = (): void => {
    this.state.holding = false
    for (const part of this.held.splice(0)) this.cross(() => this.line.heard(part))
  }

  // The channel closes under both.
  cut = (): void => {
    this.state.cut = true
    this.act(this.computer.handshake_closed())
    this.line.end()
  }
}

export const line_fixture = (now_ms?: () => number, unread_ms?: number) =>
  new LineFixture(now_ms, unread_ms)

export const tick = (ms = 0) => new Promise<void>((done) => setTimeout(done, ms))
