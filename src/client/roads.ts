// The roads from a page to its computer, tried nearest first, and put under the page so that
// nothing else in it need know which is open. At home, the computer's own address
// (home_road.ts). Away, the page's own line to it (direct_road.ts). The handshake server carries
// the app itself, pairing, and the meeting a line begins with: nothing of the board goes by it. The
// page's requests are sent by `fetch` as ever and its live connection is made as a WebSocket as
// ever: both are given the road that is open.

import { assert } from '../shared/assert'
import { line_meet } from './direct_meet'
import { DirectRoad, type DirectState } from './direct_road'
import { HomeRoad } from './home_road'

const handshake_look_ms = 60_000
const road_header = 'x-board-road'
// How long the page's first word to its computer waits for the worker that carries its
// pictures (public/sw.js) to be in place: it is, within a moment, on every visit but the first.
const media_wait_ms = 2000
// Where the page keeps which road it was last on, so one last seen away waits for no look at
// home before it meets for its line.
const road_kept = 'board-road'

let home: HomeRoad | null = null
let direct: DirectRoad | null = null
let media: Promise<void> = Promise.resolve()

// What the page says of its roads, for whoever looks: which is open, and of the line, whether
// it is being met for or why there is none.
function direct_noted(state: DirectState): void {
  const root = document.documentElement
  root.dataset.boardLine = state.at
  if (state.at === 'blocked') root.dataset.boardLineWhy = state.why
  else delete root.dataset.boardLineWhy
  window.dispatchEvent(new CustomEvent('board-line', { detail: state }))
  if (state.at === 'open') void media_mended()
}

const mended_kept = 'board-media-mended'
const mend_wait_ms = 1500
let mending = false

// A page loaded past its worker (a reload that skips it) is given none for as long as it
// lives, and away from home its pictures would then be asked of the handshake server, which
// has none. Such a page, once its line is open, loads itself again the ordinary way: once, so
// a browser that never gives it a worker is not sent round and round.
async function media_mended(): Promise<void> {
  const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined
  if (workers === undefined || workers.controller !== null || mending) return
  mending = true
  try {
    await workers.ready
    await new Promise<void>((done) => window.setTimeout(done, mend_wait_ms))
    if (workers.controller !== null || direct?.now.at !== 'open') return
    if (window.sessionStorage.getItem(mended_kept) !== null) return
    window.sessionStorage.setItem(mended_kept, '1')
    window.location.reload()
  } catch {
    // No worker to be had here, or nowhere to note the reload: the page stays as it is.
  } finally {
    mending = false
  }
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
    now_ms,
    noted: direct_noted,
  })
  const road = new HomeRoad({
    // Whatever the home road does not carry now goes on to the line, and from there, if it is
    // not the board's own, to the handshake server.
    fetch: (input, init) => line.fetch(input, init),
    origin: window.location.origin,
    now_ms,
    timeout,
    wait,
    last_away: () => kept_read() === 'handshake',
    looked: kept_write,
    noted: (now) => {
      document.documentElement.dataset.boardRoad = now
      if (now === 'home') line.rest()
      // Whoever shows what the line says looks again: at home it is not what matters.
      window.dispatchEvent(new CustomEvent('board-line', { detail: line.now }))
    },
  })
  home = road
  direct = line
  media = media_carried()
  document.documentElement.dataset.boardRoad = 'handshake'
  document.documentElement.dataset.boardLine = 'idle'
  window.fetch = (async (input, init) => {
    // Whatever the board says may name a picture: none is asked for before it can be carried.
    if (typeof input === 'string' && input.startsWith('/api/')) await media
    return road.fetch(input, init)
  }) as typeof window.fetch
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
    if (road.road === 'handshake') look()
  }, handshake_look_ms)
  void road.check()
}

function kept_read(): string | null {
  try {
    return window.localStorage.getItem(road_kept)
  } catch {
    return null
  }
}

function kept_write(road: 'home' | 'handshake'): void {
  try {
    window.localStorage.setItem(road_kept, road)
  } catch {
    // A browser that keeps nothing for the page: the next visit looks at home first.
  }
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
  await media
  const by_home = await home.socket(href)
  return by_home === href ? direct.socket(href) : by_home
}

type MediaAsked = { readonly path: string; readonly headers: [string, string][] }

// The worker that hands the page each picture, recording and video the browser fetches by its
// address (public/sw.js), and this page's answer to it: the request is made here, by the road
// that is open, and its answer passed back a piece at a time, each when the worker asks.
// Resolves once the worker is in place, or at once where there is none to be had.
function media_carried(): Promise<void> {
  const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined

  if (workers === undefined) return Promise.resolve()

  workers.addEventListener('message', (event) => {
    const asked = (event.data as { board_media?: MediaAsked } | null)?.board_media
    const port = event.ports[0]
    if (asked === undefined || port === undefined || event.source === null) return
    void media_answer(asked, port)
  })
  void workers.register('/sw.js', { scope: '/' }).catch(() => undefined)

  if (workers.controller !== null) return Promise.resolve()

  return new Promise((done) => {
    workers.addEventListener('controllerchange', () => done(), { once: true })
    window.setTimeout(done, media_wait_ms)
  })
}

async function media_answer(asked: MediaAsked, port: MessagePort): Promise<void> {
  const gone = new AbortController()
  let more: (() => void) | null = null
  let wanted = 0
  port.onmessage = (event) => {
    const said = event.data as { more?: boolean; stop?: boolean }
    if (said.stop) gone.abort()
    if (said.more) wanted += 1
    more?.()
  }
  const turn = () =>
    new Promise<void>((resolve) => {
      more = resolve
    })

  try {
    if (typeof asked.path !== 'string' || !asked.path.startsWith('/api/')) throw new Error('path')
    // At the computer's own address the browser fetches it as well as the page would.
    if (direct?.now.at === 'off') return port.postMessage({ pass: true })
    const asked_headers = new Headers(asked.headers)
    asked_headers.set('x-board-sw', '1')
    const answer = await window.fetch(asked.path, { headers: asked_headers, signal: gone.signal })
    const headers: [string, string][] = []
    answer.headers.forEach((value, name) => headers.push([name, value]))
    port.postMessage({ head: { status: answer.status, headers } })
    const reader = answer.body?.getReader()
    // An answer with no body is whole already: the worker asks for nothing more.
    if (reader === undefined) return port.postMessage({ end: true })

    for (;;) {
      while (wanted === 0 && !gone.signal.aborted) await turn()
      if (gone.signal.aborted) return void reader.cancel().catch(() => undefined)
      const read = await reader.read()
      if (read.done) break
      wanted -= 1
      const piece = read.value.slice().buffer
      port.postMessage({ piece }, [piece])
    }

    port.postMessage({ end: true })
  } catch {
    port.postMessage({ fail: true })
  } finally {
    port.onmessage = null
  }
}

export type Sent = { readonly status: number; readonly body: unknown }

// Sends one large body to the board, saying how far it has gone: down the line when the page
// is away, and as the browser sends one otherwise, to the computer's own address when the
// home road is open. `abort` gives it up.
export function road_send(
  path: string,
  headers: Record<string, string>,
  body: Blob,
  progress: (part: number) => void,
): { done: Promise<Sent>; abort: () => void } {
  assert(path.startsWith('/api/'), 'only the board is sent to')
  const at_home = home?.address(path) ?? null

  if (at_home !== null || direct === null || direct.now.at === 'off') {
    const to = at_home?.url ?? path
    const named = at_home === null ? headers : { ...headers, [road_header]: at_home.ticket }
    return sent_plainly(to, named, body, progress)
  }

  const road = direct
  const gone = new AbortController()
  let plainly: { abort: () => void } | null = null
  const told = (bytes: number) => progress(body.size === 0 ? 1 : bytes / body.size)
  const init = { method: 'POST', headers, body, signal: gone.signal }
  const done = road.ready().then(async (line): Promise<Sent> => {
    // No meeting was had (an older computer, carried by the handshake server): sent as the browser
    // sends one, which says how far it has gone. A network in the way fails it, below.
    if (line === null && road.now.at !== 'blocked' && !gone.signal.aborted) {
      const sent = sent_plainly(path, headers, body, progress)
      plainly = sent
      return sent.done
    }
    const answer = await road.fetch(path, init, told)
    return { status: answer.status, body: (await answer.json().catch(() => null)) as unknown }
  })
  const abort = () => {
    gone.abort()
    plainly?.abort()
  }
  return { done, abort }
}

function sent_plainly(
  url: string,
  headers: Record<string, string>,
  body: Blob,
  progress: (part: number) => void,
): { done: Promise<Sent>; abort: () => void } {
  const request = new XMLHttpRequest()
  const done = new Promise<Sent>((resolve, reject) => {
    request.open('POST', url)
    for (const [name, value] of Object.entries(headers)) request.setRequestHeader(name, value)
    request.responseType = 'json'
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) progress(event.loaded / event.total)
    }
    request.onload = () => resolve({ status: request.status, body: request.response as unknown })
    request.onerror = request.onabort = () => reject(new TypeError('The body was not sent.'))
    request.send(body)
  })
  return { done, abort: () => request.abort() }
}
