// A picture from the device, such as a screenshot taken on the iPad, attached to the board's
// chat and delivered to the agent as the one bounded PNG a crop of the canvas already is.
// From the iPad's menu, by paste, and from the Mac's chat, which has nothing else to attach.

import { expect, test, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { crop_bytes_max } from '../src/shared/chat_crop'
import { screen_noise, screen_quarters } from './picture_file'
import {
  board_linked,
  chat_open,
  field,
  mine,
  selection_button,
  send_button,
} from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

// An 11-inch iPad's own screenshot, landscape, and the size it is sent at: whole, about halved.
const screenshot = { width: 2360, height: 1640 }
const fitted = { width: 1228, height: 853 }

async function choose(page: Page, name: string, bytes: Buffer, from_menu: boolean) {
  const chooser = page.waitForEvent('filechooser')
  await selection_button(page).click()

  if (from_menu) await page.getByRole('menuitem', { name: /Add a picture/ }).click()

  await (await chooser).setFiles({ name, mimeType: 'image/png', buffer: bytes })
}

// Where each colour of the quartered screen ended up in the picture the agent was given.
async function quarters(page: Page, png: string) {
  return page.evaluate(async (base64) => {
    const image = new Image()
    image.src = `data:image/png;base64,${base64}`
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0)
    const at = (x: number, y: number) => {
      const [r, g, b] = context.getImageData(
        Math.round(image.width * x),
        Math.round(image.height * y),
        1,
        1,
      ).data
      return r! > 180 && b! < 90 ? 'red' : b! > 160 && r! < 90 ? 'blue' : 'paper'
    }
    return {
      width: image.width,
      height: image.height,
      corners: [at(0.25, 0.25), at(0.75, 0.25), at(0.25, 0.75), at(0.75, 0.75)],
    }
  }, png)
}

test('a screenshot attached on the iPad reaches the agent whole, fitted and exact', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, bound, root }) => {
    await chat_open(ipad)
    await field(ipad).fill('What is wrong on this screen?')
    await selection_button(ipad).click()
    await expect(ipad.getByRole('menuitem', { name: /Add a picture/ })).toBeVisible()
    await ipad.screenshot({ path: test.info().outputPath('menu.png') })
    await selection_button(ipad).click()
    await choose(ipad, 'IMG_0042.PNG', screen_quarters(screenshot.width, screenshot.height), true)
    const thumb = selection_button(ipad).locator('img')
    await expect(thumb).toBeVisible()
    const label = `Inspect attachment: Picture · ${fitted.width} × ${fitted.height}`
    await expect(selection_button(ipad)).toHaveAccessibleName(label)

    await selection_button(ipad).click()
    await ipad.screenshot({ path: test.info().outputPath('inspect.png') })
    await ipad.keyboard.press('Escape')

    // The words are kept, the field has the focus back, and nothing has been sent yet.
    await expect(field(ipad)).toHaveValue('What is wrong on this screen?')
    expect(bound('poll').events).toEqual([])

    // A reload keeps the picture with the draft.
    const url = await thumb.getAttribute('src')
    await ipad.reload()
    await expect(thumb).toHaveAttribute('src', url!)

    await send_button(ipad).click()
    await expect(field(ipad)).toHaveValue('')
    await expect(selection_button(ipad)).toHaveAccessibleName('Add attachment')
    await expect(mine(ipad, 'What is wrong on this screen?')).toContainText('Picture')
    await ipad.screenshot({ path: test.info().outputPath('sent.png') })

    const [event] = bound('poll').events
    expect(event).toMatchObject({ include_sketch: false, crop: fitted })
    expect(event.crop.bytes).toBeLessThanOrEqual(crop_bytes_max)
    expect(event.selection).toBeUndefined()
    const out = path.join(root, 'screenshot.png')
    const saved = bound('crop', '--event', event.id, '--out', out)
    expect(saved).toMatchObject({ status: 'success', sha256: event.crop.sha256 })
    const png = fs.readFileSync(out)
    expect(createHash('sha256').update(png).digest('hex')).toBe(event.crop.sha256)
    expect(`data:image/png;base64,${png.toString('base64')}`).toBe(url)
    expect(await quarters(ipad, png.toString('base64'))).toEqual({
      ...fitted,
      corners: ['red', 'paper', 'paper', 'blue'],
    })

    // The file's name never left the device.
    expect(JSON.stringify(event)).not.toContain('IMG_0042')
  })
})

test('a picture too detailed for its bytes is made smaller, and a file that is none is refused', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, bound }) => {
    await chat_open(ipad)
    await choose(ipad, 'noise.png', screen_noise(1400, 1000), true)
    const button = selection_button(ipad)
    await expect(button.locator('img')).toBeVisible({ timeout: 20_000 })
    const name = (await button.getAttribute('aria-label'))!
    const [, width, height] = /Picture · (\d+) × (\d+)$/.exec(name)!.map(Number)
    expect(width! < 1400 && height! < 1000).toBe(true)
    expect(Math.abs(width! / height! - 1.4)).toBeLessThan(0.01)
    await send_button(ipad).click()
    await expect(button).toHaveAccessibleName('Add attachment')
    const [event] = bound('poll').events
    expect(event.crop).toMatchObject({ width, height })
    expect(event.crop.bytes).toBeLessThanOrEqual(crop_bytes_max)

    // Bytes that only claim to be a picture attach nothing, and say so beside the choice.
    await choose(ipad, 'broken.png', Buffer.from('not a picture at all'), true)
    await expect(ipad.getByRole('alert')).toHaveText('Cannot read this picture. Choose another.')
    await expect(button).toHaveAccessibleName('Add attachment')
    await ipad.keyboard.press('Escape')
    await expect(ipad.getByRole('menu')).toHaveCount(0)
  })
})

test('a picture is pasted into the field, and attached from the Mac’s chat', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, stage, bound }) => {
    await chat_open(ipad)
    await field(ipad).fill('Pasted.')
    const bytes = screen_quarters(400, 300).toString('base64')
    // Words copied with a picture of them, as a spreadsheet copies cells, are pasted as words.
    await field(ipad).evaluate((element, base64) => {
      const data = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))
      const transfer = new DataTransfer()
      transfer.items.add(new File([data], 'cells.png', { type: 'image/png' }))
      transfer.setData('text/plain', 'A1\tB1')
      const paste = new ClipboardEvent('paste', {
        clipboardData: transfer,
        bubbles: true,
        cancelable: true,
      })
      element.dataset.taken = String(!element.dispatchEvent(paste))
    }, bytes)
    await expect(field(ipad)).toHaveAttribute('data-taken', 'false')
    await expect(selection_button(ipad)).toHaveAccessibleName('Add attachment')
    await field(ipad).evaluate((element, base64) => {
      const binary = atob(base64)
      const data = Uint8Array.from(binary, (character) => character.charCodeAt(0))
      const transfer = new DataTransfer()
      transfer.items.add(new File([data], 'Screenshot.png', { type: 'image/png' }))
      const paste = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true })
      element.dispatchEvent(paste)
    }, bytes)
    const label = 'Inspect attachment: Picture · 400 × 300'
    await expect(selection_button(ipad)).toHaveAccessibleName(label)
    await expect(field(ipad)).toHaveValue('Pasted.')
    await send_button(ipad).click()
    await expect(field(ipad)).toHaveValue('')
    expect(bound('poll').events[0]).toMatchObject({ crop: { width: 400, height: 300 } })

    // The Mac only watches the canvas. Its paperclip opens the picker at once.
    await chat_open(stage)
    await expect(selection_button(stage)).toHaveAccessibleName('Add attachment')
    await choose(stage, 'mac.png', screen_quarters(640, 480), false)
    await expect(selection_button(stage)).toHaveAccessibleName(
      'Inspect attachment: Picture · 640 × 480',
    )
    await field(stage).fill('From the Mac.')
    await stage.screenshot({ path: test.info().outputPath('mac.png') })
    await send_button(stage).click()
    await expect(field(stage)).toHaveValue('')
    await expect(mine(stage, 'From the Mac.')).toContainText('Picture')
  })
})
