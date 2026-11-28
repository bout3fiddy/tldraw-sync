import { expect, test, type BrowserContext } from '@playwright/test'
import { board_menu } from './one_canvas'
import {
  board_linked,
  chat_open,
  chat_send,
  field,
  mine,
  scan,
  send_button,
} from './whiteboard_board'

test.use({ trace: 'off', screenshot: 'off', video: 'off' })

async function visit(profile: BrowserContext, url: string) {
  const page = await profile.newPage()
  await page.goto(url)
  await chat_open(page)
  return page
}

test('a scanned board is remembered until forgotten in this profile and origin', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, cli, session, bound, stage }) => {
    const url = ipad.url()
    const profile = ipad.context()
    const fresh = await visit(profile, url)
    expect(await fresh.opener()).toBeNull()
    await expect(field(fresh)).toHaveAttribute('placeholder', /^Message the agent/)
    await expect(fresh.getByText('Forget pairing', { exact: true })).toHaveCount(0)
    await chat_send(fresh, 'Remember this board.')

    const alias = new URL(url)
    alias.hostname = alias.hostname === 'localhost' ? '127.0.0.1' : 'localhost'
    const isolated = await visit(profile, alias.href)
    await expect(isolated.locator('.chat__standing')).toContainText('Not paired')
    const other = String(cli('session-create').session.id)
    const neighbor = await visit(profile, url.replace(session, other))
    await expect(neighbor.locator('.board--draw')).toBeVisible()
    await expect(neighbor.locator('.chat__mine')).toHaveCount(0)
    await neighbor.getByRole('button', { name: 'Boards', exact: true }).click()
    const active = neighbor.locator('li', { has: neighbor.locator('[aria-current="page"]') })
    await active.getByRole('button', { name: /^Actions for / }).click()
    await expect(active.getByRole('menuitem', { name: 'Fit drawing' })).toBeVisible()
    await expect(active.getByRole('menuitem', { name: 'Forget pairing' })).toHaveCount(0)

    // The alias has its own storage. Deny writes to the pairing slot as in a restricted visit.
    await isolated.evaluate(() => {
      const put = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith('board.pair.')) throw new DOMException('Full', 'QuotaExceededError')

        put.call(this, key, value)
      }
    })
    const paired = await scan(stage)
    await isolated.evaluate((hash) => {
      location.hash = hash
    }, paired.hash)
    await expect(mine(isolated, 'Remember this board.')).toBeVisible()
    expect(new URL(isolated.url()).hash.length).toBe(0)
    await isolated.reload()
    await chat_open(isolated)
    await expect(isolated.locator('.chat__standing')).toContainText('Not paired')

    const state = await profile.storageState()
    await profile.close()
    const restored = await browser.newContext({ storageState: state })

    try {
      const first = await visit(restored, url)
      const second = await visit(restored, url)
      await expect(mine(first, 'Remember this board.')).toBeVisible()
      await expect(mine(second, 'Remember this board.')).toBeVisible()

      // Emulate an old tab during upgrade, and an older suspended copy returning after forget.
      const slot = `board.pair.${session}`
      await second.evaluate((key) => {
        sessionStorage.setItem(key, localStorage.getItem(key)!)
        localStorage.removeItem(key)
      }, slot)
      await second.reload()
      await chat_open(second)
      await expect(mine(second, 'Remember this board.')).toBeVisible()
      await second.evaluate((key) => {
        sessionStorage.setItem(key, localStorage.getItem(`${key}.migrated`)!)
      }, slot)
      await second.route('**/api/whiteboard/event/v2*', (route) => route.abort())
      await chat_send(second, 'Unconfirmed private message')
      await expect(second.getByRole('button', { name: 'Send again' })).toBeVisible()
      await second.unrouteAll({ behavior: 'wait' })
      await field(second).fill('Private unsent draft')
      const canvas = await first.locator('.surface .tl-canvas').elementHandle()
      await board_menu(first, 'Forget pairing')
      expect(await canvas.evaluate((node) => node.isConnected)).toBe(true)

      for (const page of [first, second, await visit(restored, url)]) {
        await expect(page.locator('.chat__standing')).toContainText('Not paired')
        await expect(field(page)).toHaveValue('')
        await expect(send_button(page)).toBeDisabled()
        await expect(page.getByText('Unconfirmed private message')).toHaveCount(0)
        await expect(mine(page, 'Remember this board.')).toHaveCount(0)
      }

      expect(await second.evaluate((key) => sessionStorage.getItem(key) === null, slot)).toBe(true)
      await second.evaluate((key) => sessionStorage.setItem(key, 'b'.repeat(64)), slot)
      await second.reload()
      await chat_open(second)
      await expect(second.locator('.chat__standing')).toContainText('Not paired')
      expect(bound('poll').events.length).toBe(1)
    } finally {
      await restored.close()
    }
  })
})
