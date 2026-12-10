// The home road in a real browser: a page opened from the handshake server talks straight to the computer
// while it is at home with it, takes its own line (direct_road.ts) when the computer's own
// address stops answering, and goes home again when it answers once more. The handshake server is never
// asked for anything of the board. The computer is home_road_board.ts: a stand-in for its handshake server
// and its own name, both on this machine, with no Cloudflare between.

import { expect, test, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import readline from 'node:readline'

type Ready = { handshake: string; home: string; session: string; code: string }

function computer() {
  const child = spawn('bun', ['tests/home_road_board.ts'], { stdio: ['pipe', 'pipe', 'inherit'] })
  const lines = readline.createInterface({ input: child.stdout! })[Symbol.asyncIterator]()
  const said = async () => {
    const line = await lines.next()
    if (line.done) throw new Error('The test computer stopped before it answered.')
    return JSON.parse(line.value) as unknown
  }
  const tell = async (word: 'home' | 'away') => {
    child.stdin!.write(`${word}\n`)
    const answer = (await said()) as { at_home: boolean; refused: unknown[] }
    expect(answer.at_home).toBe(word === 'home')
    // Whatever road the page is on, the handshake server was asked for nothing of the board.
    expect(answer.refused).toEqual([])
  }
  return { said, tell, stop: () => child.kill('SIGKILL') }
}

// What the page gets when it reads its board's status, and the addresses it asked on the way.
async function status_read(page: Page, session: string) {
  const asked: string[] = []
  const note = (request: { url(): string }) => {
    if (request.url().includes('/api/status')) asked.push(request.url())
  }
  page.on('request', note)
  const read = await page.evaluate(async (id) => {
    const answer = await fetch(`/api/status?session=${id}`, { cache: 'no-store' })
    return { status: answer.status, session: ((await answer.json()) as { session?: string }).session }
  }, session)
  page.off('request', note)
  return { read, asked }
}

test('at home the page talks straight to the computer, and away it takes its own line', async ({
  browser,
}) => {
  const board = computer()
  const context = await browser.newContext({ ignoreHTTPSErrors: true })

  try {
    const { handshake, home, session, code } = (await board.said()) as Ready
    const page = await context.newPage()
    const sockets: string[] = []
    page.on('websocket', (socket) => sockets.push(socket.url()))
    // Each meeting the page asks the handshake server for.
    const meetings: string[] = []
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/direct') meetings.push(request.url())
    })
    const root = page.locator('html')
    const by = (origin: string) => origin.replace('https', 'wss')

    // Paired at the handshake server, as the QR pairs a device: the page is the handshake server's.
    await page.goto(`${handshake}/s/${session}/draw?device=${code}`)
    expect(new URL(page.url()).origin).toBe(handshake)

    // At home: the live connection and the page's reads go to the computer's own name.
    await expect(root).toHaveAttribute('data-board-road', 'home')
    await expect.poll(() => sockets.at(-1) ?? '').toContain(`${by(home)}/sync?`)
    expect(sockets.at(-1)).toContain('road=')
    expect(sockets.filter((url) => url.startsWith(by(handshake)))).toEqual([])
    const at_home = await status_read(page, session)
    expect(at_home.read).toEqual({ status: 200, session })
    expect(at_home.asked.every((url) => url.startsWith(home))).toBe(true)
    expect(at_home.asked.length).toBeGreaterThan(0)

    // Found in review: at home every load met for a line it had no use for. None is asked for.
    expect(meetings).toEqual([])
    await expect(root).toHaveAttribute('data-board-line', 'idle')

    // The handshake server's cookie is the handshake server's alone: the computer's own name was sent none.
    expect(await context.cookies(home)).toEqual([])

    // Away: the computer's own address is silent. The page meets its computer and takes its
    // own line: no connection is made by the handshake server, and a read still answers.
    await board.tell('away')
    await expect(root).toHaveAttribute('data-board-road', 'handshake', { timeout: 60_000 })
    await expect(root).toHaveAttribute('data-board-line', 'open', { timeout: 60_000 })
    expect(sockets.filter((url) => url.startsWith(by(handshake)))).toEqual([])
    const away = await status_read(page, session)
    expect(away.read).toEqual({ status: 200, session })
    expect(away.asked).toEqual([])

    // Home again, and the network says so: straight to the computer once more, connection too.
    await board.tell('home')
    await page.waitForTimeout(2100)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(root).toHaveAttribute('data-board-road', 'home')
    await expect.poll(() => sockets.at(-1) ?? '').toContain(`${by(home)}/sync?`)
    const back = await status_read(page, session)
    expect(back.read).toEqual({ status: 200, session })
    expect(back.asked.every((url) => url.startsWith(home))).toBe(true)
    expect(back.asked.length).toBeGreaterThan(0)

    // The line it took while away rests, now there is a nearer road, and is not met for again.
    await expect(root).toHaveAttribute('data-board-line', 'idle', { timeout: 15_000 })
    const met = meetings.length
    expect(met).toBeGreaterThan(0)
    await page.waitForTimeout(3000)
    expect(meetings.length).toBe(met)
    await expect(root).toHaveAttribute('data-board-line', 'idle')
    await board.tell('home')
  } finally {
    await context.close()
    board.stop()
  }
})
