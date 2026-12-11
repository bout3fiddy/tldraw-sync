// A device's own line in a real browser: a page opened from the handshake server meets its computer and
// from then on asks the handshake server for nothing of the board. Its reads, its writes and its live
// connection go down the line; a line dropped is met for again; and the handshake server, which here
// carries only what the real one carries (handshake_stand_in.ts), is never asked for the rest.

import { expect, test, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import readline from 'node:readline'

// The test's handshake has a certificate of its own making: Chromium fetches a page's worker only
// when told to trust it, as it trusts the page.
test.use({ launchOptions: { args: ['--ignore-certificate-errors'] } })

type Ready = { handshake: string; session: string; code: string; video_hash: string }
type Carried = { method: string; path: string }
type Handshake = { carried: Carried[]; refused: Carried[]; lines: number; live: number }

function computer() {
  const child = spawn('bun', ['tests/direct_board.ts'], { stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = readline.createInterface({ input: child.stdout! })[Symbol.asyncIterator]()
  const said = async () => {
    const line = await lines.next()
    if (line.done) throw new Error('The test computer stopped before it answered.')
    return JSON.parse(line.value) as unknown
  }
  const ask = async (word: 'handshake' | 'drop') => {
    child.stdin!.write(`${word}\n`)
    return (await said()) as Handshake
  }
  return { said, ask, stop: () => child.kill('SIGKILL') }
}

async function status_read(page: Page, session: string) {
  return page.evaluate(async (id) => {
    const answer = await fetch(`/api/status?session=${id}`, { cache: 'no-store' })
    return { status: answer.status, session: ((await answer.json()) as { session?: string }).session }
  }, session)
}

// All the handshake server may carry of a board: the words a meeting takes.
const meeting_paths = ['/api/direct', '/api/direct/more', '/api/road', '/api/devices/pair']

const board_paths = (handshake: Handshake) =>
  handshake.carried.filter(({ path }) => path.startsWith('/api/') || path === '/sync')

test('away, the page meets its computer and the handshake server carries nothing of the board', async ({
  browser,
}) => {
  const board = computer()
  const context = await browser.newContext({ ignoreHTTPSErrors: true })

  try {
    const { handshake, session, code, video_hash } = (await board.said()) as Ready
    const page = await context.newPage()
    const sockets: string[] = []
    page.on('websocket', (socket) => sockets.push(socket.url()))
    const root = page.locator('html')

    // Paired at the handshake server, as the QR pairs a device: the page is the handshake server's.
    await page.goto(`${handshake}/s/${session}/draw?device=${code}`)
    expect(new URL(page.url()).origin).toBe(handshake)

    // No home road here: the page meets its computer, and its line opens.
    await expect(root).toHaveAttribute('data-board-line', 'open', { timeout: 30_000 })
    await expect(root).toHaveAttribute('data-board-road', 'handshake')
    await expect(page.locator('.tl-canvas')).toBeVisible()

    // The board is live on the line: the canvas is connected, and no socket went by the handshake server.
    await expect.poll(async () => (await board.ask('handshake')).lines).toBe(1)
    expect(sockets).toEqual([])
    // Its live connection crosses by the line's second channel, where no picture holds it up.
    await expect.poll(async () => (await board.ask('handshake')).live).toBeGreaterThanOrEqual(1)
    expect(await status_read(page, session)).toEqual({ status: 200, session })

    // A write goes down the line as well, and is the handshake server's page's own: not turned away.
    const written = await page.evaluate(async (id) => {
      const answer = await fetch(`/api/whiteboard/event/v2?session=${id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      })
      return answer.status
    }, session)
    expect(written).not.toBe(403)
    expect(written).not.toBe(404)

    // A picture the page shows by its address is fetched by the browser itself: the page's
    // worker hands it to the page, and it too comes down the line.
    const shown = await page.evaluate(async (id) => {
      const canvas = document.createElement('canvas')
      canvas.width = 64
      canvas.height = 48
      canvas.getContext('2d')!.fillRect(0, 0, 64, 48)
      const png = canvas.toDataURL('image/png').split(',')[1]!
      const put = await fetch(`/api/picture?session=${id}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ png }),
      })
      const kept = (await put.json()) as { hash: string }
      const image = new Image()
      const loaded = new Promise<boolean>((done) => {
        image.onload = () => done(true)
        image.onerror = () => done(false)
      })
      image.src = `/api/picture?session=${id}&hash=${kept.hash}`
      document.body.append(image)
      const carried = navigator.serviceWorker.controller !== null
      return { put: put.status, loaded: await loaded, width: image.naturalWidth, carried }
    }, session)
    expect(shown).toEqual({ put: 200, loaded: true, width: 64, carried: true })

    // The board calls a picture by its digest unchanging: it is kept, as the browser kept it
    // when it fetched these itself, and shown again without being asked for again.
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const kept = await (await caches.open('board-media-1')).keys()
          return kept.filter((request) => request.url.includes('/api/picture')).length
        }),
      )
      .toBe(1)

    // A video on the board loads and plays by its address over the line, with Range requests
    // carried by the worker and none hitting the handshake server.
    const played = await page.evaluate(
      async ({ id, hash }) => {
        const video = document.createElement('video')
        video.preload = 'metadata'
        video.playsInline = true
        video.muted = true
        video.src = `/api/video?session=${id}&hash=${hash}#t=0.1`
        document.body.append(video)
        const ready = await new Promise<boolean>((done) => {
          const timer = setTimeout(() => done(false), 10_000)
          video.onloadeddata = () => {
            clearTimeout(timer)
            done(true)
          }
          video.onerror = () => {
            clearTimeout(timer)
            done(false)
          }
        })
        if (!ready) return { ready, w: 0, paused: true }
        video.currentTime = 0
        await video.play()
        return { ready, w: video.videoWidth, paused: video.paused }
      },
      { id: session, hash: video_hash },
    )
    expect(played).toEqual({ ready: true, w: 160, paused: false })

    // The handshake server carried the app, the pairing and the meeting, and was asked for nothing else.
    const first = await board.ask('handshake')
    expect(first.refused).toEqual([])
    expect(board_paths(first).map(({ path }) => path).sort()).toEqual(
      expect.arrayContaining(['/api/direct', '/api/road']),
    )
    expect(board_paths(first).filter(({ path }) => !meeting_paths.includes(path))).toEqual([])

    // The computer drops the line, as one that slept does: the page meets it again by itself,
    // and what it asks then is answered on the new line.
    await board.ask('drop')
    await expect.poll(async () => (await board.ask('handshake')).lines, { timeout: 30_000 }).toBe(1)
    await expect(root).toHaveAttribute('data-board-line', 'open', { timeout: 30_000 })
    expect(await status_read(page, session)).toEqual({ status: 200, session })

    const last = await board.ask('handshake')
    expect(last.refused).toEqual([])
    expect(sockets).toEqual([])
    expect(board_paths(last).filter(({ path }) => !meeting_paths.includes(path))).toEqual([])

    // Found in review: a third page of one device closed the first's line, which asked again
    // and closed the second's, without end. Each page keeps its own, and none asks again.
    const others = [await context.newPage(), await context.newPage()]
    for (const other of others) {
      await other.goto(`${handshake}/s/${session}/draw`)
      await expect(other.locator('html')).toHaveAttribute('data-board-line', 'open', {
        timeout: 30_000,
      })
    }
    await expect.poll(async () => (await board.ask('handshake')).lines).toBe(3)
    const meetings = (handshake: Handshake) => handshake.carried.filter(({ path }) => path === '/api/direct')
    const met = meetings(await board.ask('handshake')).length
    await page.waitForTimeout(6000)
    const later = await board.ask('handshake')
    expect(meetings(later).length).toBe(met)
    expect(later.lines).toBe(3)
    for (const each of [page, ...others]) {
      await expect(each.locator('html')).toHaveAttribute('data-board-line', 'open')
      expect(await status_read(each, session)).toEqual({ status: 200, session })
    }
  } finally {
    await context.close()
    board.stop()
  }
})

test('on a network that keeps the two apart, the page says why and the handshake server carries nothing', async ({
  browser,
}) => {
  const board = computer()
  const context = await browser.newContext({ ignoreHTTPSErrors: true })

  try {
    const { handshake, session, code, video_hash } = (await board.said()) as Ready
    const page = await context.newPage()
    const sockets: string[] = []
    page.on('websocket', (socket) => sockets.push(socket.url()))
    const root = page.locator('html')

    // A network that lets nothing through but web pages: the page finds no way out of it but
    // by a relay, and it has none. The meeting is had, and the two never find each other.
    await page.addInitScript(() => {
      const Peer = window.RTCPeerConnection
      const shut = window as unknown as { network_shut: boolean }
      shut.network_shut = true
      window.RTCPeerConnection = class extends Peer {
        constructor(config?: RTCConfiguration) {
          super(shut.network_shut ? { ...config, iceTransportPolicy: 'relay' } : config)
        }
      }
    })
    await page.goto(`${handshake}/s/${session}/draw?device=${code}`)

    await expect(root).toHaveAttribute('data-board-line', 'blocked', { timeout: 40_000 })
    await expect(root).toHaveAttribute('data-board-line-why', 'web_only')
    const notice = page.getByRole('status').filter({ hasText: 'cannot be reached from this network' })
    await expect(notice).toBeVisible()
    await expect(notice).toContainText('It lets nothing through but web pages.')

    // What the page asks of its board now fails, as it does with no network: it is not sent
    // by the handshake server instead, and neither is its live connection.
    const failed = await page.evaluate(async (id) => {
      try {
        return (await fetch(`/api/status?session=${id}`, { cache: 'no-store' })).status
      } catch (error) {
        return (error as Error).name
      }
    }, session)
    expect(failed).toBe('TypeError')

    // Found in review: a picture the page could not fetch was waited on for twenty seconds
    // and then asked of the handshake server. It fails at once, as the page's own request did.
    const picture = await page.evaluate(async (id) => {
      const began = performance.now()
      const image = new Image()
      const loaded = new Promise<boolean>((done) => {
        image.onload = () => done(true)
        image.onerror = () => done(false)
      })
      image.src = `/api/picture?session=${id}&hash=${'0'.repeat(64)}`
      const carried = navigator.serviceWorker.controller !== null
      return { loaded: await loaded, quick: performance.now() - began < 5000, carried }
    }, session)
    expect(picture).toEqual({ loaded: false, quick: true, carried: true })
    const shut = await board.ask('handshake')
    expect(shut.lines).toBe(0)
    expect(shut.refused).toEqual([])
    expect(sockets).toEqual([])
    expect(board_paths(shut).every(({ path }) => meeting_paths.includes(path))).toBe(true)

    // Another network, and the page told of it: the two meet, and the notice goes.
    await page.evaluate(() => {
      ;(window as unknown as { network_shut: boolean }).network_shut = false
      window.dispatchEvent(new Event('online'))
    })
    await expect(root).toHaveAttribute('data-board-line', 'open', { timeout: 30_000 })
    await expect(notice).toHaveCount(0)
    await expect.poll(async () => (await board.ask('handshake')).lines).toBe(1)
    const met = await page.evaluate(async (id) => {
      return (await fetch(`/api/status?session=${id}`, { cache: 'no-store' })).status
    }, session)
    expect(met).toBe(200)
  } finally {
    await context.close()
    board.stop()
  }
})
