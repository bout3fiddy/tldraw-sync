// Rendered geometry, on the disposable board that the chat journey has already opened.
import { expect, type Locator, type Page } from '@playwright/test'
import {
  selection_button,
  chat_open,
  field,
  ipad_narrow,
  ipad_portrait,
  sketch_open,
  type Linked,
} from './whiteboard_board'
import { strip_open } from './top_strip'

const edge = (page: Page) => page.getByRole('separator', { name: 'Chat width' })
const drawer = (page: Page) => page.getByRole('complementary', { name: 'Chat' })
const camera = (page: Page) =>
  page.locator('.surface .tl-shapes').evaluate((layer) => getComputedStyle(layer).transform)

async function split(page: Page, width: number) {
  await expect(edge(page)).toHaveAttribute('aria-valuenow', String(width))
  // Measured at rest: let go past the narrowest, the chat glides back to its place first.
  await expect
    .poll(() =>
      drawer(page).evaluate((one) => one.getAnimations().some((motion) => motion.playState === 'running')),
    )
    .toBe(false)
  const chat = (await drawer(page).boundingBox())!
  const canvas = (await page.locator('.surface .tl-container').boundingBox())!
  const grip = (await edge(page).boundingBox())!

  // No part of the resize target may intercept a press meant for the drawing or its notice.
  expect(grip.x).toBeGreaterThanOrEqual(chat.x)
  expect(grip.x - chat.x).toBeLessThanOrEqual(1)
  expect(chat.width).toBe(width)
  expect(canvas.x + canvas.width).toBe(chat.x)
  expect(canvas.width).toBeGreaterThanOrEqual(360)
}

export async function compact_chat(page: Page, chip: Locator, screenshot: string) {
  await edge(page).press('Home')
  await split(page, 320)
  const add = selection_button(page)
  await expect(add).toHaveAccessibleName('Add attachment')
  await expect(add.locator('svg')).toBeVisible()
  const button = (await add.boundingBox())!
  expect(button.height).toBeGreaterThanOrEqual(44)
  expect(button.width).toBeLessThan(320)
  await expect(chip).toHaveText('Selection · 1 shape')
  expect((await chip.boundingBox())!.height).toBeLessThanOrEqual(32)
  await expect(chip.locator('svg')).toBeVisible()

  // Words keep the microphone beside Send, so the narrowest field is the one with words in it.
  // Past one line the words take the whole width, over the attachment and Send.
  const input = field(page)
  await input.fill('Which step comes first?')
  const single = (await input.boundingBox())!
  const plate = (await page.locator('.chat__plate').boundingBox())!
  expect(single.width).toBeGreaterThan(plate.width * 0.4)
  await input.fill('Which step comes first?\nAnd which one can wait?')
  const multi = (await input.boundingBox())!
  expect(multi.width).toBe(plate.width - 8)
  expect(multi.height).toBeGreaterThan(single.height)
  await page.screenshot({ path: screenshot })
  await input.fill('')
  await expect(add).toHaveAttribute('aria-pressed', 'false')
  await expect(page.locator('.chat__standing:not([data-present]), .chat__caption')).toHaveCount(0)
}

// A drag of the edge to `to_x`, at once or, given `step_ms`, slowly in small steps.
async function mouse_drag(page: Page, to_x: number, step_ms = 0) {
  const box = (await edge(page).boundingBox())!
  const from_x = box.x + box.width / 2
  await page.mouse.move(from_x, 300)
  await page.mouse.down()

  if (step_ms === 0) await page.mouse.move(to_x, 300, { steps: 4 })

  for (let x = from_x; step_ms > 0 && x !== to_x; ) {
    x = Math.abs(to_x - x) <= 8 ? to_x : x + Math.sign(to_x - x) * 8
    await page.mouse.move(x, 300)
    await page.waitForTimeout(step_ms)
  }

  await page.mouse.up()
}

async function touch_drag(page: Page, cancel: boolean) {
  const client = await page.context().newCDPSession(page)
  const box = (await edge(page).boundingBox())!
  const x = box.x + box.width / 2
  const y = 340
  const before = Number(await edge(page).getAttribute('aria-valuenow'))

  try {
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: x - 64, y }],
    })
    await split(page, before + 64)
    await client.send('Input.dispatchTouchEvent', {
      type: cancel ? 'touchCancel' : 'touchEnd',
      touchPoints: [],
    })
    await split(page, cancel ? before : before + 64)
  } finally {
    await client.detach()
  }
}

export async function resize_chat({ ipad, cli, session }: Linked) {
  const status = () => cli('status', '--session', session).document_hash
  const hash = status()
  const landscape = { width: 1200, height: 820 }
  await ipad.setViewportSize(landscape)
  const view = await camera(ipad)
  await mouse_drag(ipad, 10)
  await split(ipad, 720)
  await expect(edge(ipad)).toBeFocused()
  // Drawn a little past the narrowest and let go slowly, it stays at the narrowest: drawn far
  // past, or flung, the chat is put away instead (motion.e2e.ts).
  await mouse_drag(ipad, 480 + 400 + 40, 30)
  await split(ipad, 320)
  expect((await ipad.locator('.surface').boundingBox())?.width).toBe(880)
  await edge(ipad).press('ArrowLeft')
  await split(ipad, 344)
  await edge(ipad).press('ArrowRight')
  await split(ipad, 320)
  await touch_drag(ipad, true)
  await touch_drag(ipad, false)
  expect(await camera(ipad)).toBe(view)
  expect(status()).toBe(hash)
  await ipad.reload()
  await chat_open(ipad)
  await split(ipad, 384)
  await edge(ipad).press('End')
  await split(ipad, 720)

  // Docking the rail changes the available board, without changing the window size.
  await strip_open(ipad)
  await ipad.getByRole('button', { name: 'Boards', exact: true }).click()
  await ipad.getByRole('button', { name: 'Keep the list open' }).click()
  await split(ipad, 552)
  await ipad.setViewportSize(ipad_portrait)
  await split(ipad, 460)
  await ipad.setViewportSize(ipad_narrow)
  await expect(edge(ipad)).toHaveCount(0)
  expect((await drawer(ipad).boundingBox())!.width).toBe(ipad_narrow.width)
  await ipad.setViewportSize(landscape)
  await split(ipad, 552)
  await ipad.getByRole('button', { name: 'Close the list of boards' }).click()
  await split(ipad, 720)
  await ipad.setViewportSize(ipad_portrait)
  await sketch_open(ipad)
  await chat_open(ipad)
  await split(ipad, 460)
}
