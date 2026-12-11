// A page meets its computer: it asks through the handshake server to be met (server/direct.ts),
// each side says where it can be found, and a channel opens straight between the two. From then on
// the handshake server is not in it. What comes back is the page's end of the line (direct_line.ts)
// on that channel, or why the two could not find each other (shared/direct_why.ts).

import { assert } from '../shared/assert'
import { direct_why, found_in, found_read, type Found, type Why } from '../shared/direct_why'
import { lane_label } from '../shared/line_lanes'
import { PageLine } from './direct_line'

export const direct_path = '/api/direct'
export const direct_more_path = '/api/direct/more'
const stun = ['stun:stun.cloudflare.com:3478']

// The page says where it is as soon as it knows a little: most of it is known at once.
const found_wait_ms = 150
const ask_timeout_ms = 8000
const more_after_ms = 1200
export const open_timeout_ms = 12_000
// The line's second channel opens with the first or a moment after: a line is not kept
// waiting for one that does not, and goes on with the first alone.
const live_wait_ms = 2000

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export type MeetDeps = {
  // Through the handshake server, whatever road the page's other requests take.
  readonly fetch: Fetch
  readonly connect: (stun: readonly string[]) => RTCPeerConnection
  readonly now_ms: () => number
  readonly wait: (ms: number) => Promise<void>
  readonly timeout: (ms: number) => AbortSignal
}

export type Met =
  | { readonly line: PageLine; readonly close: () => void; readonly took_ms: number }
  // The two were introduced, and could not find each other: the network is in the way.
  | { readonly why: Why }
  // No meeting was had at all: there is none to be had at this address (`off`), or the handshake
  // server or the computer would not or could not take it now (`unmet`). The handshake server says
  // the rest.
  | { readonly unmet: 'off' | 'now' }

type Answer = { id: string; answer: RTCSessionDescriptionInit; live?: unknown }

export async function line_meet(deps: MeetDeps, ended: () => void): Promise<Met> {
  const started_ms = deps.now_ms()
  let peer: RTCPeerConnection
  try {
    peer = deps.connect(stun)
  } catch {
    // A browser that makes no such connection (some are set not to) has no line to offer.
    return { why: 'browser_cannot' }
  }
  const channel = peer.createDataChannel(lane_label.board, { ordered: true })
  channel.binaryType = 'arraybuffer'
  const mine: RTCIceCandidateInit[] = []
  let told = 0
  peer.onicecandidate = (event) => {
    if (event.candidate !== null && event.candidate.candidate !== '') {
      mine.push(event.candidate.toJSON())
    }
  }
  const give_up = (met: Met): Met => {
    peer.onicecandidate = null
    channel.onopen = channel.onclose = channel.onmessage = null
    peer.close()
    return met
  }

  let met: Answer
  try {
    await peer.setLocalDescription(await peer.createOffer())
    await deps.wait(found_wait_ms)
    const offer = peer.localDescription
    assert(offer !== null && offer.type === 'offer', 'a page that offers has an offer')
    told = mine.length
    const asked = await asked_json(deps, direct_path, { offer: { type: 'offer', sdp: offer.sdp } })
    if (asked === 'full') return give_up({ why: 'pages_full' })
    if (asked === null || asked === 'off') return give_up({ unmet: asked === null ? 'now' : 'off' })
    met = asked as Answer
    await peer.setRemoteDescription(met.answer)
  } catch {
    return give_up({ unmet: 'now' })
  }

  const computer = found_in(met.answer.sdp ?? '')
  const opened = new Promise<boolean>((resolve) => {
    channel.onopen = () => resolve(true)
    channel.onclose = () => resolve(false)
  })

  // What either side learned of itself after the first word, said once.
  const more = async () => {
    await deps.wait(more_after_ms)
    if (channel.readyState !== 'connecting') return
    const theirs = await more_asked(deps, met.id, mine.slice(told))
    for (const one of theirs) {
      const read = typeof one?.candidate === 'string' ? found_read(one.candidate) : null
      if (read !== null) computer.push(read)
      await peer.addIceCandidate(one).catch(() => undefined)
    }
  }
  void more().catch(() => undefined)

  const open = await Promise.race([opened, deps.wait(open_timeout_ms).then(() => false)])
  if (!open) {
    const page = mine.map((one) => found_read(one.candidate ?? '')).filter((one) => one !== null)
    return give_up({ why: direct_why(page as Found[], computer) })
  }

  const live = await live_opened(peer, channel, deps, met.live === true)
  if (live === 'lost') return give_up({ unmet: 'now' })
  return line_on(peer, channel, live, deps, ended, deps.now_ms() - started_ms)
}

// The line's second channel, for its live connections (shared/line_lanes.ts), where the
// computer says it takes one: open, or null when it did not open in time. `lost`, when the
// first channel closed while the second was waited on, or the connection under both failed:
// neither is said again once it has happened.
async function live_opened(
  peer: RTCPeerConnection,
  first: RTCDataChannel,
  deps: MeetDeps,
  taken: boolean,
): Promise<RTCDataChannel | null | 'lost'> {
  assert(first.label === lane_label.board, 'the second channel follows the first')
  if (!taken) return null
  let live: RTCDataChannel
  try {
    live = peer.createDataChannel(lane_label.live, { ordered: true })
  } catch {
    return null
  }
  assert(live.label === lane_label.live, 'the second channel is named so')
  live.binaryType = 'arraybuffer'
  const opened = new Promise<boolean>((resolve) => {
    live.onopen = () => resolve(true)
    live.onclose = () => resolve(false)
  })
  const open = await Promise.race([opened, deps.wait(live_wait_ms).then(() => false)])
  live.onopen = live.onclose = null
  const gone = peer.connectionState === 'failed' || peer.connectionState === 'closed'
  if (first.readyState !== 'open' || gone) return 'lost'
  if (open && live.readyState === 'open') return live
  live.close()
  return null
}

// Tells the computer where else the page was found, and hears where else the computer was.
async function more_asked(
  deps: MeetDeps,
  id: string,
  late: RTCIceCandidateInit[],
): Promise<RTCIceCandidateInit[]> {
  assert(id.length > 0, 'a meeting is named')
  const answered = await asked_json(deps, direct_more_path, { id, candidates: late, from: 0 })
  const none = answered === 'off' || answered === 'full'
  const said = none ? null : (answered as { candidates?: unknown } | null)
  const theirs = Array.isArray(said?.candidates) ? (said.candidates as RTCIceCandidateInit[]) : []
  assert(Array.isArray(theirs), 'what the computer found is a list')
  return theirs.slice(0, 32)
}

function line_on(
  peer: RTCPeerConnection,
  channel: RTCDataChannel,
  second: RTCDataChannel | null,
  deps: MeetDeps,
  ended: () => void,
  took_ms: number,
): Met {
  assert(channel.readyState === 'open', 'a line is made on an open channel')
  assert(second === null || second.label === lane_label.live, 'the second channel is named so')
  let live = second
  let closed = false
  const close = () => {
    if (closed) return
    closed = true
    channel.onclose = channel.onmessage = null
    if (live !== null) live.onclose = live.onmessage = null
    peer.onconnectionstatechange = null
    line.end()
    peer.close()
    ended()
  }
  const line = new PageLine({
    send: (part, lane) => {
      // A channel closing under a send is the line ending: said by its own event.
      const by = lane === 'live' ? live : channel
      try {
        if (by?.readyState === 'open') by.send(part as Uint8Array<ArrayBuffer>)
      } catch {
        close()
      }
    },
    live: () => live?.readyState === 'open',
    drop: () => close(),
    now_ms: deps.now_ms,
  })
  if (live !== null) {
    live.onmessage = (event) => {
      if (event.data instanceof ArrayBuffer) line.heard(new Uint8Array(event.data), 'live')
      else close()
    }
    // The second channel closing ends the line while it carries a live connection: with
    // none on it, the line goes on by the first.
    live.onclose = () => {
      live = null
      if (line.live_streams > 0) close()
    }
  }
  channel.onmessage = (event) => {
    if (event.data instanceof ArrayBuffer) line.heard(new Uint8Array(event.data))
    else close()
  }
  channel.onclose = () => close()
  peer.onconnectionstatechange = () => {
    if (peer.connectionState === 'failed' || peer.connectionState === 'closed') close()
  }
  assert(!line.ended, 'a new line is open')
  return { line, close, took_ms }
}

// What the computer answered, null when it or the handshake server would not answer now, `off` when
// this is no address a device is met at (the computer's own, where nothing is in the way), and
// `full` when this device has a line for every page it may have.
async function asked_json(deps: MeetDeps, path: string, body: object): Promise<unknown | null> {
  assert(path === direct_path || path === direct_more_path, 'only a meeting is asked for here')
  const answer = await deps.fetch(path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store',
    signal: deps.timeout(ask_timeout_ms),
  })

  if (answer.ok) return (await answer.json()) as unknown

  const refusal = (await answer.json().catch(() => null)) as { code?: string } | null
  if (refusal?.code === 'pages_full') return 'full'
  return refusal?.code === 'no_meeting_here' ? 'off' : null
}
