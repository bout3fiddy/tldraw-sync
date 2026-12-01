// The board in the iPad's own engine. WebKit has no way to press a synthetic Pencil, so this
// journey draws there with the mouse, and judges what the engine painted:
// ink appears, Undo and Redo repaint it, and a crop encoded by this engine's canvas is accepted
// by the board and reaches the agent. It also runs in Chromium, which must agree.

import { expect, test, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { ink_in, pixels_read, type Box } from './screen_pixels'
import {
  board_linked,
  chat_open,
  field,
  selection_button,
  send_button,
  stroke,
} from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

const from = { x: 240, y: 420 }
const to = { x: 330, y: 500 }
const around: Box = { left: from.x - 30, top: from.y - 30, right: to.x + 30, bottom: to.y + 30 }

async function drag(page: Page, start: typeof from, end: typeof from) {
  await page.mouse.move(start.x, start.y)
  await page.mouse.down()
  await page.mouse.move((start.x + end.x) / 2, (start.y + end.y) / 2, { steps: 6 })
  await page.mouse.move(end.x, end.y, { steps: 6 })
  await page.mouse.up()
}

// How much of the stroke's place is as dark as ink, on the screen as it was painted.
const inked = async (page: Page) =>
  ink_in(await pixels_read(page, 5000), around, 90).dark_count

test('ink is painted, Undo and Redo repaint it, and a crop of it reaches the agent', async ({
  browser,
  browserName,
}) => {
  await board_linked(browser, async ({ ipad, bound, root }) => {
    expect(await inked(ipad)).toBe(0)

    // Chromium's emulated iPad draws only with a Pencil, which only Chromium can press.
    if (browserName === 'chromium') await stroke(ipad, from, { x: 30, y: 27 })
    else await drag(ipad, from, to)

    await expect.poll(() => inked(ipad)).toBeGreaterThan(150)
    const drawn = await inked(ipad)

    await ipad.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect.poll(() => inked(ipad)).toBe(0)
    await ipad.getByRole('button', { name: 'Redo', exact: true }).click()
    await expect.poll(() => inked(ipad)).toBe(drawn)

    await chat_open(ipad)
    await selection_button(ipad).click()
    await ipad.getByRole('menuitem', { name: /Crop an area/ }).click()
    await expect(ipad.getByRole('dialog', { name: 'Crop an area' })).toBeVisible()
    await drag(ipad, { x: from.x - 20, y: from.y - 20 }, { x: to.x + 20, y: to.y + 20 })
    await expect(ipad.locator('.crop output')).toHaveText('130 × 120')
    await ipad.getByRole('button', { name: 'Attach', exact: true }).click()
    await expect(selection_button(ipad).locator('img')).toBeVisible()
    await field(ipad).fill('This stroke.')
    await send_button(ipad).click()
    await expect(field(ipad)).toHaveValue('')

    const [event] = bound('poll').events
    expect(event).toMatchObject({ crop: { width: 130, height: 120 } })
    const out = path.join(root, 'stroke.png')
    expect(bound('crop', '--event', event.id, '--out', out).status).toBe('success')
    const png = fs.readFileSync(out)
    expect(createHash('sha256').update(png).digest('hex')).toBe(event.crop.sha256)

    // The picture the agent holds shows the stroke.
    const dark = await ipad.evaluate(async (base64) => {
      const image = new Image()
      image.src = `data:image/png;base64,${base64}`
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.width
      canvas.height = image.height
      const context = canvas.getContext('2d')!
      context.drawImage(image, 0, 0)
      const data = context.getImageData(0, 0, image.width, image.height).data
      let count = 0

      for (let i = 0; i < data.length; i += 4) if (data[i]! + data[i + 1]! + data[i + 2]! < 270) count++

      return count
    }, png.toString('base64'))
    expect(dark).toBeGreaterThan(150)
  })
})
