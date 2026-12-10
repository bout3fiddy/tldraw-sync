// A device's own line in a real browser: a page opened from the door meets its computer and
// from then on asks the door for nothing of the board. Its reads, its writes and its live
// connection go down the line; a line dropped is met for again; and the door, which here
// carries only what the real one carries (door_stand_in.ts), is never asked for the rest.

import { expect, test, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import readline from 'node:readline'

// The test's door has a certificate of its own making: Chromium fetches a page's worker only
// when told to trust it, as it trusts the page.
test.use({ launchOptions: { args: ['--ignore-certificate-errors'] } })

type Ready = { door: string; session: string; code: string }
type Carried = { method: string; path: string }
type Door = { carried: Carried[]; refused: Carried[]; lines: number }

function computer() {
  const child = spawn('bun', ['tests/direct_board.ts'], { stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = readline.createInterface({ input: child.stdout! })[Symbol.asyncIterator]()
  const said = async () => {
    const line = await lines.next()
    if (line.done) throw new Error('The test computer stopped before it answered.')
    return JSON.parse(line.value) as unknown
  }
  const ask = async (word: 'door' | 'drop') => {
    child.stdin!.write(`${word}\n`)
    return (await said()) as Door
  }
  return { said, ask, stop: () => child.kill('SIGKILL') }
}

async function status_read(page: Page, session: string) {
  return page.evaluate(async (id) => {
    const answer = await fetch(`/api/status?session=${id}`, { cache: 'no-store' })
    return { status: answer.status, session: ((await answer.json()) as { session?: string }).session }
  }, session)
}

const board_paths = (door: Door) =>
  door.carried.filter(({ path }) => path.startsWith('/api/') || path === '/sync')

test('away, the page meets its computer and the door carries nothing of the board', async ({
  browser,
}) => {
  const board = computer()
  const context = await browser.newContext({ ignoreHTTPSErrors: true })

  try {
    const { door, session, code } = (await board.said()) as Ready
    const page = await context.newPage()
    const sockets: string[] = []
    page.on('websocket', (socket) => sockets.push(socket.url()))
    const root = page.locator('html')

    // Paired at the door, as the QR pairs a device: the page is the door's.
    await page.goto(`${door}/s/${session}/draw?device=${code}`)
    expect(new URL(page.url()).origin).toBe(door)

    // No home road here: the page meets its computer, and its line opens.
    await expect(root).toHaveAttribute('data-board-line', 'open', { timeout: 30_000 })
    await expect(root).toHaveAttribute('data-board-road', 'door')
    await expect(page.locator('.tl-canvas')).toBeVisible()

    // The board is live on the line: the canvas is connected, and no socket went by the door.
    await expect.poll(async () => (await board.ask('door')).lines).toBe(1)
    expect(sockets).toEqual([])
    expect(await status_read(page, session)).toEqual({ status: 200, session })

    // A write goes down the line as well, and is the door's page's own: not turned away.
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

    // The door carried the app, the pairing and the meeting, and was asked for nothing else.
    const first = await board.ask('door')
    expect(first.refused).toEqual([])
    expect(board_paths(first).map(({ path }) => path).sort()).toEqual(
      expect.arrayContaining(['/api/direct', '/api/road']),
    )
    const allowed = ['/api/direct', '/api/direct/more', '/api/road', '/api/devices/pair']
    expect(board_paths(first).filter(({ path }) => !allowed.includes(path))).toEqual([])

    // The computer drops the line, as one that slept does: the page meets it again by itself,
    // and what it asks then is answered on the new line.
    await board.ask('drop')
    await expect.poll(async () => (await board.ask('door')).lines, { timeout: 30_000 }).toBe(1)
    await expect(root).toHaveAttribute('data-board-line', 'open', { timeout: 30_000 })
    expect(await status_read(page, session)).toEqual({ status: 200, session })

    const last = await board.ask('door')
    expect(last.refused).toEqual([])
    expect(sockets).toEqual([])
    expect(board_paths(last).filter(({ path }) => !allowed.includes(path))).toEqual([])
  } finally {
    await context.close()
    board.stop()
  }
})
