// A finger held still on the canvas opens no menu under it. tldraw wraps its canvas in a
// context menu that a touch hold opens, even with its interface hidden, and on the iPad a
// resting or lingering finger kept opening it over the drawing. The hold lays an unseen place
// to paste under the finger instead, which the iPad's own long press takes up and offers its
// own Paste for: a copied picture lands under the finger, and the board shows no Paste of its
// own.

import { expect, test, type Page } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { screen_quarters } from './picture_file'
import { command, ipad_portrait, soon, start_disposable, stroke } from './whiteboard_board'

test.use({ viewport: ipad_portrait, hasTouch: true, deviceScaleFactor: 2 })

// Longer than the hold that opens a touch context menu.
const hold_ms = 1_100

async function finger_hold(page: Page, point: { x: number; y: number }) {
  const cdp = await page.context().newCDPSession(page)

  try {
    const touchPoints = [{ ...point, id: 1 }]
    await soon(cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints }))
    await page.waitForTimeout(hold_ms)
    await expect(page.getByTestId('context-menu')).toHaveCount(0)
    await expect(page.getByRole('menu')).toHaveCount(0)
    await soon(cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }))
  } finally {
    await cdp.detach()
  }

  await expect(page.getByTestId('context-menu')).toHaveCount(0)
  await expect(page.getByRole('menu')).toHaveCount(0)
}

test('a finger held on the canvas opens no menu, with the pen held or put down', async ({
  page,
}) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'finger-hold-'))
  const root = path.join(parent, 'board')

  try {
    const made = spawnSync(
      process.env.BUN ?? 'bun',
      ['tests/fixtures/native_views.ts', root, 'ink-plain'],
      { encoding: 'utf8', timeout: 10_000 },
    )
    expect(made.status, made.stderr).toBe(0)
    const { session } = JSON.parse(made.stdout)
    await start_disposable(root)
    const { origin } = new URL(command(root, 'status', '--session', session).stage_url)
    await page.goto(`${origin}/s/${session}/draw`)
    const pen = page.getByRole('button', { name: 'Pen', exact: true })
    await expect(pen).toHaveAttribute('aria-pressed', 'true')
    await stroke(page, { x: 300, y: 600 }, { x: 60, y: 30 })

    // On blank canvas and on ink, beside the pen.
    await finger_hold(page, { x: 600, y: 900 })
    await finger_hold(page, { x: 330, y: 615 })

    // And with the pointer, which selects: a hold on a shape is still not a menu.
    await pen.tap()
    await expect(pen).toHaveAttribute('aria-pressed', 'false')
    await finger_hold(page, { x: 330, y: 615 })
    await finger_hold(page, { x: 600, y: 900 })
  } finally {
    if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

    fs.rmSync(parent, { recursive: true, force: true })
  }
})

type Touch = { x: number; y: number }

// One finger down at `from`, moved at once to `to` if given, and kept there past the hold.
// `held` looks at the page while the finger is still down, before it lifts.
async function finger_rest(page: Page, from: Touch, to?: Touch, held?: () => Promise<void>) {
  const cdp = await page.context().newCDPSession(page)

  try {
    const send = (type: string, touchPoints: object[]) =>
      soon(cdp.send('Input.dispatchTouchEvent', { type, touchPoints } as never))
    await send('touchStart', [{ ...from, id: 1 }])

    if (to) await send('touchMove', [{ ...to, id: 1 }])

    await page.waitForTimeout(hold_ms)
    await held?.()
    await send('touchEnd', [])
  } finally {
    await cdp.detach()
  }
}

// What the iPad does when its long press takes up a place to paste and its Paste is tapped: the
// place is focused, then handed what was copied. A browser here has no such long press.
async function ipad_pastes(page: Page, copied: { picture?: string; words?: string }) {
  await page.locator('.hold-place').evaluate((place, copied) => {
    const data = new DataTransfer()

    if (copied.words) data.setData('text/plain', copied.words)

    if (copied.picture) {
      const bytes = Uint8Array.from(atob(copied.picture), (c) => c.charCodeAt(0))
      data.items.add(new File([bytes], 'copied.png', { type: 'image/png' }))
    }

    const init = { clipboardData: data, bubbles: true, cancelable: true }
    place.dispatchEvent(new ClipboardEvent('paste', init))
  }, copied)
}

const ipad_takes_up = (page: Page) => () =>
  page.locator('.hold-place').evaluate((place: HTMLElement) => place.focus())

test("a held finger is offered the iPad's own Paste, and the picture lands under it", async ({
  page,
}) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'finger-paste-'))
  const root = path.join(parent, 'board')

  try {
    const made = spawnSync(
      process.env.BUN ?? 'bun',
      ['tests/fixtures/native_views.ts', root, 'ink-plain'],
      { encoding: 'utf8', timeout: 10_000 },
    )
    expect(made.status, made.stderr).toBe(0)
    const { session } = JSON.parse(made.stdout)
    await start_disposable(root)
    const { origin } = new URL(command(root, 'status', '--session', session).stage_url)
    await page.goto(`${origin}/s/${session}/draw`)
    await expect(page.getByRole('button', { name: 'Pen', exact: true })).toBeVisible()

    // The board never asks for the clipboard itself: that brings up the iPad's other Paste,
    // which the iPad shows only after a tap, and the person had two Pastes to tap.
    await page.evaluate(() => {
      const state = { asked: 0 }
      const clipboard = navigator.clipboard

      if (clipboard) clipboard.read = () => Promise.reject(new Error(`asked ${++state.asked}`))

      Object.assign(window, { clipboard_asking: state })
    })
    const place = page.locator('.hold-place')
    const board_paste = page.getByRole('button', { name: 'Paste', exact: true })
    const pictures = page.locator('.tl-shape[data-shape-type="image"]')
    const at = { x: 400, y: 500 }

    // A finger that moves is panning, and has nothing laid under it.
    await finger_rest(page, at, { x: 440, y: 540 }, () => expect(place).toHaveCount(0))
    await expect(place).toHaveCount(0)

    // Held still: an unseen place to paste is under the finger, topmost, for the iPad's long
    // press to find, with no keyboard to bring up and nothing of the board's to see.
    await finger_rest(page, at, undefined, async () => {
      const under = await page.evaluate(({ x, y }) => {
        const top = document.elementFromPoint(x, y) as HTMLElement
        const seen = getComputedStyle(top)
        return {
          place: top.className,
          editable: top.isContentEditable,
          keyboard: top.inputMode,
          ink: [seen.color, seen.backgroundColor, seen.caretColor, seen.outlineWidth],
        }
      }, at)
      const clear = 'rgba(0, 0, 0, 0)'
      expect(under).toEqual({
        place: 'hold-place',
        editable: true,
        keyboard: 'none',
        ink: [clear, clear, clear, '0px'],
      })
      await expect(board_paste).toHaveCount(0)
    })

    // Lifted with no menu of the iPad's on it, it goes, and leaves the Pencil the whole page.
    await expect(place).toHaveCount(0)

    // Taken up by the iPad's long press, it stays past the lift, for the iPad's Paste. The
    // picture pasted lands under the finger, and the place goes.
    await finger_rest(page, at, undefined, ipad_takes_up(page))
    await page.waitForTimeout(1_200)
    await expect(place).toHaveCount(1)
    await expect(board_paste).toHaveCount(0)
    await ipad_pastes(page, { picture: screen_quarters(320, 200).toString('base64') })
    await expect(pictures).toHaveCount(1)
    await expect(place).toHaveCount(0)
    const box = (await pictures.boundingBox())!
    expect(Math.abs(box.x + box.width / 2 - at.x)).toBeLessThan(4)
    expect(Math.abs(box.y + box.height / 2 - at.y)).toBeLessThan(4)

    // Words copied, not a picture: said so, and nothing lands.
    await finger_rest(page, { x: 200, y: 900 }, undefined, ipad_takes_up(page))
    await ipad_pastes(page, { words: 'words' })
    await expect(page.getByText('There is no picture to paste. Copy one first.')).toBeVisible()
    await expect(place).toHaveCount(0)
    await expect(pictures).toHaveCount(1)

    // Turned away by a touch anywhere else, the place goes with the iPad's menu on it.
    await finger_rest(page, { x: 200, y: 900 }, undefined, ipad_takes_up(page))
    await expect(place).toHaveCount(1)
    await page.touchscreen.tap(600, 300)
    await expect(place).toHaveCount(0)
    await expect(pictures).toHaveCount(1)

    const asked = await page.evaluate(() => (window as any).clipboard_asking.asked)
    expect(asked).toBe(0)
  } finally {
    if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

    fs.rmSync(parent, { recursive: true, force: true })
  }
})
