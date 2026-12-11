// A page gets the board back by itself, whichever way the network fails it: nobody has to
// reload. An attempt can hang, as one begun while an iPad's Wi-Fi dozes; a connection can open
// and never be answered; and one held open can die without a word while the iPad sleeps, the
// drawing's and the chat's alike.
// Method: the pad reaches the board through a relay that can fail in each of these ways.

import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { canvas_editor } from './canvas_editor'
import { board_linked, chat_open, ipad_portrait } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

async function relay(port: number) {
  // `silent`: a new connection is taken and nothing is said on it. `unanswered`: so many of the
  // next live connections open, and then nothing the board says on them arrives.
  const state = { silent: false, held: 0, unanswered: 0, unheard: 0 }
  const open = new Set<net.Socket>()
  const dead = new WeakSet<net.Socket>()
  const forgotten = new WeakSet<net.Socket>()
  const server = net.createServer((near) => {
    open.add(near)
    near.on('close', () => open.delete(near))
    near.on('error', () => near.destroy())

    if (state.silent) return void state.held++

    const far = net.connect(port, '127.0.0.1')
    let opened_only = false

    // The board closes a page it has not heard from. One that is cut off never learns of it.
    const ended = () => void (dead.has(near) || near.destroy())
    far.on('error', ended)
    far.on('close', ended)
    near.on('close', () => far.destroy())
    near.on('data', (bytes) => {
      if (state.unanswered > 0 && /^GET \/sync.*upgrade: websocket/is.test(String(bytes))) {
        state.unanswered--
        opened_only = true
      }

      if (forgotten.has(near)) return void near.resetAndDestroy()

      if (!dead.has(near)) far.write(bytes)
    })
    far.on('data', (bytes) => {
      if (!dead.has(near)) near.write(bytes)

      if (opened_only && !dead.has(near)) {
        dead.add(near)
        state.unheard++
      }
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as net.AddressInfo
  return {
    state,
    origin: `http://127.0.0.1:${address.port}`,
    // Every connection in hand is cut, as a network is when it drops.
    cut: () => open.forEach((socket) => socket.destroy()),

    // Every connection in hand stays open and carries nothing more, as when an iPad slept.
    deaden: () => open.forEach((socket) => dead.add(socket)),

    // The same, but the other side is there and knows nothing of them: it says so to whoever
    // sends something. A page that only waits for an answer is never told.
    forget: () => open.forEach((socket) => void (dead.add(socket), forgotten.add(socket))),
    close: () => {
      open.forEach((socket) => socket.destroy())
      server.close()
    },
  }
}

async function sight_set(page: Page, seen: boolean) {
  await page.evaluate((seen) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => !seen })
    document.dispatchEvent(new Event('visibilitychange'))
  }, seen)
}

test('a reconnect that hangs is made again by the page, with no reload', async ({ browser }) => {
  await board_linked(browser, async ({ origin, session }) => {
    const way = await relay(Number(new URL(origin).port))
    const profile = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })

    try {
      const pad = await profile.newPage()
      let loads = 0
      pad.on('load', () => loads++)
      await pad.goto(`${way.origin}/s/${session}/draw`)
      await expect(pad.getByRole('button', { name: 'Pen', exact: true })).toBeVisible()
      await chat_open(pad)
      const notice = pad.locator('.chat__notice')
      await expect(notice).toHaveCount(0)

      // The network drops, and what comes back takes each new connection and says nothing.
      way.state.silent = true
      way.cut()
      await expect(notice).toContainText('Lost the computer')
      await expect.poll(() => way.state.held).toBeGreaterThan(0)

      // The board can be reached again. The attempt in hand still hangs: only a new one gets
      // through, and the page makes it.
      way.state.silent = false
      await expect(notice).toHaveCount(0, { timeout: 15_000 })
      expect(loads).toBe(1)
    } finally {
      await profile.close()
      way.close()
    }
  })
})

test('a connection that opens and is never answered is made again, with what was drawn', async ({
  browser,
}) => {
  await board_linked(browser, async ({ bound, root, origin, session }) => {
    const way = await relay(Number(new URL(origin).port))
    const profile = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
    const file = path.join(root, 'few.ts')
    fs.writeFileSync(file, 'export const one = 1')

    try {
      const pad = await profile.newPage()
      let loads = 0
      pad.on('load', () => loads++)
      await pad.goto(`${way.origin}/s/${session}/draw`)
      await expect(pad.getByRole('button', { name: 'Pen', exact: true })).toBeVisible()
      await chat_open(pad)
      const notice = pad.locator('.chat__notice')

      // The network drops and is back at once, but the answer to the page's return is lost.
      way.state.unanswered = 1
      way.cut()
      await expect.poll(() => way.state.unheard).toBe(1)

      // What is drawn now, and what the Mac puts on the board now, has no way across.
      const editor = await canvas_editor(pad)
      await editor.evaluate((editor) => {
        editor.createShape({ type: 'geo', x: 40, y: 40, meta: { drawn: 'while dead' } })
      })
      expect(bound('show', '--file', file)).toMatchObject({ code: 'block_shown' })

      // This is what a person cannot tell from a working board: it says nothing is wrong.
      await expect(notice).toHaveCount(0)
      await expect(pad.locator('.board-block')).toHaveCount(0)

      // The page lets that connection go by itself: both are on both sides, once.
      await expect(pad.locator('.board-block')).toHaveCount(1, { timeout: 20_000 })
      const held = async () => {
        const drawing = await (await fetch(`${origin}/api/drawing.json?session=${session}`)).text()
        return drawing.split('while dead').length - 1
      }
      await expect.poll(held).toBe(1)
      expect(loads).toBe(1)
    } finally {
      await profile.close()
      way.close()
    }
  })
})

test('a connection that died while the page was out of sight is made again on return', async ({
  browser,
}) => {
  await board_linked(browser, async ({ bound, root, origin, session }) => {
    const way = await relay(Number(new URL(origin).port))
    const profile = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
    const file = path.join(root, 'few.ts')
    fs.writeFileSync(file, 'export const one = 1')

    try {
      const pad = await profile.newPage()
      let loads = 0
      pad.on('load', () => loads++)
      await pad.goto(`${way.origin}/s/${session}/draw`)
      await expect(pad.getByRole('button', { name: 'Pen', exact: true })).toBeVisible()

      await sight_set(pad, false)
      way.deaden()
      expect(bound('show', '--file', file)).toMatchObject({ code: 'block_shown' })

      // Back in sight, the page finds out at once, not at the library's next slow look.
      await sight_set(pad, true)
      await expect(pad.locator('.board-block')).toHaveCount(1, { timeout: 8_000 })
      expect(loads).toBe(1)
    } finally {
      await profile.close()
      way.close()
    }
  })
})

test('a question the chat was waiting on when the page went out of sight is asked again', async ({
  browser,
}) => {
  await board_linked(browser, async ({ bound, origin, session }) => {
    const way = await relay(Number(new URL(origin).port))
    const profile = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })

    try {
      const pad = await profile.newPage()
      let loads = 0
      pad.on('load', () => loads++)
      const asked = pad.waitForRequest((request) => request.url().includes('wait=1'))
      await pad.goto(`${way.origin}/s/${session}/draw`)
      await chat_open(pad)
      await asked

      await sight_set(pad, false)
      way.forget()
      const key = '00000000-0000-7000-8000-000000000001'
      const words = 'Said while the iPad slept.'
      const said = bound('say', '--idempotency-key', key, '--message', words)
      expect(said.code).toBe('message_sent')

      await sight_set(pad, true)
      await expect(pad.getByText(words)).toBeVisible({ timeout: 8_000 })
      expect(loads).toBe(1)
    } finally {
      await profile.close()
      way.close()
    }
  })
})
