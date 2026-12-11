// Chat by link alone, in real browsers on disposable boards: every board's ordinary address is
// enough to read and send, each board keeps its own chat, a restarted Mac picks up where it
// left off, and a link or browser left over from pairing carries nothing forward.
//
// Run: bun run build && npx playwright test tests/link_chat.e2e.ts

import path from 'node:path'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import {
  board_linked,
  chat_open,
  chat_send,
  field,
  mine,
  protocol,
  send_button,
  standing_trouble,
  type Linked,
} from './whiteboard_board'
import { strip_open } from './top_strip'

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
  await strip_open(page)
  await page.getByRole('button', { name: 'Boards', exact: true }).click()
  await page.locator(`a[href="/s/${id}/draw"]`).click()
  await chat_open(page)
}

// Ready to send: no standing notice, nothing to scan, and Send waits only for words.
async function ready(page: Page) {
  await expect(standing_trouble(page)).toHaveCount(0)
  await expect(field(page)).toBeEnabled()
  await field(page).fill('x')
  await expect(send_button(page)).toBeEnabled()
  await field(page).fill('')
}

async function pairing_controls_absent(page: Page) {
  await strip_open(page)
  await page.getByRole('button', { name: 'Boards', exact: true }).click()
  const row = page.locator('li', { has: page.locator('[aria-current="page"]') })
  await row.getByRole('link').click({ button: 'right' })
  await expect(row.getByRole('menuitem', { name: 'Rename' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: /pair/i })).toHaveCount(0)

  // Pictures and talk while sketching have their own ways in, and Fit is on the canvas, so the
  // board's menu holds none of them, as the person asked.
  const gone = /fit drawing|add picture|paste picture|talk while sketching/i
  await expect(page.getByRole('menuitem', { name: gone })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await row.getByRole('link').press('Escape')
  await expect(page.getByRole('complementary', { name: 'Boards' })).toBeHidden()
  await chat_open(page)
  await expect(page.getByRole('button', { name: /pair|scan|forget/i })).toHaveCount(0)
}

test('each board link chats on its own board, through a restart and on any host name', async ({
  browser,
}) => {
  await board_linked(browser, async (board) => {
    const { ipad, bound, origin } = board
    const url = ipad.url()
    await pairing_controls_absent(ipad)
    await chat_send(ipad, 'Only on A')
    const b = link(board, 'neighbor')
    await choose(ipad, b.id)
    await expect(ipad.locator('.chat__mine')).toHaveCount(0)
    await chat_send(ipad, 'Only on B')
    expect(b.poll().map((e: { text: string }) => e.text)).toEqual(['Only on B'])
    expect(bound('poll').events.map((e: { text: string }) => e.text)).toEqual(['Only on A'])

    expect(board.cli('stop').status).toBe('success')
    await expect(ipad.locator('.chat__standing')).toContainText('Lost the computer')
    const hint = 'Reconnect to the computer to chat here'
    await expect(field(ipad)).toHaveAttribute('aria-placeholder', hint)
    const port = new URL(origin).port
    expect(board.cli('start', '--port', port, '--no-open').status).toBe('success')
    await expect(standing_trouble(ipad)).toHaveCount(0)
    await chat_send(ipad, 'After the Mac restarted')
    expect(b.poll().length).toBe(2)

    // Another name for the same Mac is the same board: a new origin with no stored state.
    const alias = new URL(url)
    alias.hostname = alias.hostname === 'localhost' ? '127.0.0.1' : 'localhost'
    const stranger = await browser.newContext()

    try {
      for (const page of [await visit(stranger, alias.href), await visit(stranger, url)]) {
        await expect(mine(page, 'Only on A')).toBeVisible()
        await expect(mine(page, 'Only on B')).toHaveCount(0)
        await ready(page)
      }

      const c = link(board, 'new-board')
      const fresh = await visit(stranger, `${origin}/s/${c.id}/draw`)
      await chat_send(fresh, 'New board, no scan')
      expect(c.poll().map((e: { text: string }) => e.text)).toEqual(['New board, no scan'])
    } finally {
      await stranger.close()
    }
  })
})

// A QR printed before this change, or a browser that once paired, still opens the board. The
// old credential is taken out of the address and out of storage before the page renders, no
// enrollment is attempted, and the chat works as it does for anyone with the link.
test('a retired pairing link or stored credential is dropped and grants nothing', async ({
  browser,
}) => {
  await board_linked(browser, async ({ origin, session, bound }) => {
    const old = await browser.newContext()

    try {
      const page = await old.newPage()
      const enrollments: string[] = []
      page.on('request', (request) => {
        if (/\/api\/whiteboard\/(enroll|forget|stage)\b/.test(request.url())) {
          enrollments.push(request.url())
        }
      })
      await page.goto(`${origin}/s/${session}/draw`)
      await page.evaluate((id) => {
        localStorage.setItem('board.pair.browser', 'a'.repeat(64))
        localStorage.setItem(`board.pair.${id}`, 'b'.repeat(64))
        sessionStorage.setItem(`board.pair.${id}`, 'c'.repeat(64))
        localStorage.setItem('unrelated.setting', 'kept')
      }, session)

      // First as a camera opens it, a new document; then as a hash change on the open page.
      await page.goto('about:blank')

      for (const fragment of [`#enroll=${'d'.repeat(64)}`, `#pair=${'e'.repeat(64)}`]) {
        await page.goto(`${origin}/s/${session}/draw${fragment}`)
        await chat_open(page)
        expect(new URL(page.url()).hash).toBe('')
        await ready(page)
      }

      const kept = await page.evaluate(() => [
        Object.keys(localStorage).filter((key) => key.startsWith('board.pair.')),
        Object.keys(sessionStorage).filter((key) => key.startsWith('board.pair.')),
        localStorage.getItem('unrelated.setting'),
      ])
      expect(kept).toEqual([[], [], 'kept'])
      await chat_send(page, 'Opened from an old QR')
      expect(bound('poll').events.map((e: { text: string }) => e.text)).toEqual([
        'Opened from an old QR',
      ])
      expect(enrollments).toEqual([])
    } finally {
      await old.close()
    }
  })
})
