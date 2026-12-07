// A finger held still on the canvas opens no menu under it. tldraw wraps its canvas in a
// context menu that a touch hold opens, even with its interface hidden, and on the iPad a
// resting or lingering finger kept opening it over the drawing. Nor does the board offer a
// Paste of its own there, or ask for the clipboard: the iPad answered each way of doing so with
// a second Paste of its own to tap, and the person asked for none of it on the board.

import { expect, test, type Page } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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
    await page.evaluate(() => {
      const state = { asked: 0 }
      const clipboard = navigator.clipboard

      if (clipboard) clipboard.read = () => Promise.reject(new Error(`asked ${++state.asked}`))

      Object.assign(window, { clipboard_asking: state })
    })
    await stroke(page, { x: 300, y: 600 }, { x: 60, y: 30 })

    // On blank canvas and on ink, beside the pen.
    await finger_hold(page, { x: 600, y: 900 })
    await finger_hold(page, { x: 330, y: 615 })

    // And with the pointer, which selects: a hold on a shape is still not a menu.
    await pen.tap()
    await expect(pen).toHaveAttribute('aria-pressed', 'false')
    await finger_hold(page, { x: 330, y: 615 })
    await finger_hold(page, { x: 600, y: 900 })

    // No Paste of the board's by the finger, and the clipboard never asked for: the one Paste
    // is the toolbar's, pressed.
    await page.waitForTimeout(1_000)
    await expect(page.getByRole('button', { name: 'Paste', exact: true })).toHaveCount(0)
    expect(await page.evaluate(() => (window as any).clipboard_asking.asked)).toBe(0)
  } finally {
    if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

    fs.rmSync(parent, { recursive: true, force: true })
  }
})
