// A paired device's own way to this computer, with no handshake server in it: the device's page
// asks, through the handshake server, to be met (POST /api/direct, an offer), and this computer
// answers with where it can be found. The two then find each other across the internet and open a
// channel between them, encrypted between the two, which carries everything the page asks from then
// on (direct_line.ts). The handshake server carries the meeting and nothing after it; it is still
// trusted for the meeting itself, and for the app it serves, as it was. Only a paired device is
// answered, only through the handshake server's own listener, and what its line carries is judged
// again at the relay listener, as anything from elsewhere is.

import { assert } from '../shared/assert'
import { direct_why, found_in, found_read, type Found, type Why } from '../shared/direct_why'
import { lane_label } from '../shared/line_lanes'
import { part_bytes_max } from '../shared/line_parts'
import { DirectLine } from './direct_line'

export const direct_path = '/api/direct'
export const direct_more_path = '/api/direct/more'

export const peers_max = 16
// The pages of one device that have a line at once: its tabs, each with its own.
export const peers_per_device_max = 4
// A meeting that has not become a channel by now is given up: both sides try for less long.
export const unopened_ms_max = 20_000
const sweep_ms = 5_000
const sdp_chars_max = 16 * 1024
const candidate_chars_max = 512
export const candidates_max = 32
// What a second channel may bring before the first has made the line: a connection's opening
// and its first words.
const early_parts_max = 32
const stun_default = ['stun:stun.cloudflare.com:3478']
// A server that says where this computer is seen, and did not answer: it is not asked again
// for this long, since each asking holds a meeting up until the library gives up on it.
const stun_slow_ms = 2000
const stun_rest_ms = 5 * 60_000

// As much of werift as is used: a test may give another.
type Channel = {
  readonly label: string
  readonly readyState: string
  send(data: Buffer): void
  close(): void
  readonly onMessage: { subscribe(heard: (data: string | Buffer) => void): unknown }
  readonly stateChanged: { subscribe(heard: (state: string) => void): unknown }
}

type Connection = {
  readonly localDescription: { type: string; sdp: string } | null
  readonly connectionState: string
  setRemoteDescription(description: { type: 'offer'; sdp: string }): Promise<void>
  createAnswer(): Promise<{ type: string; sdp: string }>
  setLocalDescription(description: { type: string; sdp: string }): Promise<unknown>
  addIceCandidate(candidate: Candidate): Promise<void>
  close(): Promise<void>
  readonly onDataChannel: { subscribe(heard: (channel: Channel) => void): unknown }
  readonly onIceCandidate: { subscribe(heard: (candidate: unknown) => void): unknown }
  readonly connectionStateChange: { subscribe(heard: (state: string) => void): unknown }
}

// `outside`: the home router's address outside, when it gives ways in (port_map.ts): the
// computer says it can be found there too, at a port a way is then opened to.
export type Rtc = { connect(stun: readonly string[], outside: string | null): Connection }

// A way in from outside, as the home router gives one: port_map.ts, or a test's own.
export type WayIn = { readonly address: string; readonly port: number; readonly internal: number }
export type Ways<W extends WayIn = WayIn> = {
  address(): string | null
  look(): Promise<void>
  open(internal: number): Promise<W | null>
  renew(way: W): Promise<boolean>
  close(way: W): Promise<void>
}

export type Candidate = { candidate: string; sdpMid?: string; sdpMLineIndex?: number }

export type DirectDeps = {
  readonly now_ms: () => number
  readonly log: (line: string) => void
  // Whether a device's token is still paired: a line is closed once it is not.
  readonly paired: (token: string) => boolean
  readonly stun?: readonly string[]
  readonly rtc?: () => Promise<Rtc>
  // How a meeting ended, once for each: its channel opened, or why it did not (direct_tally.ts).
  readonly tallied?: (how: Ended) => void
  // The home router's ways in, where the person has switched them on.
  readonly ways?: Ways
}

// A meeting's end as it is counted: where either side was found is never kept, only which.
export type Ended = 'opened' | Why

type Peer = {
  readonly id: string
  readonly device: string
  readonly connection: Connection
  readonly made_ms: number
  // Where this computer can be found, as it learns it: the page asks for those it lacks.
  readonly found: Candidate[]
  // Where the page said it can be found, in its offer and after, by kind alone.
  readonly page: Found[]
  // How many places the page has said it can be found at since the offer: few are needed.
  told: number
  line: DirectLine | null
  // The line's second channel, for its live connections, once the page has opened one.
  live: Channel | null
  // What came by the second channel before the first had made the line: the two are not in
  // step, and the first's opening may be the later to arrive. Heard once the line is made.
  readonly early: Uint8Array[]
  // The way in opened for this meeting, given back when it ends.
  way: WayIn | null
}

// `live`: this computer takes a second channel for a line's live connections
// (shared/line_lanes.ts). A page opens one only where it is said.
export type Met = { id: string; answer: { type: 'answer'; sdp: string }; live: true }
// A device with a line open for each page it may have: one more is not met until one closes.
export type Full = { readonly full: true }
const full: Full = { full: true }

async function rtc_werift(): Promise<Rtc> {
  const { RTCPeerConnection } = await import('werift')
  assert(typeof RTCPeerConnection === 'function', 'the library is here')
  return {
    connect: (stun, outside) =>
      // Never a relay of someone else's: only a server that says where this computer is seen,
      // and none but those named, where the library would ask one of its own choosing.
      new RTCPeerConnection({
        iceServers: stun.map((urls) => ({ urls })),
        iceUseDefaultStunServer: false,
        iceUseLinkLocalAddress: false,
        ...(outside === null ? {} : { iceAdditionalHostAddresses: [outside] }),
      }) as unknown as Connection,
  }
}

export class DirectPeers {
  private readonly peers = new Map<string, Peer>()
  private readonly sweeper: ReturnType<typeof setInterval>
  private rtc: Promise<Rtc> | null = null
  private stopped = false
  // Until when the server that says where this computer is seen is left unasked.
  private stun_rest_until_ms = 0

  constructor(private readonly deps: DirectDeps) {
    assert(typeof deps.paired === 'function', 'a line is only ever a paired device own')
    this.sweeper = setInterval(() => this.sweep(), sweep_ms)
    this.sweeper.unref?.()
  }

  get size(): number {
    return this.peers.size
  }

  lines(): number {
    const open = [...this.peers.values()].filter((peer) => peer.line !== null).length
    assert(open <= this.peers.size && open <= peers_max, 'the lines are among the meetings')
    return open
  }

  // How many live connections cross by their lines' second channels.
  live_streams(): number {
    let count = 0
    for (const peer of this.peers.values()) count += peer.line?.live_streams ?? 0
    assert(count >= 0, 'the connections are counted')
    return count
  }

  // Whether this computer can meet a device at all: asked once, before the handshake server is told
  // that it carries nothing of this board. A computer that cannot keeps the handshake server's
  // carrying.
  async able(): Promise<boolean> {
    assert(!this.stopped, 'a stopped computer is not asked')
    try {
      this.rtc ??= (this.deps.rtc ?? rtc_werift)()
      const made = (await this.rtc).connect([], null)
      assert(typeof made.close === 'function', 'what the library makes can be closed')
      await made.close()
      return true
    } catch (error) {
      this.rtc = null
      this.deps.log(`direct: this computer cannot meet devices itself: ${(error as Error).message}`)
      return false
    }
  }

  // A device asks to be met. `local` is the relay listener and `origin` the handshake server's
  // address: what the line carries arrives there as from a page of that address.
  async meet(
    device: string,
    local: string,
    origin: string,
    offer: unknown,
  ): Promise<Met | Full | null> {
    assert(/^[0-9a-f]{64}$/.test(device), 'only a device by its token is met')
    assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(local), 'a line ends at the relay listener')
    assert(origin.startsWith('https://'), 'a device is met from a page of the handshake server')
    const sdp = offer_read(offer)

    if (sdp === null || this.stopped || !this.deps.paired(device)) return null

    this.rtc ??= (this.deps.rtc ?? rtc_werift)()
    const rtc = await this.rtc

    // Looked at after the wait, with nothing between the look and the meeting being kept: two
    // askings at once are counted one after the other.
    if (this.stopped) return null
    if (!this.room_make(device)) return full
    if (this.peers.size >= peers_max) return null

    const made_at_ms = this.deps.now_ms()
    const asks = made_at_ms >= this.stun_rest_until_ms
    const outside = this.deps.ways?.address() ?? null
    void this.deps.ways?.look()
    const connection = rtc.connect(asks ? (this.deps.stun ?? stun_default) : [], outside)
    const id = crypto.randomUUID()
    const made_ms = this.deps.now_ms()
    const page = found_in(sdp).slice(0, candidates_max)
    const found: Candidate[] = []
    const none = { told: 0, line: null, live: null, early: [], way: null }
    const peer: Peer = { id, device, connection, made_ms, found, page, ...none }
    this.peers.set(id, peer)
    assert(this.peers.size <= peers_max, 'the devices met at once are few')

    connection.onIceCandidate.subscribe((found) => {
      const candidate = candidate_read(found)
      if (candidate !== null && peer.found.length < candidates_max) peer.found.push(candidate)
    })
    connection.onDataChannel.subscribe((channel) => this.channel_take(peer, channel, local, origin))
    connection.connectionStateChange.subscribe((state) => {
      if (state === 'failed' || state === 'closed') this.close(peer, null)
    })

    try {
      await connection.setRemoteDescription({ type: 'offer', sdp })
      await connection.setLocalDescription(await connection.createAnswer())
      if (asks) this.stun_judge(peer, this.deps.now_ms() - made_at_ms)
      const answer = connection.localDescription
      assert(answer !== null && answer.type === 'answer', 'an offer taken is answered')
      const said = outside === null ? answer.sdp : await this.way_open(peer, answer.sdp, outside)
      if (!this.peers.has(id)) return null
      return { id, answer: { type: 'answer', sdp: said }, live: true }
    } catch (error) {
      // An offer this computer cannot answer is the page's mistake: the meeting is off.
      this.close(peer, `an offer not answered: ${(error as Error).message.slice(0, 120)}`)
      return null
    }
  }

  // The computer said it can be found at the router's address outside, at a port of its own: a
  // way in to that port is asked of the router, and the answer says the port the router gave.
  // Where the router gives none, the answer says nothing of that address: no one could come by
  // it. The way is the meeting's, and is given back when the meeting ends.
  private async way_open(peer: Peer, sdp: string, outside: string): Promise<string> {
    const ways = this.deps.ways
    assert(ways !== undefined, 'an address outside is only ever a router own')
    const lines = sdp.split('\r\n')
    const at = (line: string) => place_read(line.replace(/^a=/, ''))
    const mine = lines.map(at).find((place) => place?.address === outside) ?? null
    const way = mine === null ? null : await ways.open(mine.port).catch(() => null)

    if (way !== null && !this.peers.has(peer.id)) void ways.close(way).catch(() => undefined)
    else peer.way = way

    // One place at that address is said, at the router's port: the rest of it is left out.
    let said = false
    const kept = (line: string): string | null => {
      const place = at(line)
      if (place === null || place.address !== outside) return line
      if (peer.way === null || said || place.port !== peer.way.internal) return null
      said = true
      return place_moved(line, peer.way.port)
    }
    const found = peer.found.map((one) => ({ one, line: kept(one.candidate) }))
    said = false
    const answer = lines.map(kept).filter((line) => line !== null)
    peer.found.length = 0
    for (const { one, line } of found) {
      if (line !== null) peer.found.push({ ...one, candidate: line })
    }
    assert(answer.length <= lines.length, 'an answer says no more than it did')
    return answer.join('\r\n')
  }

  // A meeting held up with nothing learned from outside: the server asked did not answer. The
  // next meetings go without it for a while, by the addresses this computer has of its own.
  private stun_judge(peer: Peer, took_ms: number): void {
    assert(took_ms >= 0 || Number.isFinite(took_ms), 'a meeting took some time')
    const seen = peer.found.some((one) => / typ (srflx|prflx) /.test(`${one.candidate} `))
    if (seen || took_ms < stun_slow_ms) return
    this.stun_rest_until_ms = this.deps.now_ms() + stun_rest_ms
    this.deps.log('direct: no answer from outside on where this computer is; not asked for a while')
  }

  // More of where the page can be found, and what this computer has found since `from`. Null
  // for a meeting that is not this device's, or is over.
  async more(
    device: string,
    id: string,
    theirs: unknown,
    from: unknown,
  ): Promise<Candidate[] | null> {
    assert(/^[0-9a-f]{64}$/.test(device), 'only a device by its token adds to a meeting')
    assert(typeof id === 'string', 'a meeting is named by its id')
    const peer = this.peers.get(id)

    if (peer === undefined || peer.device !== device) return null
    if (!Array.isArray(theirs) || peer.told + theirs.length > candidates_max) return null
    if (typeof from !== 'number' || !Number.isInteger(from) || from < 0) return null

    for (const one of theirs) {
      const candidate = candidate_read(one)
      if (candidate === null || !place_allowed(candidate.candidate)) return null
      peer.told += 1
      const read = found_read(candidate.candidate)
      if (read !== null && peer.page.length < 2 * candidates_max) peer.page.push(read)
      // One the library cannot read is passed over: the others may still lead here.
      await peer.connection.addIceCandidate(candidate).catch(() => undefined)
    }

    assert(peer.found.length <= candidates_max, 'what was found is bounded')
    return peer.found.slice(from)
  }

  // Whether a device has room for one more meeting. A meeting of its own that never opened
  // makes way for a newer; a line that is open is never closed for another, or the page that
  // lost it would ask again and close the next, without end.
  private room_make(device: string): boolean {
    assert(peers_per_device_max >= 1 && peers_per_device_max < peers_max, 'room for others')
    const mine = [...this.peers.values()].filter((peer) => peer.device === device)
    const unopened = mine.filter((peer) => peer.line === null)
    unopened.sort((a, b) => a.made_ms - b.made_ms)
    let held = mine.length
    while (held >= peers_per_device_max && unopened.length > 0) {
      this.close(unopened.shift()!, 'a newer meeting')
      held -= 1
    }
    assert(held >= 0 && held <= mine.length, 'only its own meetings made way')
    return held < peers_per_device_max
  }

  private channel_take(peer: Peer, channel: Channel, local: string, origin: string): void {
    assert(/^[0-9a-f]{64}$/.test(peer.device), 'a channel is its device own')
    assert(local.startsWith('http://127.0.0.1:'), 'a line ends at the relay listener')
    if (!this.peers.has(peer.id)) return channel.close()
    if (channel.label === lane_label.live) return this.live_take(peer, channel)
    // One channel makes the line: another, or one by another name, is not ours.
    if (peer.line !== null || channel.label !== lane_label.board) return channel.close()

    const line = new DirectLine({
      local,
      origin,
      device: peer.device,
      send: (part, lane) => {
        // A channel may refuse what it is given, as one whose far side said it takes only
        // small messages: the line ends, and nothing of it reaches whoever was sending.
        // It ends once the sender has gone on: never from inside its own sending.
        const by = lane === 'live' ? peer.live : channel
        try {
          if (by?.readyState === 'open') by.send(Buffer.from(part))
        } catch {
          queueMicrotask(() => this.close(peer, 'the channel took no more'))
        }
      },
      drop: (reason) => this.close(peer, reason),
      now_ms: this.deps.now_ms,
    })
    peer.line = line
    this.deps.log(`direct: a device is here by its own line (${this.lines()} now)`)
    this.deps.tallied?.('opened')
    for (const part of peer.early.splice(0)) this.live_heard(peer, part)
    channel.onMessage.subscribe((data) => {
      if (typeof data === 'string') return this.close(peer, 'text on the line')
      // The library lets nothing thrown here be seen: a line that broke a rule of this
      // computer's own is closed and said, never left half-heard.
      try {
        line.heard(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
      } catch (error) {
        this.deps.log(`direct: a line broke: ${(error as Error).message.slice(0, 200)}`)
        this.close(peer, 'it broke')
      }
    })
    channel.stateChanged.subscribe((state) => {
      if (state === 'closed') this.close(peer, null)
    })
  }

  // The second channel of a line, which the page opens once its line is made: what comes by
  // it is the line's, as what comes by the first. A second such is not ours. It may be here
  // before the first, which alone makes the line: the little it brings by then is kept for
  // the line, and a meeting that never gets its line is swept as any unopened one. It closes
  // with the line, and the line with it while it carries any live connection; one that closes
  // carrying none is simply gone.
  private live_take(peer: Peer, channel: Channel): void {
    assert(channel.label === lane_label.live, 'the second channel is named as one')
    assert(peer.early.length <= early_parts_max, 'what waits for the line is little')
    if (peer.live !== null) return channel.close()
    peer.live = channel
    channel.onMessage.subscribe((data) => {
      if (peer.live !== channel || !this.peers.has(peer.id)) return
      if (typeof data === 'string') return this.close(peer, 'text on the line')
      const part = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      if (peer.line !== null) return this.live_heard(peer, part)
      if (peer.early.length >= early_parts_max || part.length > part_bytes_max) {
        return this.close(peer, 'much said before the line')
      }
      peer.early.push(part.slice())
    })
    channel.stateChanged.subscribe((state) => {
      if (state !== 'closed' || peer.live !== channel) return
      peer.live = null
      peer.early.length = 0
      if ((peer.line?.live_streams ?? 0) > 0) this.close(peer, 'its second channel closed')
    })
  }

  private live_heard(peer: Peer, part: Uint8Array): void {
    assert(peer.line !== null, 'what the second channel brings is heard by the line')
    assert(part instanceof Uint8Array, 'a message is bytes')
    // As on the first channel: nothing thrown here would be seen.
    try {
      peer.line.heard(part, 'live')
    } catch (error) {
      this.deps.log(`direct: a line broke: ${(error as Error).message.slice(0, 200)}`)
      this.close(peer, 'it broke')
    }
  }

  private close(peer: Peer, reason: string | null): void {
    assert(reason === null || reason.length > 0, 'a reason given says something')
    if (this.peers.get(peer.id) !== peer) return
    this.peers.delete(peer.id)
    assert(!this.peers.has(peer.id), 'a closed meeting is gone')
    const had = peer.line !== null
    // Whatever ending the line finds, the connection under it is still closed.
    try {
      peer.line?.end()
    } catch (error) {
      this.deps.log(`direct: a line did not end cleanly: ${(error as Error).message.slice(0, 200)}`)
    }
    const why = reason === null ? '' : ` (${reason})`
    if (had || reason !== null) this.deps.log(`direct: a line closed${why}`)
    if (peer.way !== null) void this.deps.ways?.close(peer.way).catch(() => undefined)
    peer.way = null
    // Given up with no reason of this computer's own, and not by its stopping: the two were
    // introduced and did not find each other.
    if (!had && reason === null && !this.stopped) this.unopened(peer)
    void peer.connection.close().catch(() => undefined)
  }

  // Why, as the page tells its person (shared/direct_why.ts), from what this computer heard of
  // the page. The page may know more of itself than it said here: it tells the rest only once.
  private unopened(peer: Peer): void {
    assert(peer.line === null, 'only a meeting that never opened is asked why')
    assert(peer.page.length <= 2 * candidates_max, 'what the page said is bounded')
    const read = peer.found.map((one) => found_read(one.candidate))
    const computer = read.filter((one) => one !== null)
    const why = direct_why(peer.page, computer)
    this.deps.log(`direct: a meeting did not open (${why})`)
    this.deps.tallied?.(why)
  }

  // Now and then: a meeting that never opened, a page gone silent, a device no longer paired.
  sweep(): void {
    const now_ms = this.deps.now_ms()
    assert(Number.isFinite(now_ms), 'the sweep happens at a time')

    for (const peer of [...this.peers.values()]) {
      // A way in is kept for as long as its meeting: asked for again before the router lets it go.
      if (peer.way !== null) void this.deps.ways?.renew(peer.way).catch(() => false)
      if (!this.deps.paired(peer.device)) this.close(peer, 'its device is no longer paired')
      else if (peer.line?.silent()) this.close(peer, 'silent')
      else if (peer.line === null && now_ms - peer.made_ms > unopened_ms_max) {
        this.close(peer, null)
      }
    }

    assert(this.peers.size <= peers_max, 'the devices met stay few')
  }

  stop(): void {
    assert(this.peers.size <= peers_max, 'the devices met were few')
    this.stopped = true
    clearInterval(this.sweeper)
    for (const peer of [...this.peers.values()]) this.close(peer, null)
    assert(this.peers.size === 0, 'a stopped computer meets no one')
  }
}

function offer_read(value: unknown): string | null {
  if (value === null || typeof value !== 'object') return null
  const { type, sdp } = value as { type?: unknown; sdp?: unknown }
  if (type !== 'offer' || typeof sdp !== 'string') return null
  if (!sdp.startsWith('v=0') || sdp.length > sdp_chars_max) return null
  // A page is found at a few places: one that names many is sending this computer looking.
  const places = sdp.split(/\r?\n/).filter((line) => line.startsWith('a=candidate:'))
  if (places.length > candidates_max) return null
  if (!places.every((line) => place_allowed(line.slice(2)))) return null
  assert(sdp.length <= sdp_chars_max, 'an offer is bounded')
  return sdp
}

// Whether a page may say it is found at this place. Each place named is one this computer
// sends a probe to, so none is taken that no page is ever at: this computer itself, a link's
// own addresses, an address for many, or none at all. A home network's addresses stay: a
// device at home is found there.
// Where a candidate line says its side can be found: `candidate:<foundation> 1 udp <priority>
// <address> <port> typ <type> …`. Null for a line that is no such, or not over UDP.
export function place_read(candidate: string): { address: string; port: number } | null {
  assert(typeof candidate === 'string', 'a candidate is a line of text')
  const words = candidate.trim().split(/\s+/)
  if (!words[0]?.startsWith('candidate:') || words[2]?.toLowerCase() !== 'udp') return null
  const port = Number(words[5])
  if (words[6] !== 'typ' || !Number.isInteger(port) || port <= 0 || port > 0xffff) return null
  return { address: words[4]!, port }
}

// The same line, at another port.
function place_moved(candidate: string, port: number): string {
  assert(Number.isInteger(port) && port > 0 && port <= 0xffff, 'a port to be found at')
  const words = candidate.split(' ')
  assert(place_read(candidate.replace(/^a=/, '')) !== null, 'only a place is moved')
  words[5] = String(port)
  return words.join(' ')
}

export function place_allowed(candidate: string): boolean {
  assert(typeof candidate === 'string', 'a candidate is a line of text')
  const words = candidate.trim().split(/\s+/)
  if (words.length < 6) return false
  const address = words[4]!.toLowerCase()
  const port = Number(words[5])
  if (!Number.isInteger(port) || port < 1 || port > 65_535) return false

  if (address.includes(':')) {
    const none = /^[0:]+1?$/.test(address)
    return !none && !address.startsWith('fe80:') && !address.startsWith('ff')
  }
  const parts = address.split('.').map(Number)
  // A name, which a browser gives in place of an address it keeps to itself.
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return true
  const [a, b] = parts as [number, number, number, number]
  return a !== 0 && a !== 127 && !(a === 169 && b === 254) && a < 224
}

export function candidate_read(value: unknown): Candidate | null {
  if (value === null || typeof value !== 'object') return null
  const { candidate, sdpMid, sdpMLineIndex } = value as Record<string, unknown>
  if (typeof candidate !== 'string' || candidate.length > candidate_chars_max) return null
  if (candidate === '' || /[\r\n]/.test(candidate)) return null
  const mid = typeof sdpMid === 'string' && sdpMid.length <= 16
  if (sdpMid !== undefined && sdpMid !== null && !mid) return null
  const index = typeof sdpMLineIndex === 'number' && Number.isInteger(sdpMLineIndex)
  if (sdpMLineIndex !== undefined && sdpMLineIndex !== null && !index) return null
  const read: Candidate = { candidate }
  if (mid) read.sdpMid = sdpMid as string
  if (index) read.sdpMLineIndex = sdpMLineIndex as number
  assert(read.candidate.length <= candidate_chars_max, 'a candidate is one short line')
  assert(!/[\r\n]/.test(read.candidate), 'a candidate is one line')
  return read
}
