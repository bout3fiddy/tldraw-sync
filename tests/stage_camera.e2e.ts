// Camera ownership on the real read-only route. Only the fixture iPad writes ink.
import { expect, test, type Page } from '@playwright/test'
import { marker_write } from './native_marker'
import { expect_framed } from './one_canvas'
import {
  board_linked,
  chat_open,
  draw,
  expect_marks_clear,
  sketch_open,
  stroke,
  surface,
  type Linked,
} from './whiteboard_board'

// Pairing material must not enter a trace.
test.use({ trace: 'off' })

const camera = (page: Page) =>
  surface(page)
    .locator('.tl-shapes')
    .first()
    .evaluate((layer) => getComputedStyle(layer).transform)
const zoom = (page: Page) =>
  surface(page)
    .locator('.tl-container')
    .first()
    .evaluate((el) => Number(getComputedStyle(el).getPropertyValue('--tl-zoom')))
const fit = (page: Page) => page.getByRole('button', { name: 'Recenter board', exact: true })

const marker_on = (stage: Page) => stage.locator('.surface .tl-shape[data-shape-type="geo"]')

async function capture({ stage, origin, session }: Linked) {
  const response = await stage.request.get(`${origin}/api/drawing.png?session=${session}`)
  expect(response.headers()['content-type']).toBe('image/png')
  expect(response.ok()).toBe(true)
  const hash = response.headers()['x-document-hash']
  expect(hash).toBeTruthy()
  return { hash, bytes: await response.body() }
}

test('only navigating content releases the Mac camera; recenter returns it to follow', async ({
  browser,
}) => {
  await board_linked(browser, async (board) => {
    const { stage, ipad } = board
    const pen_camera = await camera(ipad)
    const marker = marker_on(stage)
    await stage.mouse.click(420, 320)
    await stage.mouse.wheel(160, 200)
    await expect(fit(stage)).toHaveCount(0)
    marker_write(board.root, board.bound, 'Marker', 6000)
    await expect_framed(marker)
    await expect.poll(() => zoom(stage)).toBe(2)

    // The SDK can discard a single wheel tick as a synthetic end event. Send a short gesture.
    await stage.mouse.move(420, 320)
    const centered = await camera(stage)

    for (let tick = 0; tick < 3; tick++) await stage.mouse.wheel(100, 150)

    await expect(fit(stage)).toBeVisible()
    await expect_corner(stage)
    expect(await camera(stage)).not.toBe(centered)
    expect(await zoom(stage)).toBe(2)
    await fit(stage).click()
    await expect.poll(() => camera(stage)).toBe(centered)

    await zoom_limits(stage)
    await expect.poll(() => camera(stage)).toBe(centered)

    // A passive viewer sees the distant stroke and the native rectangle together.
    await draw(ipad)
    await expect.poll(() => zoom(stage)).toBeLessThan(1)
    await expect_framed(marker)
    await expect(fit(stage)).toHaveCount(0)
    await detached_updates(board)
    expect(await camera(ipad)).toBe(pen_camera)
  })
})

async function expect_corner(stage: Page) {
  const button = fit(stage)
  await expect(button).toHaveText('')
  await expect(button).toHaveAttribute('title', 'Recenter board')
  const center = (await button.boundingBox())!
  const pair = (await stage.getByRole('button', { name: 'Open on a phone or tablet' }).boundingBox())!
  const chat = (await stage.locator('.chat-toggle__button').boundingBox())!
  expect(center.width).toBeGreaterThanOrEqual(44)
  expect(center.height).toBeGreaterThanOrEqual(44)
  expect(center.x).toBeGreaterThan(stage.viewportSize()!.width / 2)
  expect(center.y).toBeLessThan(44)
  expect(center.y).toBe(pair.y)
  expect(center.x + center.width).toBeLessThanOrEqual(pair.x)
  expect(pair.x + pair.width).toBeLessThanOrEqual(chat.x)
}

async function zoom_limits(stage: Page) {
  await stage.mouse.move(420, 320)
  await stage.keyboard.down('Control')

  try {

    // The SDK normalizes each wheel event to at most ten percent of current zoom.
    for (let i = 0; i < 20; i++) await stage.mouse.wheel(0, -200)

    await expect.poll(() => zoom(stage)).toBe(8)

    for (let i = 0; i < 85; i++) await stage.mouse.wheel(0, 200)

    await expect.poll(() => zoom(stage)).toBe(0.005)
  } finally {
    await stage.keyboard.up('Control')
  }

  await fit(stage).click()
}

async function detached_updates(board: Linked) {
  const { stage, ipad, cli, session } = board
  const marker = marker_on(stage)
  const before = await capture(board)
  const fitted = await camera(stage)
  await stage.mouse.dblclick(420, 320)
  await expect(fit(stage)).toBeVisible()
  await expect.poll(() => camera(stage)).not.toBe(fitted)

  // A discrete zoom uses the ladder, not a jump from a distant fit straight to 8x.
  await expect.poll(async () => [0.25, 0.5].includes(await zoom(stage))).toBe(true)
  expect(await capture(board)).toEqual(before)
  const held = await camera(stage)
  await chat_open(stage)
  const edge = stage.getByRole('separator', { name: 'Chat width' })
  await edge.press('Home')
  await expect(edge).toHaveAttribute('aria-valuenow', '320')
  await stage.setViewportSize({ width: 1260, height: 820 })
  await expect_corner(stage)
  await expect_marks_clear(stage, 1)
  await sketch_open(stage)
  marker_write(board.root, board.bound, 'Marker', -18000)
  await expect(marker).not.toBeInViewport()
  expect(await camera(stage)).toBe(held)
  await stroke(ipad, { x: 450, y: 650 }, { x: 25, y: -12 })
  await expect.poll(() => cli('status', '--session', session).shapes_count).toBe(3)
  expect((await capture(board)).hash).not.toBe(before.hash)
  expect(await camera(stage)).toBe(held)
  await fit(stage).press('Enter')
  await expect(fit(stage)).toHaveCount(0)
  await expect_framed(marker)
  marker_write(board.root, board.bound, 'Marker', 30000)
  await expect_framed(marker)
  await expect(fit(stage)).toHaveCount(0)

  // A fresh mount renders the same records again, this time while fitted. Compare actual
  // uploaded PNG bytes, not just two reads of a cached image.
  const detached = await capture(board)

  // Withhold only the optional preview hint, so this checks an independent export even when
  // the room already has a fresh PNG. The renderer and its upload are the production ones.
  await stage.route('**/api/stage-preview.png?**', (route) => route.fulfill({ status: 204 }))
  const uploaded = stage.waitForResponse(
    (r) => r.url().includes('/api/drawing.png?') && r.request().method() === 'PUT' && r.ok(),
  )
  await stage.reload()
  await uploaded
  expect(await capture(board)).toEqual(detached)
  expect(cli('status', '--session', session).document_hash).toBe(detached.hash)
}

test('the Mac frame holds for a change it already shows, and comes back by itself', async ({
  browser,
}) => {
  test.setTimeout(90_000)
  await board_linked(browser, async (board) => {
    const { stage } = board
    const marker = marker_on(stage)
    marker_write(board.root, board.bound, 'Marker', 0)
    await expect_framed(marker)
    const framed = await camera(stage)

    // Moved a little, the marker is still whole in the frame: nothing on the Mac moves.
    marker_write(board.root, board.bound, 'Marker', 60)
    await expect.poll(async () => (await marker.boundingBox())!.x).toBeGreaterThan(640)
    await stage.waitForTimeout(1200)
    expect(await camera(stage)).toBe(framed)

    // Out of the frame, it is brought back once the change has rested.
    marker_write(board.root, board.bound, 'Marker', 6000)
    await expect.poll(() => camera(stage)).not.toBe(framed)
    await expect_framed(marker)

    // Someone moves the frame, and the drawing then grows past it. The frame is theirs
    // while they are there, and follows again once the Mac has been left alone.
    await stage.mouse.move(420, 320)

    for (let tick = 0; tick < 3; tick++) await stage.mouse.wheel(100, 150)

    await expect(fit(stage)).toBeVisible()
    await stage.waitForTimeout(400)
    const held = await camera(stage)
    marker_write(board.root, board.bound, 'Marker', 12000)
    await expect(marker).not.toBeInViewport()
    await stage.waitForTimeout(2000)
    expect(await camera(stage)).toBe(held)
    await expect(fit(stage)).toHaveCount(0, { timeout: 20_000 })
    await expect_framed(marker)
  })
})
