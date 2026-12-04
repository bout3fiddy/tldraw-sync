// An attempt to reach the board that hangs, as one begun while an iPad's Wi-Fi dozes, is let
// go and made again by the page itself: nobody has to reload to get the board back.
// Method: the pad reaches the board through a relay that can take a connection and then say
// nothing, which is what a hung attempt is to a browser.

import { expect, test } from '@playwright/test'
import net from 'node:net'
import { board_linked, chat_open, ipad_portrait } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

async function relay(port: number) {
  const state = { silent: false, held: 0 }
  const open = new Set<net.Socket>()
  const server = net.createServer((near) => {
    open.add(near)
    near.on('close', () => open.delete(near))
    near.on('error', () => near.destroy())

    if (state.silent) return void state.held++

    const far = net.connect(port, '127.0.0.1')
    far.on('error', () => near.destroy())
    far.on('close', () => near.destroy())
    near.on('close', () => far.destroy())
    near.pipe(far).pipe(near)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as net.AddressInfo
  return {
    state,
    origin: `http://127.0.0.1:${address.port}`,
    // Every connection in hand is cut, as a network is when it drops.
    cut: () => open.forEach((socket) => socket.destroy()),
    close: () => {
      open.forEach((socket) => socket.destroy())
      server.close()
    },
  }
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
      await expect(notice).toContainText('Lost the Mac')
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
