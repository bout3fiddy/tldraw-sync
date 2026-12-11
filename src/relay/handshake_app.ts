// The app a handshake server serves: our own build, never a Mac's. Each build of ours is published
// as a pack (app_pack.ts, release.yml) under its id; a handshake server fetches the one its Mac
// names, checks that the files are the ones the id names, and keeps the pack in Cloudflare's store,
// so it is fetched once. An id no build of ours has is shown as that, and the Mac's own pages are
// never the answer.

import {
  app_bytes_max,
  app_id,
  app_id_pattern,
  app_pack_decode,
  app_type,
  page_native,
  type App,
} from '../shared/app_pack'
import { assert } from '../shared/assert'
import { license_bind, license_ours } from '../shared/canvas_license_key'
import { generation_valid } from '../shared/generation'

export type AppStore = {
  get(key: string, options: { type: 'arrayBuffer'; cacheTtl: number }): Promise<ArrayBuffer | null>
  put(key: string, value: ArrayBuffer, options: { expirationTtl: number }): Promise<void>
}

export type AppEnv = {
  readonly APPS: AppStore
  // Where the packs are published: a pack is <APP_RELEASES>app-<id>.pack.
  readonly APP_RELEASES: string
}

export type Pack = ReadonlyMap<string, Uint8Array>

// The headers every answer of the handshake server's own carries, as it carries on the Mac's.
export const handshake_headers: Readonly<Record<string, string>> = {
  'strict-transport-security': 'max-age=31536000',
  'x-frame-options': 'DENY',
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
}

const kept_seconds = 90 * 24 * 3600
const missing_ms = 60_000
const held_max = 3
const loads_max = 2
const missing_max = 256
const fetches_max = 20
const fetch_window_ms = 60_000

// What this copy of the handshake server holds, shared by every handshake server it runs, each
// bounded whatever a Mac names: the builds in use, the last used kept longest; the names of builds
// not found, each asked for again a minute on, as it may have been published since, and never
// taking a build's place; how many builds are loading; and how many times the releases were asked
// this minute.
const held = new Map<string, Promise<Pack | null>>()
const missing = new Map<string, number>()
const counts = { loading: 0, fetched: 0, window_ms: 0 }

export class Busy extends Error {}

// The build by its id: held, or loaded if few are loading. Null for one never published; a
// rejection (Busy, or a store that did not answer) is no answer, and the next visit asks again.
export function app_pack(env: AppEnv, id: string, now_ms: number): Promise<Pack | null> {
  assert(app_id_pattern.test(id), 'a build is named by its digest')
  const found = held.get(id)
  if (found !== undefined) {
    held.delete(id)
    held.set(id, found)
    return found
  }
  if ((missing.get(id) ?? 0) > now_ms) return Promise.resolve(null)
  if (counts.loading >= loads_max) return Promise.reject(new Busy('busy'))

  counts.loading += 1
  const loaded = pack_load(env, id, now_ms).finally(() => (counts.loading -= 1))
  const entry = loaded.then((pack) => {
    if (pack === null) {
      if (held.get(id) === entry) held.delete(id)
      missing.delete(id)
      missing.set(id, now_ms + missing_ms)
      while (missing.size > missing_max) missing.delete(missing.keys().next().value!)
    }
    return pack
  })
  entry.catch(() => held.get(id) === entry && held.delete(id))
  held.set(id, entry)
  while (held.size > held_max) held.delete(held.keys().next().value!)
  const bounded = held.size <= held_max && missing.size <= missing_max
  assert(bounded, 'a handshake server holds a bounded amount')
  assert(counts.loading <= loads_max, 'a handshake server loads few builds at once')
  return entry
}

async function pack_load(env: AppEnv, id: string, now_ms: number): Promise<Pack | null> {
  const key = `app:${id}`
  const kept = await env.APPS.get(key, { type: 'arrayBuffer', cacheTtl: 60 })
  const known = kept === null ? null : app_pack_decode(new Uint8Array(kept))
  // The kept copy is checked as a fetched one is: the id is the whole of what makes it ours.
  if (known !== null && (await app_id(known)) === id) return pack_map(known)

  if (now_ms - counts.window_ms >= fetch_window_ms) {
    counts.fetched = 0
    counts.window_ms = now_ms
  }
  if (counts.fetched >= fetches_max) throw new Busy('the releases were asked enough this minute')
  counts.fetched += 1

  assert(/^https?:\/\/[^/]+\/(.*\/)?$/.test(env.APP_RELEASES), 'packs are published at an address')
  const answer = await fetch(`${env.APP_RELEASES}app-${id}.pack`, { redirect: 'follow' })
  if (answer.status === 404) return null
  if (!answer.ok) throw new Error(`the packs answered ${answer.status}`)

  const bytes = await body_bounded(answer, app_bytes_max)
  const files = bytes === null ? null : app_pack_decode(bytes)
  // A pack whose files are not the ones its name says is no build of ours.
  if (files === null || (await app_id(files)) !== id) return null

  // Kept while the visitor is already answered: a copy not kept is fetched once more, no worse.
  const keep = env.APPS.put(key, bytes!.buffer as ArrayBuffer, { expirationTtl: kept_seconds })
  keep.catch(() => undefined)
  return pack_map(files)
}

function pack_map(files: readonly { path: string; bytes: Uint8Array }[]): Pack {
  return new Map(files.map((f) => [f.path, f.bytes]))
}

async function body_bounded(answer: Response, max: number): Promise<Uint8Array | null> {
  const said = Number(answer.headers.get('content-length') ?? 0)
  if (said > max || answer.body === null) return null
  const reader = answer.body.getReader()
  const parts: Uint8Array[] = []
  let length = 0
  for (;;) {
    const read = await reader.read()
    if (read.done) break
    length += read.value.length
    if (length > max) {
      await reader.cancel()
      return null
    }
    parts.push(read.value)
  }
  const bytes = new Uint8Array(length)
  let at = 0
  for (const part of parts) {
    bytes.set(part, at)
    at += part.length
  }
  assert(at === length && length <= max, 'a body read whole and bounded')
  return bytes
}

// The board's page from the build: marked as the Mac marks it, with our key on it.
export function app_page(pack: Pack, app: App, cookie: string | null, head: boolean): Response {
  const index = pack.get('/index.html')
  if (index === undefined) return handshake_text(503, 'This build of tldraw-sync has no page.')
  const html = page_native(new TextDecoder().decode(index), app.generation)
  const page = license_bind(html, license_ours)
  const headers = new Headers({
    ...handshake_headers,
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
  })
  if (cookie !== null) headers.append('set-cookie', cookie)
  return new Response(head ? null : page, { headers })
}

// One of the build's files. Those in /assets/ carry their content's hash in their name.
export function app_file(pack: Pack, path: string, head: boolean): Response {
  const bytes = pack.get(path)
  if (bytes === undefined || path === '/index.html') return handshake_text(404, 'Nothing here.')
  const cache = path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache'
  const headers = { ...handshake_headers, 'content-type': app_type(path), 'cache-control': cache }
  return new Response(head ? null : (bytes as Uint8Array<ArrayBuffer>), { headers })
}

// What a device not paired with the Mac sees at its handshake server, in a board's place.
export function pair_first(): Response {
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Pair this device</title>
<style>
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #f5f2ea;
    color: #23302a; font: 18px/1.5 -apple-system, system-ui, sans-serif; }
  main { max-width: 26rem; padding: 2rem; }
  h1 { color: #2f5d46; font-size: 1.5rem; margin: 0 0 0.75rem; }
  p { margin: 0; }
</style></head>
<body><main><h1>Pair this device first</h1><p>On your computer, open the board and press
<b>Open on a phone or tablet</b>. Then scan the code with this device.</p></main></body></html>
`
  const headers = {
    ...handshake_headers,
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
  }
  return new Response(html, { status: 403, headers })
}

export const build_unknown =
  'This computer runs a build of tldraw-sync that was never published, so its handshake ' +
  'server cannot show it. Install a release on it, or publish the build first.'

export function handshake_text(status: number, words: string): Response {
  assert(status >= 400 && status <= 599, 'the handshake server speaks for itself only to refuse')
  const headers = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }
  return new Response(`${words}\n`, { status, headers: { ...handshake_headers, ...headers } })
}

// The build the Mac's connection keeps, as the handshake server kept it: one, or none when it
// cannot tell.
export function app_said(kept: unknown[]): App | null {
  const apps = kept.filter(
    (a): a is App =>
      typeof a === 'object' &&
      a !== null &&
      typeof (a as App).id === 'string' &&
      app_id_pattern.test((a as App).id) &&
      ((a as App).generation === null || generation_valid((a as App).generation)),
  )
  return new Set(apps.map((a) => JSON.stringify(a))).size === 1 ? apps[0]! : null
}
