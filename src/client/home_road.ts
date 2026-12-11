// The home road, from the page's side (the computer's side is src/server/home_road.ts). A page
// opened from the handshake server asks the computer, through the handshake server, for its own
// address and a ticket; then it tries that address. At home it answers, and the page talks to the
// computer straight: its live connection and what it reads and writes. Away it does not, and all
// goes by the handshake server, as before. Nothing is chosen by the person, and nothing shown.
//
// The road is tried again whenever the page comes back into sight or the network returns, each
// time the live connection is made, and now and then while the page is on the handshake server. A
// request that fails on the home road has the road tried at once: if the computer still answers,
// the failure was the request's own; if not, the road is closed, a request that only reads is sent
// again by the handshake server, and so is any request the computer says it never took
// (`road_closed`). Another write fails as a write away from home fails, and the page's own retry
// goes by the handshake server.

import { assert } from '../shared/assert'

const road_path = '/api/road'
const road_header = 'x-board-road'
const road_param = 'road'
const device_header = 'x-board-device'
const ticket_pattern = /^[0-9a-f]{64}$/
const ask_timeout_ms = 5000
const probe_timeout_ms = 1000
const probe_fresh_ms = 2000
const ask_again_ms = 30_000
const ticket_renew_ms = 6 * 3600 * 1000

// How long a live connection waits for a look at home made again before it is made by the
// road last found open. The first look of all is waited for whole, below.
const socket_wait_ms = 300

// Through the handshake server for good: pairing sets the device's cookie at the handshake server's
// own address.
const handshake_only = ['/api/devices', road_path]

type Known = { readonly home: string; readonly ticket: string; readonly asked_ms: number }
type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export type RoadDeps = {
  readonly fetch: Fetch
  readonly origin: string
  readonly now_ms: () => number
  readonly timeout: (ms: number) => AbortSignal
  readonly wait: (ms: number) => Promise<void>
  readonly noted?: (road: 'home' | 'handshake') => void
  // Whether this page was last seen away from home: its first requests then wait for nothing.
  readonly last_away?: () => boolean
  // What each look at home found, the first too: kept for the page's next visit.
  readonly looked?: (road: 'home' | 'handshake') => void
}

type Probed = 'open' | 'closed' | 'silent'

export class HomeRoad {
  private known: Known | null = null
  private open = false
  private asked_ms = Number.NEGATIVE_INFINITY
  private probed_ms = Number.NEGATIVE_INFINITY
  private checking: Promise<boolean> | null = null

  // The road the live connection was last sent by, and who to tell when it is no longer the
  // road that is open: a connection made by the handshake server stays on the handshake server
  // until it is made again.
  private live: 'home' | 'handshake' | null = null
  private readonly turned = new Set<() => void>()

  constructor(private readonly deps: RoadDeps) {
    assert(deps.origin.startsWith('https://'), 'only a page at an https address takes the road')
  }

  get road(): 'home' | 'handshake' {
    return this.open ? 'home' : 'handshake'
  }

  // Whether the computer answers at its own address now. One check runs at a time, and one
  // just made is not made again unless it must be (`anew`).
  check(anew = false): Promise<boolean> {
    if (this.checking !== null) return this.checking

    const fresh = this.deps.now_ms() - this.probed_ms < probe_fresh_ms
    if (fresh && !anew) return Promise.resolve(this.open)

    const checking = this.checked().finally(() => {
      this.checking = null
    })
    this.checking = checking
    return checking
  }

  private async checked(): Promise<boolean> {
    const now_ms = this.deps.now_ms()
    const stale = this.known !== null && now_ms - this.known.asked_ms >= ticket_renew_ms

    if (this.known === null || stale) await this.ask()

    let probed = await this.probe()

    // A ticket from before the computer restarted opens nothing, and the computer says so: one
    // more is asked for. A silent address may be the same, where its words cannot be read.
    const asked_lately = this.deps.now_ms() - this.asked_ms < ask_again_ms
    if (probed === 'closed' || (probed === 'silent' && this.known !== null && !asked_lately)) {
      await this.ask()
      probed = await this.probe()
    }

    this.probed_ms = this.deps.now_ms()
    this.set(probed === 'open')
    this.deps.looked?.(this.road)
    return this.open
  }

  // The road is open only to an address still known: a ticket may be let go while it is tried.
  private set(reached: boolean): void {
    const open = reached && this.known !== null
    const changed = this.open !== open
    this.open = open

    if (!changed) return

    this.deps.noted?.(this.road)

    if (this.live === null || this.live === this.road) return

    for (const tell of [...this.turned]) tell()
  }

  // Calls `tell` when the live connection should be made again, by the road now open.
  on_turn(tell: () => void): () => void {
    this.turned.add(tell)
    assert(this.turned.size <= 64, 'a page holds few live connections')
    return () => void this.turned.delete(tell)
  }

  private shut(): void {
    this.probed_ms = Number.NEGATIVE_INFINITY
    this.set(false)
  }

  // Through the handshake server: where the computer is at home, and a ticket to show it there.
  private async ask(): Promise<void> {
    this.asked_ms = this.deps.now_ms()

    try {
      const signal = this.deps.timeout(ask_timeout_ms)
      const answer = await this.deps.fetch(road_path, { cache: 'no-store', signal })

      // A handshake server that answers with a fault says nothing of the road.
      if (!answer.ok) return

      const said = (await answer.json()) as Partial<Known> | null
      this.known = known_read(said, this.deps.origin, this.asked_ms)
    } catch {
      // The handshake server did not answer: what was known before stands.
    }
  }

  private async probe(): Promise<Probed> {
    const known = this.known
    if (known === null) return 'silent'

    try {
      const answer = await this.deps.fetch(known.home + road_path, {
        cache: 'no-store',
        credentials: 'omit',
        headers: { [road_header]: known.ticket },
        signal: this.deps.timeout(probe_timeout_ms),
      })

      if (answer.ok) return 'open'

      return (await road_closed(answer)) ? 'closed' : 'silent'
    } catch {
      return 'silent'
    }
  }

  // A request of the page's, sent by whichever road is open.
  async fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    if (road_bound(input) !== null) await this.first_look()

    const path = this.open ? road_bound(input) : null
    const known = this.known

    if (path === null || known === null) return this.deps.fetch(input, init)

    // The ticket is all the computer reads at home: the device's own token stays at the handshake
    // server.
    const headers = new Headers(init?.headers)
    headers.delete(device_header)
    headers.delete('x-board-sw')
    headers.set(road_header, known.ticket)
    const method = (init?.method ?? 'GET').toUpperCase()
    const reads = method === 'GET' || method === 'HEAD'
    const again = !(init?.body instanceof ReadableStream)
    let answer: Response

    try {
      answer = await this.deps.fetch(known.home + path, { ...init, headers, credentials: 'omit' })
    } catch (error) {
      // The page's own stop is no fault of the road.
      if (init?.signal?.aborted && error_named(error) === 'AbortError') throw error

      // A slow answer from a computer still at home is the request's own failure, not the
      // road's. A read whose time is already spent has none left for the handshake server.
      const reached = await this.check(true)
      if (reached || !reads || init?.signal?.aborted) throw error

      return this.deps.fetch(input, init)
    }

    if (answer.status !== 403 || !again || !(await road_closed(answer.clone()))) return answer

    // The computer took nothing of this request: it goes by the handshake server, whatever it was.
    // A ticket asked for since is not thrown away with the old one.
    if (this.known === known) {
      this.known = null
      this.shut()
      void this.check()
    }

    return this.deps.fetch(input, init)
  }

  // Before the first look at home has come back, what could go home waits for it: sent on
  // sooner, it would have a line met for that home makes needless. The look is waited for
  // whole, not raced against a clock: a slow device at home answered a moment after any wait
  // chosen, and met for a line all the same. It ends by its own limits (`ask_timeout_ms`,
  // `probe_timeout_ms`), and a page last seen away does not wait for it at all.
  private async first_look(): Promise<void> {
    if (Number.isFinite(this.probed_ms) || this.deps.last_away?.() === true) return
    await this.check().catch(() => false)
  }

  // Where a request of the page's is sent while the home road is open, and the ticket it shows
  // there: for what the page must send by other means than fetch, as an upload that says how
  // far it has gone. Null when the road is closed, or the request is not one it carries.
  address(path: string): { readonly url: string; readonly ticket: string } | null {
    const bound = this.open ? road_bound(path) : null
    const known = this.known
    if (bound === null || known === null) return null
    assert(known.home.startsWith('https://'), 'home is an https address')
    return { url: known.home + bound, ticket: known.ticket }
  }

  // The address for the live connection, asked each time one is made.
  // A page last seen away is not kept waiting: it takes the handshake server, and the connection is
  // made again if the computer turns out to be near.
  async socket(href: string): Promise<string> {
    const looked = Number.isFinite(this.probed_ms)
    const away = looked && !this.open
    await this.first_look()
    const checking = this.check().catch(() => false)

    if (looked && !away) await Promise.race([checking, this.deps.wait(socket_wait_ms)])

    const known = this.known
    const reached = this.open && known !== null
    this.live = reached ? 'home' : 'handshake'

    if (!reached || known === null) return href

    const through = new URL(href)
    const direct = new URL(through.pathname + through.search, known.home)
    direct.protocol = 'wss:'
    direct.searchParams.set(road_param, known.ticket)
    assert(direct.host === new URL(known.home).host, 'the live connection goes home')
    return direct.href
  }
}

// Whether the computer said, in words the page may read, that the ticket opens nothing.
async function road_closed(answer: Response): Promise<boolean> {
  if (answer.status !== 403) return false

  const refusal = (await answer.json().catch(() => null)) as { code?: string } | null
  return refusal?.code === 'road_closed'
}

function url_read(text: string): URL | null {
  try {
    return new URL(text)
  } catch {
    return null
  }
}

function error_named(error: unknown): string {
  return error instanceof Error || error instanceof DOMException ? error.name : ''
}

// What the computer said of its home address, or null when it gave none worth trying: none at
// all, this page's own, one that is not https at a name, or one that is no sibling of this
// page's own name. A handshake server and its computer are both names under one parent
// (tldraw-sync.com): the page sends what the person says and draws to no address outside it,
// whatever it is told.
function known_read(said: Partial<Known> | null, origin: string, asked_ms: number): Known | null {
  if (said === null || typeof said.home !== 'string' || typeof said.ticket !== 'string') return null

  const home = url_read(said.home)
  if (home === null || home.protocol !== 'https:' || home.origin !== said.home) return null
  if (home.origin === origin || !ticket_pattern.test(said.ticket)) return null
  if (!sibling_names(home.hostname, new URL(origin).hostname)) return null

  return { home: home.origin, ticket: said.ticket, asked_ms }
}

// Whether two names differ in their first label alone: a.example.com and b.example.com.
function sibling_names(one: string, other: string): boolean {
  const parent = (name: string) => name.slice(name.indexOf('.') + 1)
  const labelled = (name: string) => /^[a-z0-9-]+\.[a-z0-9.-]+$/.test(name)
  return labelled(one) && labelled(other) && parent(one) === parent(other)
}

// The path of a request the home road carries: the page's own api, named by a path or by this
// page's own address. Anything else, and what must stay at the handshake server, is not.
function road_bound(input: RequestInfo | URL): string | null {
  if (typeof input !== 'string' || !input.startsWith('/api/')) return null
  if (input.startsWith('//')) return null

  const path = input.split('?', 1)[0] ?? ''
  const stays = handshake_only.some((kept) => path === kept || path.startsWith(`${kept}/`))
  return stays ? null : input
}
