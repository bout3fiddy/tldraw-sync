// The page's way to its computer from away: its own line (direct_meet.ts, direct_line.ts). The
// door carries nothing of the board: it serves the app and carries the meeting, and from then
// on every request the page makes, and its live connection, go down the line, straight to the
// computer. At home the page has a nearer road still (home_road.ts), which is asked first.
//
// A line is met for when the page first needs one, and again whenever it is lost: when the page
// comes back into sight, when the network returns, and after a wait that grows while nothing
// answers. A request made while a meeting is under way waits for it. When the two cannot find
// each other the request fails, and the page says why (`blocked`): it is never sent by the
// door instead.

import { assert } from '../shared/assert'
import type { Why } from '../shared/direct_why'
import { socket_unmade, type DirectSocket, type PageLine } from './direct_line'
import { direct_path, type Met } from './direct_meet'

// Through the door for good: pairing sets the device's cookie at the door's own address, the
// home road is asked for there, and a meeting is how a line begins.
const door_only = ['/api/devices/pair', '/api/devices/cookie', '/api/road', direct_path]
const sync_path = '/sync'
const retry_ms = [1000, 3000, 8000, 20_000, 60_000]

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export type DirectDeps = {
  // Through the door.
  readonly fetch: Fetch
  readonly origin: string
  readonly meet: (ended: () => void) => Promise<Met>
  readonly wait: (ms: number) => Promise<void>
  // What the page shows of its line: open, being met for, or why there is none.
  readonly noted?: (state: DirectState) => void
}

// `unmet`: no meeting was had, so the door answers for the board as it can. `off`: this is no
// address a line is made from, and none is tried again.
export type DirectState =
  | { readonly at: 'idle' | 'meeting' | 'open' | 'unmet' | 'off' }
  | { readonly at: 'blocked'; readonly why: Why }

export class DirectRoad {
  private line: PageLine | null = null
  private close: (() => void) | null = null
  private meeting: Promise<PageLine | null> | null = null
  private state: DirectState = { at: 'idle' }
  private failures = 0
  private again: Promise<void> | null = null
  private readonly turned = new Set<() => void>()
  // Whether the live connection was last made by the door, for want of a line.
  private live_waits = false

  constructor(private readonly deps: DirectDeps) {
    assert(deps.origin.startsWith('https://'), 'only a page at an https address has a line')
  }

  get now(): DirectState {
    return this.state
  }

  get open(): boolean {
    return this.line !== null && !this.line.ended
  }

  private note(state: DirectState): void {
    assert(state.at !== 'open' || this.open, 'an open line is said only while there is one')
    this.state = state
    this.deps.noted?.(state)
  }

  // The line, met for if there is none. Null when the two cannot find each other now.
  ready(): Promise<PageLine | null> {
    if (this.open) return Promise.resolve(this.line)
    if (this.meeting !== null) return this.meeting
    // After a meeting that failed the next is had after a wait, not by every request.
    if (this.state.at === 'off' || this.again !== null) return Promise.resolve(null)

    const meeting = this.met().finally(() => {
      if (this.meeting === meeting) this.meeting = null
    })
    this.meeting = meeting
    return meeting
  }

  private async met(): Promise<PageLine | null> {
    this.note({ at: 'meeting' })
    let line: PageLine | null = null
    const met = await this.deps
      .meet(() => this.lost(line))
      .catch((): Met => ({ unmet: 'now' }))

    if ('unmet' in met && met.unmet === 'off') {
      this.note({ at: 'off' })
      return null
    }

    if (!('line' in met)) {
      this.failures += 1
      this.note('why' in met ? { at: 'blocked', why: met.why } : { at: 'unmet' })
      this.retry()
      return null
    }

    line = met.line
    this.line = met.line
    this.close = met.close
    this.failures = 0
    this.note({ at: 'open' })

    // A live connection made while there was no line is made again, on it.
    if (this.live_waits) for (const tell of [...this.turned]) tell()
    this.live_waits = false
    return met.line
  }

  private lost(line: PageLine | null): void {
    if (line === null || this.line !== line) return
    this.line = null
    this.close = null
    this.note({ at: 'idle' })
    assert(!this.open, 'a lost line is not open')
    // Whatever was live on it has closed, and is made again by its own keeper: a line is met
    // for then. One is met for now as well, so the next request finds it.
    void this.ready()
  }

  // After a meeting that failed, another, after a wait that grows.
  private retry(): void {
    if (this.again !== null) return
    const wait_ms = retry_ms[Math.min(this.failures, retry_ms.length) - 1] ?? retry_ms[0]!
    assert(wait_ms >= 1000, 'a meeting is not asked for in a hurry')
    const again = this.deps.wait(wait_ms).then(() => {
      // A wait the page cut short (`look`) is not this one's to end.
      if (this.again !== again) return
      this.again = null
      // Only a network in the way is tried on its own: a meeting not had waits to be wanted.
      if (!this.open && this.wanted && this.state.at === 'blocked') void this.ready()
    })
    this.again = again
  }

  // Whether anything has asked for the line since the page was last told to rest it.
  private wanted = false

  // The page is in sight again, or the network is back: a line blocked is tried at once.
  look(): void {
    if (!this.wanted || this.open || this.state.at === 'off') return
    this.again = null
    void this.ready()
  }

  // The page has a nearer road now: the line rests once nothing is on it.
  rest(): void {
    this.wanted = false
    if (this.line !== null && this.line.streams_open === 0) this.close?.()
  }

  // A request of the page's: down the line when it is the board's own, by the door otherwise.
  async fetch(
    input: RequestInfo | URL,
    init?: RequestInit,
    sent_told: ((bytes: number) => void) | null = null,
  ): Promise<Response> {
    const path = line_bound(input)

    if (path === null) return this.deps.fetch(input, init)

    this.wanted = true
    const line = await this.ready()

    // No meeting was had: the door answers, with the board's own refusal if it has one. Two
    // that met and could not find each other are a network in the way: nothing goes round it.
    if (line === null && this.state.at !== 'blocked') return this.deps.fetch(input, init)
    if (line === null) throw new TypeError('This network does not reach your computer.')

    const request = new Request(this.deps.origin + path, init)

    try {
      return await line.fetch(request.clone(), sent_told)
    } catch (error) {
      // A line lost under a read: once more, on a new one. A write is the page's to send again.
      const reads = request.method === 'GET' || request.method === 'HEAD'
      if (!reads || request.signal.aborted || !line.ended) throw error
      const anew = await this.ready()
      if (anew === null) throw error
      return anew.fetch(request)
    }
  }

  // The address for the live connection, once the line it will be made on is there. A page
  // that cannot be met is given the address all the same: its connection fails, and is tried
  // again by its keeper.
  async socket(href: string): Promise<string> {
    this.wanted = true
    const line = await this.ready()
    this.live_waits = line === null
    return href
  }

  // The live connection itself, when the address is the board's own and a line is open: null
  // for any other, which the browser makes.
  live(href: string, protocols?: string | string[]): DirectSocket | null {
    const url = url_read(href)
    if (url === null || url.pathname !== sync_path) return null
    if (url.host !== new URL(this.deps.origin).host) return null
    // A network in the way: the connection fails here, and the door is not asked in its place.
    if (!this.open && this.state.at === 'blocked') return socket_unmade(href)
    if (this.line === null || this.line.ended) return null
    assert(url.protocol === 'wss:' || url.protocol === 'https:', 'the board is at a safe address')
    return this.line.socket(href, protocols)
  }

  // Calls `tell` when the live connection should be made again, now that there is a line.
  on_turn(tell: () => void): () => void {
    this.turned.add(tell)
    assert(this.turned.size <= 64, 'a page holds few live connections')
    return () => void this.turned.delete(tell)
  }
}

function url_read(text: string): URL | null {
  try {
    return new URL(text)
  } catch {
    return null
  }
}

// The path of a request the line carries: the board's own api, named by a path. Anything else,
// and what must stay at the door, is not.
export function line_bound(input: RequestInfo | URL): string | null {
  if (typeof input !== 'string' || !input.startsWith('/api/')) return null
  assert(!input.startsWith('//'), 'a path of the api names no other place')

  const path = input.split('?', 1)[0] ?? ''
  const stays = door_only.some((kept) => path === kept || path.startsWith(`${kept}/`))
  return stays ? null : input
}
