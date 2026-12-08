// The board in the iPad's own engine. WebKit has no way to press a synthetic Pencil, so this
// journey draws there with the mouse, and judges what the engine painted:
// ink appears, Undo and Redo repaint it, a comment is pinned and sent, and a crop encoded by this engine's canvas is accepted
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
  field_holds,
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

test('ink is painted and repainted, commented on, and a crop of it reaches the agent', async ({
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

    // A comment pinned to the stroke: the box takes the focus inside the press that opens it.
    await ipad.getByRole('button', { name: 'Pen', exact: true }).click()
    const middle = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 }

    if (browserName === 'chromium') await stroke(ipad, middle, { x: 0, y: 0 })
    else await ipad.mouse.click(middle.x, middle.y)

    await ipad.getByRole('button', { name: 'Comment on the selection' }).click()
    const comment = ipad.getByRole('textbox', { name: 'Comment', exact: true })
    await expect(comment).toBeFocused()
    await comment.fill('Straighten this')
    await comment.press('Enter')
    await expect(ipad.getByRole('button', { name: 'Comment 1: Straighten this' })).toBeVisible()
    await ipad.getByRole('button', { name: 'Send comments' }).click()
    await expect(ipad.getByRole('group', { name: 'Comments', exact: true })).toHaveText('Sent')
    const [noted] = bound('poll').events
    expect(noted.text).toMatch(/^Comments on shapes:\n1\. \[shape:[\w.-]+\] Straighten this$/)
    expect(noted.selected_shapes).toHaveLength(1)
    expect(bound('ack', '--event', noted.id, '--state', 'received').status).toBe('success')
    expect(
      bound('ack', '--event', noted.id, '--state', 'updated', '--message', 'Done.').status,
    ).toBe('success')

    await chat_open(ipad)
    await selection_button(ipad).click()
    await ipad.getByRole('menuitem', { name: /Crop an area/ }).click()
    await expect(ipad.getByRole('dialog', { name: 'Crop an area' })).toBeVisible()
    await drag(ipad, { x: from.x - 20, y: from.y - 20 }, { x: to.x + 20, y: to.y + 20 })
    await expect(ipad.locator('.crop output')).toHaveText('130 × 120')
    await ipad.getByRole('button', { name: 'Attach', exact: true }).click()
    await expect(ipad.locator('.chat__take--picture img').first()).toBeVisible()
    await field(ipad).fill('This stroke.')
    await send_button(ipad).click()
    await field_holds(field(ipad), '')

    // An engine that draws squircles gives them a longer radius; one that does not, as the
    // iPad's, must be left the round corners, never a long radius drawn as an arc.
    const squircle = await ipad.evaluate(() => CSS.supports('corner-shape', 'squircle'))
    const turned = (selector: string) =>
      ipad.locator(selector).last().evaluate((shape) => getComputedStyle(shape).borderTopLeftRadius)
    expect(squircle).toBe(browserName === 'chromium')
    expect(await turned('.chat__composer')).toBe(squircle ? '46.8px' : '26px')
    expect(await turned('.chat__slip')).toBe(squircle ? '36px' : '20px')

    const [event] = bound('poll').events.filter((queued: { crop?: unknown }) => queued.crop)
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
