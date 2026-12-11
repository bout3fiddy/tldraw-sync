// The board's pictures, recordings and videos, when a page shows them by their address (an
// image, a player): the browser fetches those itself, where the page cannot send them by the
// road it has open to its computer (src/client/roads.ts). This worker hands each such request
// to the page that made it, which fetches it by its road and passes the answer back a piece
// at a time. Everything else is left to the browser: the app's own files, and whatever the
// page fetches itself. A page that does not answer is not waited on: the request goes out as
// the browser would have sent it. One the page says it could not fetch fails here, at once.
//
// What the board says never changes (a picture by its digest) is kept, as the browser's own
// cache kept it when it fetched these itself: shown again, it is not fetched again.

const head_wait_ms = 20000
const kept_name = 'board-media-1'
const kept_bytes_max = 16 * 1024 * 1024
const range_buffer_bytes_max = 2 * 1024 * 1024

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)

  if (url.origin !== self.location.origin || request.method !== 'GET') return
  if (!url.pathname.startsWith('/api/') || request.headers.has('x-board-sw')) return
  const video_range = url.pathname === '/api/video' && request.headers.has('range')
  if (request.destination === '' && !video_range) return

  event.respondWith(kept_or_asked(event))
})

async function kept_or_asked(event) {
  const request = event.request
  const ranged = request.headers.has('range')
  const cache = ranged ? null : await caches.open(kept_name).catch(() => null)
  const kept = cache ? await cache.match(request.url).catch(() => undefined) : undefined

  if (kept) return kept

  const answer = await by_page(event).catch(() => fetch(request))

  if (cache && keepable(answer)) {
    const copy = answer.clone()
    event.waitUntil(cache.put(request.url, copy).catch(() => undefined))
  }
  return answer
}

// Only a whole answer the board called unchanging, of a size worth keeping.
function keepable(answer) {
  const said = answer.headers.get('cache-control') || ''
  const length = Number(answer.headers.get('content-length') || 'NaN')
  if (answer.status !== 200 || !said.includes('immutable') || said.includes('no-store')) return false
  return Number.isFinite(length) && length > 0 && length <= kept_bytes_max
}

// Safari's media player on iPadOS can issue video range requests without a clientId: fall back
// to an open controlled window so the request still rides the page's road instead of hitting
// the handshake server.
async function client_for(event) {
  if (event.clientId) {
    const direct = await self.clients.get(event.clientId)
    if (direct) return direct
  }
  const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: false })
  return (
    open.find((one) => one.focused) ||
    open.find((one) => one.visibilityState === 'visible') ||
    open[0]
  )
}

async function by_page(event) {
  const request = event.request
  const client = await client_for(event)

  if (!client) return fetch(request)

  const url = new URL(request.url)
  const channel = new MessageChannel()
  const port = channel.port1
  const headers = []
  for (const name of ['range', 'accept', 'if-none-match', 'if-modified-since', 'if-range']) {
    const value = request.headers.get(name)
    if (value !== null) headers.push([name, value])
  }

  let head_take = null
  let piece_take = null
  let failed = false
  const waiting = []
  const head = new Promise((resolve) => (head_take = resolve))
  port.onmessage = ({ data }) => {
    if (data.head || data.pass) return head_take(data)
    if (data.fail) failed = true
    // Failed before it began: nothing more is waited for.
    if (data.fail) head_take(data)
    if (piece_take) {
      const take = piece_take
      piece_take = null
      take(data)
    } else {
      waiting.push(data)
    }
  }
  const media = { path: url.pathname + url.search, headers }
  client.postMessage({ board_media: media }, [channel.port2])

  const first = await Promise.race([
    head,
    new Promise((resolve) => setTimeout(() => resolve({ pass: true }), head_wait_ms)),
  ])

  if (first.pass) {
    port.postMessage({ stop: true })
    port.close()
    return fetch(request)
  }
  if (first.fail) {
    port.close()
    return Response.error()
  }

  const next = () =>
    waiting.length > 0
      ? Promise.resolve(waiting.shift())
      : new Promise((resolve) => (piece_take = resolve))
  const bodiless = [204, 205, 304].includes(first.head.status)
  if (bodiless) {
    port.postMessage({ stop: true })
    port.close()
    return new Response(null, first.head)
  }

  // Safari's AVPlayer can reject ReadableStream-backed 206 responses (such as the initial
  // bytes=0-1 probe and small range chunks). Buffer small partial answers into a single byte
  // array before handing them back.
  const response_headers = new Headers(first.head.headers)
  const content_length = Number(response_headers.get('content-length') || 'NaN')
  const buffer_range =
    first.head.status === 206 &&
    Number.isFinite(content_length) &&
    content_length > 0 &&
    content_length <= range_buffer_bytes_max
  if (buffer_range) {
    const chunks = []
    let total = 0
    for (;;) {
      port.postMessage({ more: true })
      const data = await next()
      if (data.piece) {
        const chunk = new Uint8Array(data.piece)
        total += chunk.byteLength
        if (total > range_buffer_bytes_max) {
          port.postMessage({ stop: true })
          port.close()
          return Response.error()
        }
        chunks.push(chunk)
        continue
      }
      port.close()
      if (!data.end || failed) return Response.error()
      break
    }
    const whole = new Uint8Array(total)
    let at = 0
    for (const chunk of chunks) {
      whole.set(chunk, at)
      at += chunk.byteLength
    }
    return new Response(whole, first.head)
  }

  const body = new ReadableStream({
    async pull(controller) {
      port.postMessage({ more: true })
      const data = await next()
      if (data.piece) return controller.enqueue(new Uint8Array(data.piece))
      port.close()
      if (data.end && !failed) return controller.close()
      controller.error(new TypeError('The picture did not arrive whole.'))
    },
    cancel() {
      port.postMessage({ stop: true })
      port.close()
    },
  })
  return new Response(body, first.head)
}
