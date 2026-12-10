// The board's pictures, recordings and videos, when a page shows them by their address (an
// image, a player): the browser fetches those itself, where the page cannot send them by the
// road it has open to its computer (src/client/roads.ts). This worker hands each such request
// to the page that made it, which fetches it by its road and passes the answer back a piece
// at a time. Everything else is left to the browser: the app's own files, and whatever the
// page fetches itself. A page that does not answer is not waited on: the request goes out as
// the browser would have sent it.

const head_wait_ms = 20000

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)

  if (url.origin !== self.location.origin || request.method !== 'GET') return
  if (!url.pathname.startsWith('/api/') || request.destination === '') return

  event.respondWith(by_page(event).catch(() => fetch(request)))
})

async function by_page(event) {
  const request = event.request
  const client = event.clientId ? await self.clients.get(event.clientId) : undefined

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

  const next = () =>
    waiting.length > 0
      ? Promise.resolve(waiting.shift())
      : new Promise((resolve) => (piece_take = resolve))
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
  const bodiless = [204, 205, 304].includes(first.head.status)
  return new Response(bodiless ? null : body, first.head)
}
