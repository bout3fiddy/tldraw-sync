// The handshake server: <label>.tldraw-sync.com, one for each Mac, at a long random label listed
// nowhere. A Mac keeps one connection open to its handshake server; a visitor's requests and live
// connections cross it as frames (relay_frames.ts). What may cross is decided in handshake_core.ts;
// this is only Cloudflare's part: the Worker in front, and one Durable Object per handshake server,
// which sleeps between messages so an idle Mac costs nothing. Deploy: wrangler deploy -c
// src/relay/wrangler.jsonc

import type { App } from '../shared/app_pack'
import { cookie_read, device_cookie, headers_crossing } from '../shared/relay_frames'
import { piece_bytes_max } from '../shared/relay_frames'
import { app_file, app_page, app_pack, app_said } from './handshake_app'
import { build_unknown, handshake_headers } from './handshake_app'
import { pair_first } from './handshake_app'
import type { AppEnv } from './handshake_app'
import { HandshakeCore, nothing_here } from './handshake_core'
import type { HandshakeAction, Keys, Refusal } from './handshake_core'

export const handshake_label_pattern = /^[a-km-np-z2-9]{26}$/

type Env = AppEnv & {
  // DOORS and Door keep their names: the deployed Worker and its stored objects are known by them.
  readonly DOORS: DurableObjectNamespace
  readonly NAMES: { get(key: string): Promise<string | null> }
  readonly ZONE_NAME: string
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url)
    const label = url.hostname.endsWith(`.${env.ZONE_NAME}`)
      ? url.hostname.slice(0, -(env.ZONE_NAME.length + 1))
      : ''

    if (!handshake_label_pattern.test(label) || url.protocol !== 'https:') {
      return refusal(nothing_here)
    }

    const handshake = env.DOORS.get(env.DOORS.idFromName(label))
    const origin = `https://${url.hostname}`

    if (url.pathname === '/.relay/mac') {
      const authorization = request.headers.get('authorization') ?? ''
      const secret = /^Bearer ([0-9a-f]{64})$/.exec(authorization)?.[1]
      const websocket = request.headers.get('upgrade')?.toLowerCase() === 'websocket'

      if (secret === undefined || !websocket || !(await handshake_owned(env, label, secret))) {
        return refusal(nothing_here)
      }

      return handshake.fetch('https://handshake.internal/mac', {
        headers: { upgrade: 'websocket', 'x-relay-origin': origin },
      })
    }

    // A visitor with neither a device's cookie nor a code is turned away here, as the handshake
    // server would turn it away, without waking any handshake server: a flood of strangers costs no
    // handshake server anything.
    const shown = cookie_read(request.headers.get('cookie'), device_cookie) !== null
    const code = /^[0-9a-f]{32}$/.test(url.searchParams.get('device') ?? '')
    if (!shown && !code) return refusal(nothing_here)

    // Browsers count every address under tldraw-sync.com one site, so a page of another handshake
    // server sends this handshake server's cookie with what it fetches. Only the handshake server's
    // own page, or a navigation to it, comes in. A browser too old to say where it was sent from is
    // let in.
    const site = request.headers.get('sec-fetch-site')
    const navigates = request.headers.get('sec-fetch-mode') === 'navigate'
    if ((site === 'same-site' || site === 'cross-site') && !navigates) return refusal(nothing_here)

    // The handshake server's own words go only from here to the Durable Object: never a visitor's.
    const headers = new Headers(request.headers)
    for (const name of [...headers.keys()]) if (name.startsWith('x-relay-')) headers.delete(name)
    headers.set('x-relay-origin', origin)
    headers.set('x-relay-ip', request.headers.get('cf-connecting-ip') ?? 'unknown')
    return handshake.fetch(new Request(request, { headers }))
  },
}

// Whether this secret is the one the phone book gave out with the label. Only its digest is kept.
async function handshake_owned(env: Env, label: string, secret: string): Promise<boolean> {
  // The key keeps its old name: the phone book writes it, and the deployed Worker reads it.
  const stored = await env.NAMES.get(`door:${label}`)
  if (stored === null) return false
  const entry = JSON.parse(stored) as { secret_sha256?: unknown }
  return typeof entry.secret_sha256 === 'string' && entry.secret_sha256 === (await sha256(secret))
}

// The Mac's answer as it reaches a visitor: its head, or, for a page, its word on the device.
type Answer =
  | { status: number; headers: [string, string][] }
  | { page: { status: number; cookie: string | null } }
  | null

type Pending = {
  answered: (answer: Answer) => void
  writer: WritableStreamDefaultWriter<Uint8Array>
  reader: ReadableStreamDefaultReader<Uint8Array> | null
  leftover: Uint8Array | null
  headed: boolean
}

const accept_wait_ms = 15_000

// Kept as Door: the deployed Worker and its stored objects are known by this name (wrangler.jsonc).
export class Door {
  private core: HandshakeCore | null = null
  private keys: Keys | null = null
  private readonly pending = new Map<number, Pending>()
  private readonly opening = new Map<number, (protocol: string | null | undefined) => void>()

  constructor(
    private readonly ctx: DurableObjectState,
    private readonly env: Env,
  ) {
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
    // What the handshake server kept is read before anything else runs, so a handshake server woken
    // from sleep knows its keys and its open connections before it hears a word.
    void ctx.blockConcurrencyWhile(async () => {
      this.keys = (await ctx.storage.get<Keys>('keys')) ?? null
      const origin = await ctx.storage.get<string>('origin')
      if (origin !== undefined) this.core_make(origin)
    })
  }

  private core_make(origin: string): HandshakeCore {
    if (this.core !== null) return this.core
    const core = new HandshakeCore(origin)
    const macs = this.ctx.getWebSockets('mac')
    const said = app_said(macs.map((ws) => ws.deserializeAttachment()))
    const live = this.ctx
      .getWebSockets()
      .filter((ws) => !this.ctx.getTags(ws).includes('mac'))
      .map((ws) => (ws.deserializeAttachment() as { id?: number } | null)?.id)
      .filter((id): id is number => typeof id === 'number')
    core.restore(this.keys, live, macs.length > 0, macs.length > 0 ? said : null)
    this.core = core
    return core
  }

  async fetch(request: Request): Promise<Response> {
    const origin = request.headers.get('x-relay-origin')
    if (origin === null) return refusal(nothing_here)
    const url = new URL(request.url)

    // A handshake server is kept only once its Mac has called it: a label no Mac owns keeps
    // nothing.
    if (url.hostname === 'handshake.internal' && url.pathname === '/mac') {
      if (this.core === null) await this.ctx.storage.put('origin', origin)
      return this.mac_came(this.core_make(origin))
    }

    if (this.core === null) return refusal(nothing_here)
    const core = this.core

    const websocket = request.headers.get('upgrade')?.toLowerCase() === 'websocket'
    const device = url.searchParams.get('device')
    const key = cookie_read(request.headers.get('cookie'), device_cookie)
    const visit = {
      method: request.method,
      path: url.pathname + url.search,
      headers: headers_crossing(request.headers),
      websocket,
      body: request.method !== 'GET' && request.method !== 'HEAD',
      ip: request.headers.get('x-relay-ip') ?? 'unknown',
      origin: request.headers.get('origin'),
      navigates: navigation(request.headers),
      key_digest: key === null ? null : await sha256(key),
      code_digest: device !== null && /^[0-9a-f]{32}$/.test(device) ? await sha256(device) : null,
    }
    const result = core.visit(visit, Date.now())

    if ('refused' in result) return refusal(result.refused)

    if ('file' in result) {
      const pack = await this.pack(result.app)
      const head = request.method === 'HEAD'
      return pack instanceof Response ? pack : app_file(pack, result.file, head)
    }

    return websocket ? this.live_came(result.id, result.actions) : this.http_came(request, result)
  }

  // The build the Mac runs, as the handshake server keeps it, or the answer to give without it.
  private async pack(app: App) {
    const pack = await app_pack(this.env, app.id, Date.now()).catch(() => undefined)
    if (pack === undefined) return refusal({ status: 503, words: fetch_failed })
    return pack ?? refusal({ status: 503, words: build_unknown })
  }

  // What a visitor sees of a page: the app's own, if the Mac said the device may see it. A device
  // the Mac paired keeps its cookie even when there is no page to show it.
  private async page_shown(answer: { status: number; cookie: string | null }, head: boolean) {
    if (answer.status === 403) return pair_first()
    if (answer.status !== 200) {
      return refusal(answer.status === 404 ? nothing_here : { status: 503, words: page_failed })
    }
    const app = this.core?.app_running ?? null
    const pack = app === null ? refusal({ status: 503, words: page_failed }) : await this.pack(app)
    if (!(pack instanceof Response)) return app_page(pack, app!, answer.cookie, head)
    if (answer.cookie !== null) pack.headers.append('set-cookie', answer.cookie)
    return pack
  }

  private mac_came(core: HandshakeCore): Response {
    for (const old of this.ctx.getWebSockets('mac')) old.close(1012, 'Another connection came.')
    const [outside, inside] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(inside!, ['mac'])
    this.act(core.mac_open())
    return new Response(null, { status: 101, webSocket: outside })
  }

  private http_came(request: Request, admitted: { id: number; actions: HandshakeAction[] }) {
    const id = admitted.id
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
    const answer = new Promise<Answer>((answered) => {
      this.pending.set(id, {
        answered,
        writer: writable.getWriter(),
        reader: request.body?.getReader() ?? null,
        leftover: null,
        headed: false,
      })
    })
    this.act(admitted.actions)
    return answer.then((head) => {
      if (head === null) return refusal({ status: 503, words: 'The computer could not answer.' })
      if ('page' in head) return this.page_shown(head.page, request.method === 'HEAD')
      const headers = new Headers(head.headers)
      // Whatever the Mac says: no other address under tldraw-sync.com frames a handshake server's
      // pages.
      for (const [name, value] of Object.entries(handshake_headers)) headers.set(name, value)
      // A browser too old to say how it asks may be opening it as a page: it is given it to keep.
      if (!request.headers.has('sec-fetch-dest')) headers.set('content-disposition', 'attachment')
      const encoded = headers.has('content-encoding')
      const nothing = head.status === 204 || head.status === 205 || head.status === 304
      const empty = nothing || request.method === 'HEAD'
      const manual = encoded ? ({ encodeBody: 'manual' } as const) : {}
      return new Response(empty ? null : readable, { status: head.status, headers, ...manual })
    })
  }

  private async live_came(id: number, actions: HandshakeAction[]): Promise<Response> {
    const accepted = new Promise<string | null | undefined>((resolve) => {
      this.opening.set(id, resolve)
      setTimeout(() => resolve(undefined), accept_wait_ms)
    })
    this.act(actions)
    const protocol = await accepted
    this.opening.delete(id)

    if (protocol === undefined) {
      this.act(this.core!.visitor_gone(id))
      return refusal({ status: 503, words: 'The computer did not answer.' })
    }

    const [outside, inside] = Object.values(new WebSocketPair())
    this.ctx.acceptWebSocket(inside!, [`v:${id}`])
    inside!.serializeAttachment({ id })
    const headers = protocol === null ? undefined : { 'sec-websocket-protocol': protocol }
    return new Response(null, { status: 101, webSocket: outside, headers })
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const core = await this.core_ready()
    if (core === null) return ws.close(1011, 'The handshake server lost its place.')

    if (this.ctx.getTags(ws).includes('mac')) {
      if (message === 'ping') return
      return this.act(core.from_mac(message, Date.now()))
    }

    const id = (ws.deserializeAttachment() as { id?: number } | null)?.id
    if (typeof id !== 'number') return ws.close(1011, 'The handshake server lost its place.')
    const data = typeof message === 'string' ? message : new Uint8Array(message)
    this.act(core.visitor_live(id, data))
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const core = await this.core_ready()
    if (core === null) return

    if (this.ctx.getTags(ws).includes('mac')) {
      // Only the Mac's current connection ending ends its streams; a replaced one says nothing.
      if (this.ctx.getWebSockets('mac').some((other) => other !== ws)) return
      return this.act(core.mac_closed())
    }

    const id = (ws.deserializeAttachment() as { id?: number } | null)?.id
    if (typeof id === 'number') this.act(core.visitor_gone(id, code, reason))
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws, 1006, '')
  }

  private async core_ready(): Promise<HandshakeCore | null> {
    if (this.core !== null) return this.core
    const origin = await this.ctx.storage.get<string>('origin')
    return origin === undefined ? null : this.core_make(origin)
  }

  private act(actions: HandshakeAction[]): void {
    for (const a of actions) this.one(a)
  }

  private one(a: HandshakeAction): void {
    const core = this.core!
    switch (a.kind) {
      case 'mac':
        for (const ws of this.ctx.getWebSockets('mac')) ws.send(a.bytes)
        return
      case 'drop_mac':
        console.warn(`handshake: the Mac broke a rule: ${a.reason}`)
        for (const ws of this.ctx.getWebSockets('mac')) ws.close(1008, a.reason.slice(0, 60))
        return
      case 'app_keep':
        return this.app_keep(a.app)
      case 'page':
        return this.page_one(a.id, { status: a.status, cookie: a.cookie })
      case 'keys_keep':
        // Only a change is written: a Mac saying the same keys again costs no storage.
        if (JSON.stringify(this.keys) === JSON.stringify(a.keys)) return
        this.keys = a.keys
        void this.ctx.storage.put('keys', a.keys)
        return
      case 'head': {
        const p = this.pending.get(a.id)
        if (p === undefined) return
        p.headed = true
        p.answered({ status: a.status, headers: a.headers.map(([n, v]) => [n, v]) })
        return
      }
      case 'piece': {
        const p = this.pending.get(a.id)
        if (p === undefined) return
        p.writer.write(a.bytes).then(
          () => this.act(core.visitor_took(a.id)),
          () => this.gone(a.id),
        )
        return
      }
      case 'end': {
        const p = this.pending.get(a.id)
        this.pending.delete(a.id)
        void p?.writer.close().catch(() => undefined)
        return
      }
      case 'fail': {
        const p = this.pending.get(a.id)
        this.pending.delete(a.id)
        if (p === undefined) return
        if (!p.headed) p.answered(null)
        void p.writer.abort().catch(() => undefined)
        void p.reader?.cancel().catch(() => undefined)
        return
      }
      case 'pull':
        void this.pull(a.id)
        return
      case 'accept':
        this.opening.get(a.id)?.(a.protocol)
        return
      case 'live':
        for (const ws of this.ctx.getWebSockets(`v:${a.id}`)) ws.send(a.data)
        return
      case 'shut':
        this.opening.get(a.id)?.(undefined)
        for (const ws of this.ctx.getWebSockets(`v:${a.id}`)) close_safely(ws, a.code, a.reason)
        return
    }
  }

  // Kept with the Mac's connection, so a handshake server woken from sleep knows the build it runs.
  private app_keep(app: App): void {
    for (const ws of this.ctx.getWebSockets('mac')) {
      try {
        ws.serializeAttachment(app)
      } catch {
        // A connection already closing keeps nothing.
      }
    }
  }

  // The Mac's word on a page: the visitor's answer is the handshake server's own (page_shown).
  private page_one(id: number, page: { status: number; cookie: string | null }): void {
    const p = this.pending.get(id)
    this.pending.delete(id)
    if (p === undefined) return
    p.headed = true
    p.answered({ page })
    void p.writer.close().catch(() => undefined)
  }

  // The next piece of a visitor's body, no larger than a frame carries.
  private async pull(id: number): Promise<void> {
    const p = this.pending.get(id)
    if (p === undefined) return
    try {
      let bytes = p.leftover
      p.leftover = null
      while (bytes === null || bytes.length === 0) {
        const read = p.reader === null ? { done: true as const } : await p.reader.read()
        if (read.done) return this.act(this.core!.visitor_done(id))
        bytes = read.value
      }
      if (bytes.length > piece_bytes_max) {
        p.leftover = bytes.subarray(piece_bytes_max)
        bytes = bytes.subarray(0, piece_bytes_max)
      }
      this.act(this.core!.visitor_piece(id, bytes))
    } catch {
      this.gone(id)
    }
  }

  private gone(id: number): void {
    const p = this.pending.get(id)
    this.pending.delete(id)
    if (p !== undefined && !p.headed) p.answered(null)
    this.act(this.core!.visitor_gone(id))
  }
}

function close_safely(ws: WebSocket, code: number, reason: string): void {
  try {
    ws.close(code, reason)
  } catch {
    ws.close(1011, '')
  }
}

function refusal(r: Refusal): Response {
  return new Response(`${r.words}\n`, {
    status: r.status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  })
}

const page_failed = 'The computer could not open this page.'
const fetch_failed = 'The handshake server could not fetch the app. Try again in a moment.'

// Whether the browser opens this as a page of its own, or in a frame, rather than fetching it for
// a page. A browser too old to say is taken at its word as fetching.
function navigation(headers: Headers): boolean {
  const mode = headers.get('sec-fetch-mode')
  const dest = headers.get('sec-fetch-dest')
  const framed = ['document', 'iframe', 'frame', 'embed', 'object', 'fencedframe']
  return mode === 'navigate' || mode === 'nested-navigate' || framed.includes(dest ?? '')
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

// The few parts of Cloudflare's runtime used here, so the project's type check reads this file.
declare global {
  interface DurableObjectNamespace {
    idFromName(name: string): unknown
    get(id: unknown): { fetch(input: RequestInfo, init?: RequestInit): Promise<Response> }
  }
  interface DurableObjectState {
    storage: {
      get<T>(key: string): Promise<T | undefined>
      put(key: string, value: unknown): Promise<void>
    }
    blockConcurrencyWhile<T>(run: () => Promise<T>): Promise<T>
    acceptWebSocket(ws: WebSocket, tags?: string[]): void
    getWebSockets(tag?: string): WebSocket[]
    getTags(ws: WebSocket): string[]
    setWebSocketAutoResponse(pair: WebSocketRequestResponsePair): void
  }
  interface WebSocket {
    serializeAttachment(value: unknown): void
    deserializeAttachment(): unknown
  }
  interface ResponseInit {
    webSocket?: WebSocket
    encodeBody?: 'automatic' | 'manual'
  }
  // eslint-disable-next-line no-var
  var WebSocketPair: { new (): { 0: WebSocket; 1: WebSocket } }
  // eslint-disable-next-line no-var
  var WebSocketRequestResponsePair: {
    new (request: string, response: string): WebSocketRequestResponsePair
  }
  type WebSocketRequestResponsePair = { readonly request: string; readonly response: string }
}
