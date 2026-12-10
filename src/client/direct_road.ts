// The page's way to its computer from away: its own line (direct_meet.ts, direct_line.ts). The
// handshake server carries nothing of the board: it serves the app and carries the meeting, and
// from then on every request the page makes, and its live connection, go down the line, straight to
// the computer. At home the page has a nearer road still (home_road.ts), which is asked first.
//
// A line is met for when the page first needs one, and again whenever it is lost: when the page
// comes back into sight, when the network returns, and after a wait that grows while nothing
// answers. A request made while a meeting is under way waits for it. When the two cannot find
// each other the request fails, and the page says why (`blocked`): it is never sent by the
// handshake server instead.

import { assert } from '../shared/assert'
import type { Why } from '../shared/direct_why'
import { socket_unmade, type DirectSocket, type PageLine } from './direct_line'
import { direct_path, type Met } from './direct_meet'

// Through the handshake server for good: pairing sets the device's cookie at the handshake server's
// own address, the home road is asked for there, and a meeting is how a line begins.
const handshake_only = ['/api/devices/pair', '/api/devices/cookie', '/api/road', direct_path]
const sync_path = '/sync'
const retry_ms = [1000, 3000, 8000, 20_000, 60_000]
// A line that lasted less than this was no line: the next is met for after a wait, as after a
// meeting that failed, so nothing that closes lines as they open is asked again and again.
const lasted_ms_min = 5000
// Back in sight, the computer is given this long to say it is still there.
const probe_wait_ms = 3000
// A line at rest is looked at this often, until nothing is on it.
const rest_look_ms = 2000

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export type DirectDeps = {
  // Through the handshake server.
  readonly fetch: Fetch
  readonly origin: string
  readonly meet: (ended: () => void) => Promise<Met>
  readonly wait: (ms: number) => Promise<void>
  readonly now_ms: () => number
  // What the page shows of its line: open, being met for, or why there is none.
  readonly noted?: (state: DirectState) => void
}

// `unmet`: no meeting was had, so the handshake server answers for the board as it can. `off`: this
// is no address a line is made from, and none is tried again.
export type DirectState =
  | { readonly at: 'idle' | 'meeting' | 'open' | 'unmet' | 'off' }
  | { readonly at: 'blocked'; readonly why: Why }

export class DirectRoad {
  private line: PageLine | null = null
  private close: (() => void) | null = null
  private meeting: Promise<PageLine | null> | null = null
  private state: DirectState = { at: 'idle' }
  private failures = 0
  private opened_ms = 0
  private resting = false
  private again: Promise<void> | null = null
  private readonly turned = new Set<() => void>()
  // Whether the live connection was last made by the handshake server, for want of a line.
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
    if (this.state.at === 'off') return Promise.resolve(null)
    // After a meeting that failed the next is had after a wait, not by every request. After
    // a line that hardly lasted, what is asked meanwhile waits for the next: there was a way
    // a moment ago, and nothing of the board goes round it.
    if (this.again !== null) {
      if (this.state.at !== 'idle') return Promise.resolve(null)
      return this.again.then(() => this.ready())
    }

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
    this.opened_ms = this.deps.now_ms()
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
    // A line nothing wants (the page has a nearer road) is not met for again.
    if (!this.wanted) return

    // One that hardly lasted is met for after a wait that grows; one that lasted, at once, so
    // the next request finds it. Whatever was live on it is made again by its own keeper.
    const lasted = this.deps.now_ms() - this.opened_ms >= lasted_ms_min
    this.failures = lasted ? 0 : this.failures + 1
    if (lasted) void this.ready()
    else this.retry()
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
      // A network in the way, and a line that hardly lasted, are tried on their own: a meeting
      // not had waits to be wanted.
      const tried = this.state.at === 'blocked' || this.state.at === 'idle'
      if (!this.open && this.wanted && tried) void this.ready()
    })
    this.again = again
  }

  // Whether anything has asked for the line since the page was last told to rest it.
  private wanted = false

  // The page is in sight again, or the network is back: a line blocked is tried at once.
  // A line that looks open may have gone while the page slept: it is asked, and lost at once
  // if it does not answer.
  look(): void {
    if (this.open) return this.line!.probe(probe_wait_ms)
    if (!this.wanted || this.state.at === 'off') return
    this.again = null
    void this.ready()
  }

  // The page has a nearer road now: the line closes once nothing is on it, and is not met for
  // again until something asks for it.
  rest(): void {
    this.wanted = false
    if (this.resting) return
    this.resting = true
    void this.rested()
  }

  private async rested(): Promise<void> {
    while (!this.wanted && this.line !== null && this.line.streams_open > 0) {
      await this.deps.wait(rest_look_ms)
    }
    this.resting = false
    if (!this.wanted && this.line !== null) this.close?.()
  }

  // A request of the page's: down the line when it is the board's own, by the handshake server
  // otherwise.
  async fetch(
    input: RequestInfo | URL,
    init?: RequestInit,
    sent_told: ((bytes: number) => void) | null = null,
  ): Promise<Response> {
    const path = line_bound(input, this.deps.origin)

    if (path === null) return this.deps.fetch(input, init)

    this.wanted = true
    const asked = input instanceof Request ? new Request(input, init) : null
    const signal = asked?.signal ?? init?.signal ?? null
    const line = await given_up(this.ready(), signal)

    // No meeting was had: the handshake server answers, with the board's own refusal if it has one.
    // Two that met and could not find each other are a network in the way: nothing goes round it.
    if (line === null && this.state.at !== 'blocked') {
      return asked === null ? this.deps.fetch(input, init) : this.deps.fetch(asked)
    }
    if (line === null) throw new TypeError('This network does not reach your computer.')

    // A blob is handed to the line as it is: made part of a request, it would be read whole
    // into memory before any of it was sent.
    const blob = asked === null && init?.body instanceof Blob ? init.body : null
    const bodiless = blob === null ? init : { ...init, body: undefined }
    const request = asked ?? new Request(this.deps.origin + path, bodiless)

    try {
      return await line.fetch(blob === null ? request.clone() : request, sent_told, blob)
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
    // A network in the way: the connection fails here, and the handshake server is not asked in its
    // place.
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

// A meeting waited for, unless the request is given up first: it then fails as fetch fails one.
function given_up<T>(waited: Promise<T>, signal: AbortSignal | null): Promise<T> {
  if (signal === null) return waited
  const gone = () => new DOMException('The request was given up.', 'AbortError')
  if (signal.aborted) return Promise.reject(gone())
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(gone())
    signal.addEventListener('abort', stop, { once: true })
    void waited.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

// The path of a request the line carries: the board's own api, however the page names it (a
// path, the page's own address in full, a URL or a Request). Anything else, and what must stay
// at the handshake server, is not.
export function line_bound(input: RequestInfo | URL, origin: string): string | null {
  assert(origin.startsWith('https://'), 'a page with a line is at an https address')
  const named = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
  if (named.startsWith('//')) return null
  const whole = named.startsWith('/') ? null : url_read(named)
  if (!named.startsWith('/') && whole?.origin !== origin) return null

  const bound = whole === null ? named : whole.pathname + whole.search
  if (!bound.startsWith('/api/')) return null

  const path = bound.split('?', 1)[0] ?? ''
  const stays = handshake_only.some((kept) => path === kept || path.startsWith(`${kept}/`))
  return stays ? null : bound
}
