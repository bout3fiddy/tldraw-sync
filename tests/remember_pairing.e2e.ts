import path from 'node:path'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import {
  board_linked,
  chat_open,
  chat_send,
  field,
  mine,
  protocol,
  scan,
  send_button,
  type Linked,
} from './whiteboard_board'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

async function visit(profile: BrowserContext, url: string) {
  const page = await profile.newPage()
  await page.goto(url)
  await chat_open(page)
  return page
}

function link(board: Linked, owner: string) {
  const file = path.join(board.root, `${owner}.json`)
  const args = ['--out', file, '--owner', owner, '--protocol', protocol]
  const result = board.cli('whiteboard-link', ...args)
  expect(result.status).toBe('success')
  const poll = () => board.cli('whiteboard-poll', '--binding', file, '--protocol', protocol).events
  return { id: String(result.session), poll }
}

async function choose(page: Page, id: string) {
  await page.getByRole('button', { name: 'Boards', exact: true }).click()
  await page.locator(`a[href="/s/${id}/draw"]`).click()
  await chat_open(page)
}

async function unpaired(page: Page) {
  await expect(page.locator('.chat__standing')).toContainText('Not paired')
  await expect(field(page)).toHaveValue('')
  await expect(send_button(page)).toBeDisabled()
  await expect(page.locator('.chat__mine')).toHaveCount(0)
}

async function pairing_controls_absent(page: Page) {
  await page.getByRole('button', { name: 'Boards', exact: true }).click()
  const row = page.locator('li', { has: page.locator('[aria-current="page"]') })
  await row.getByRole('button', { name: /^Actions for / }).click()
  await expect(row.getByRole('menuitem', { name: 'Fit drawing' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: /forget pairing/i })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await row.getByRole('button', { name: /^Actions for / }).press('Escape')
  await expect(page.getByRole('complementary', { name: 'Boards' })).toBeHidden()
  await chat_open(page)
  await expect(field(page)).toBeVisible()
  await expect(page.getByRole('button', { name: /forget pairing/i })).toHaveCount(0)
}

test('one scan serves linked boards and restored tabs until site data is cleared', async ({
  browser,
}) => {
  await board_linked(browser, async (board) => {
    const { ipad, bound, origin } = board
    const url = ipad.url()
    const profile = ipad.context()
    await pairing_controls_absent(ipad)
    await chat_send(ipad, 'Only on A')
    const b = link(board, 'neighbor')
    await choose(ipad, b.id)
    await expect(ipad.locator('.chat__mine')).toHaveCount(0)
    await chat_send(ipad, 'Only on B')
    expect(b.poll().map((e: { text: string }) => e.text)).toEqual(['Only on B'])
    expect(bound('poll').events.map((e: { text: string }) => e.text)).toEqual(['Only on A'])

    expect(board.cli('stop').status).toBe('success')
    await expect(ipad.locator('.chat__standing')).toContainText('Lost the Mac')
    await expect(field(ipad)).toHaveAttribute('placeholder', 'Reconnect to the Mac to chat here')
    const port = new URL(origin).port
    expect(board.cli('start', '--port', port, '--no-open').status).toBe('success')
    await expect(ipad.locator('.chat__standing')).toHaveCount(0)
    await chat_send(ipad, 'After the Mac restarted')
    expect(b.poll().length).toBe(2)

    const fresh = await visit(profile, ipad.url())
    expect(await fresh.opener()).toBeNull()
    await expect(mine(fresh, 'Only on B')).toBeVisible()
    const alias = new URL(url)
    alias.hostname = alias.hostname === 'localhost' ? '127.0.0.1' : 'localhost'
    await unpaired(await visit(profile, alias.href))

    // The fixture never writes browser storage, credentials or QR pixels to evidence files.
    const state = await profile.storageState()
    await profile.close()
    const restored = await browser.newContext({ storageState: state })

    try {
      const a = await visit(restored, url)
      await expect(mine(a, 'Only on A')).toBeVisible()
      const c = link(board, 'new-board')
      const new_tab = await visit(restored, `${origin}/s/${c.id}/draw`)
      await chat_send(new_tab, 'New board without a scan')
      expect(c.poll().length).toBe(1)

      // A fresh scan replaces and revokes the device grant saved in the earlier snapshot.
      const code = await scan(board.stage)
      const retired = a.waitForResponse((res) => res.url().includes('/api/whiteboard/forget?'))
      await a.evaluate((hash) => {
        location.hash = hash
      }, code.hash)
      expect((await retired).ok()).toBe(true)

      await a.route('**/api/whiteboard/event/v2*', (route) => route.abort())
      await chat_send(a, 'Unconfirmed private message')
      await expect(a.getByRole('button', { name: 'Send again' })).toBeVisible()
      await field(a).fill('Unsent private draft')
      const slot = `board.pair.${board.session}`
      await a.evaluate((key) => sessionStorage.setItem(key, 'b'.repeat(64)), slot)
      const cdp = await restored.newCDPSession(new_tab)
      await cdp.send('Storage.clearDataForOrigin', { origin, storageTypes: 'local_storage' })
      await cdp.detach()

      for (const page of [a, new_tab, await visit(restored, `${origin}/s/${b.id}/draw`)]) {
        await unpaired(page)
        await expect(page.getByText('Unconfirmed private message')).toHaveCount(0)
      }

      await a.reload()
      await chat_open(a)
      await unpaired(a)
      expect(await a.evaluate((key) => sessionStorage.getItem(key) === null, slot)).toBe(true)
      expect(bound('poll').events.length).toBe(1)

      // Removing browser data is local; the Mac rejects this snapshot because its grant retired.
      const stale = await browser.newContext({ storageState: state })

      try {
        const copy = await visit(stale, url)
        await expect(copy.locator('.chat__mine')).toHaveCount(0)
        await expect(copy.locator('.chat__standing')).toContainText('This pairing has ended')
      } finally {
        await stale.close()
      }
    } finally {
      await restored.close()
    }
  })
})

test('an old board slot needs a fresh Mac scan; blocked storage stays visit-only', async ({
  browser,
}) => {
  await board_linked(browser, async (board) => {
    const { ipad, stage, session, origin } = board
    const b = link(board, 'other')
    const old = await browser.newContext()

    try {
      const page = await visit(old, ipad.url())
      await unpaired(page)
      const token = await stage.request
        .get(`${origin}/api/whiteboard/stage?session=${session}`, {
          headers: { 'x-board-stage': 'chat' },
        })
        .then((r) => r.json())
        .then((body) => body.token)
      await page.evaluate(([id, key]) => sessionStorage.setItem(`board.pair.${id}`, key), [
        session,
        token,
      ] as const)
      await page.reload()
      await chat_send(page, 'Only this board')
      await choose(page, b.id)
      await unpaired(page)

      await page.addInitScript(() => {
        const put = Storage.prototype.setItem
        Storage.prototype.setItem = function (key, value) {
          if (key.startsWith('board.pair.')) throw new DOMException('Full', 'QuotaExceededError')

          put.call(this, key, value)
        }
      })

      // As when the camera opens Safari: a new document, not just a same-page hash change.
      const paired = await scan(stage)
      await page.evaluate((route) => location.assign(route), paired.pathname + paired.hash)
      await expect(page.getByText('Paired for this tab only.', { exact: false })).toBeVisible()
      expect(new URL(page.url()).hash.length).toBe(0)
      await choose(page, b.id)
      await chat_send(page, 'Granted by the fresh scan')
      await page.reload()
      await expect(page.locator('.chat__standing')).toContainText('Not paired')
    } finally {
      await old.close()
    }
  })
})
