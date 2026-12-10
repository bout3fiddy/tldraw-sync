// The roads from a page to its computer, tried nearest first, and put under the page so that
// nothing else in it need know which is open. At home, the computer's own address
// (home_road.ts). Away, the page's own line to it (direct_road.ts). The door carries the app
// itself, pairing, and the meeting a line begins with: nothing of the board goes by it. The
// page's requests are sent by `fetch` as ever and its live connection is made as a WebSocket
// as ever: both are given the road that is open.

import { assert } from '../shared/assert'
import { line_meet } from './direct_meet'
import { DirectRoad, type DirectState } from './direct_road'
import { HomeRoad } from './home_road'

const door_look_ms = 60_000

let home: HomeRoad | null = null
let direct: DirectRoad | null = null

// What the page says of its roads, for whoever looks: which is open, and of the line, whether
// it is being met for or why there is none.
function direct_noted(state: DirectState): void {
  const root = document.documentElement
  root.dataset.boardLine = state.at
  if (state.at === 'blocked') root.dataset.boardLineWhy = state.why
  else delete root.dataset.boardLineWhy
  window.dispatchEvent(new CustomEvent('board-line', { detail: state }))
}

// On a page at an https address, once.
export function roads_install(): void {
  if (home !== null || window.location.protocol !== 'https:') return

  const plain = window.fetch.bind(window)
  const wait = (ms: number) => new Promise<void>((done) => window.setTimeout(done, ms))
  const timeout = (ms: number) => AbortSignal.timeout(ms)
  const now_ms = () => Date.now()
  const connect = (stun: readonly string[]) =>
    new RTCPeerConnection({ iceServers: [{ urls: [...stun] }] })
  const line = new DirectRoad({
    fetch: plain,
    origin: window.location.origin,
    meet: (ended) => line_meet({ fetch: plain, connect, now_ms, wait, timeout }, ended),
    wait,
    noted: direct_noted,
  })
  const road = new HomeRoad({
    // Whatever the home road does not carry now goes on to the line, and from there, if it is
    // not the board's own, to the door.
    fetch: (input, init) => line.fetch(input, init),
    origin: window.location.origin,
    now_ms,
    timeout,
    wait,
    noted: (now) => {
      document.documentElement.dataset.boardRoad = now
      if (now === 'home') line.rest()
    },
  })
  home = road
  direct = line
  document.documentElement.dataset.boardRoad = 'door'
  document.documentElement.dataset.boardLine = 'idle'
  window.fetch = ((input, init) => road.fetch(input, init)) as typeof window.fetch
  window.WebSocket = sockets_by_road(window.WebSocket, line)

  const look = () => {
    if (document.visibilityState !== 'visible') return
    void road.check()
    line.look()
  }
  document.addEventListener('visibilitychange', look)
  window.addEventListener('online', look)
  window.addEventListener('pageshow', look)

  // Home again with the page in sight all the while: nothing else would say so.
  window.setInterval(() => {
    if (road.road === 'door') look()
  }, door_look_ms)
  void road.check()
}

// `new WebSocket`, as the page and its libraries call it: the board's live connection is made
// on the line when one is open, and any other connection as the browser makes it.
function sockets_by_road(native: typeof WebSocket, line: DirectRoad): typeof WebSocket {
  assert(typeof native === 'function', 'the browser makes live connections')
  return new Proxy(native, {
    construct(target, args: [string | URL, (string | string[])?]) {
      const href = String(args[0])
      const made = line.live(href, args[1])
      return made ?? new target(href, args[1])
    },
  })
}

// Calls `tell` when a live connection should be made again; returns how to call that off.
export function road_turned(tell: () => void): () => void {
  if (home === null || direct === null) return () => undefined
  const offs = [home.on_turn(tell), direct.on_turn(tell)]
  return () => offs.forEach((off) => off())
}

// The live connection's address by the road open now; the address given, where there is none.
// Away from home it is given once the line it will be made on is there.
export async function road_socket(href: string): Promise<string> {
  if (home === null || direct === null) return href
  const by_home = await home.socket(href)
  return by_home === href ? direct.socket(href) : by_home
}
