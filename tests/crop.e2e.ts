import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'
import {
  chat_open,
  command,
  field,
  field_holds,
  ipad_landscape,
  read_event,
  selection_button,
  send_button,
  start_disposable,
} from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({
  trace: 'off',
  viewport: ipad_landscape,
  hasTouch: true,
  actionTimeout: 5000,
  navigationTimeout: 10000,
})

async function drag(page: Page, x: number, y: number, w: number, h: number, steps: number) {
  const client = await page.context().newCDPSession(page)
  const start = performance.now()

  try {
    await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })

    for (let i = 1; i <= steps; i++) {
      await client.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: Math.round(x + (w * i) / steps), y: Math.round(y + (h * i) / steps) }],
      })
    }

    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  } finally {
    await client.detach()
  }

  return Math.round(performance.now() - start)
}

async function geometry(page: Page) {
  const edge = page.getByRole('separator', { name: 'Chat width' })
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, 'height', {
      configurable: true,
      value: innerHeight - 245,
    })
    visualViewport!.dispatchEvent(new Event('resize'))
  })

  for (const width of [440, 320]) {
    if (width === 320) await edge.press('Home')

    await expect(edge).toHaveAttribute('aria-valuenow', String(width))
    for (const n of [1, 2, 5, 9]) {
      await field(page).fill(Array(n).fill('Gate swing').join('\n'))
      const input = (await field(page).boundingBox())!
      const left = (await selection_button(page).boundingBox())!
      const send = (await page.locator('.chat__send').boundingBox())!
      const mic = (await page.locator('.chat__voice').boundingBox())!
      expect(left.y).toBe(send.y)

      // The microphone stays beside typed words (3d46c97): before Send and level with it.
      expect(mic.y + mic.height / 2).toBe(send.y + send.height / 2)
      expect(mic.x + mic.width).toBeLessThanOrEqual(send.x)

      // One line stands between the attachment and the controls. More take the whole width
      // above them, and past six they scroll.
      if (n === 1) {
        expect(input.height).toBe(44)
        expect(input.x).toBe(left.x + 44)
        expect(input.x + input.width).toBe(mic.x)
      } else {
        expect(input.height).toBe(24 * Math.min(6, n))
        expect(input.x).toBe(left.x)
        expect(input.x + input.width).toBe(send.x + send.width)
        expect(input.y + input.height).toBeLessThanOrEqual(left.y)
      }

      expect(await field(page).evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(n > 6)
      await page.screenshot({ path: test.info().outputPath(`keyboard-${width}-${n}.png`) })
    }
  }

  await page.evaluate(() => {
    Reflect.deleteProperty(visualViewport!, 'height')
    visualViewport!.dispatchEvent(new Event('resize'))
  })
}

async function verify_pixels(page: Page, png: string) {
  const pixels = await page.evaluate(async (base64) => {
    const image = new Image()
    image.src = `data:image/png;base64,${base64}`
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(image, 0, 0)
    const bytes = ctx.getImageData(0, 0, image.width, image.height).data
    let red = 0,
      white = 0,
      blue = 0,
      green = 0

    for (let i = 0; i < bytes.length; i += 4) {
      const r = bytes[i]!,
        g = bytes[i + 1]!,
        b = bytes[i + 2]!

      if (r > b + 20 && r > g + 20) red++

      if (r > 230 && g > 230 && b > 230) white++

      if (b > r + 20) blue++

      if (g > r + 20 && g > b + 20) green++
    }

    return { width: image.width, height: image.height, red, white, blue, green }
  }, png)
  expect(pixels).toMatchObject({ width: 200, height: 160, blue: 0, green: 0 })
  expect(pixels.red).toBeGreaterThan(4000)
  expect(pixels.white).toBeGreaterThan(3000)
}

async function begin(page: Page) {
  await selection_button(page).tap()
  await page.getByRole('menuitem', { name: /Crop an area/ }).tap()
  await expect(page.getByRole('dialog', { name: 'Crop an area' })).toBeVisible()
}

async function cancel_and_rotate(page: Page) {
  await begin(page)
  await drag(page, 200, 180, 160, 140, 4)
  await expect(page.locator('.crop output')).toHaveText('160 × 140')
  await page.setViewportSize({ width: 650, height: 900 })
  await expect(page.locator('.crop output')).toHaveText('Drag to crop')
  await expect(page.getByRole('button', { name: 'Attach', exact: true })).toBeDisabled()
  await expect(page.locator('.surface .tl-container')).toBeVisible()
  await page.setViewportSize({ width: 2300, height: 1000 })
  await expect(page.locator('.crop')).toHaveCSS('width', '1980px')
  await drag(page, 20, 180, 1600, 100, 8)
  await page.getByRole('button', { name: 'Attach', exact: true }).tap()
  await expect(page.locator('.crop output')).toContainText('smaller area')
  await page.getByRole('button', { name: 'Cancel', exact: true }).tap()
  await expect(field(page)).toBeFocused()
  await field_holds(field(page), 'Just this opening.')
  await page.setViewportSize(ipad_landscape)
}

async function retry_crop(page: Page) {
  const post = '**/api/whiteboard/event/crop?*'
  const refusal = {
    status: 429,
    contentType: 'application/json',
    body: JSON.stringify({ message: 'Try again.' }),
  }
  let posts = 0

  // One route for both answers: while Playwright is still taking a spent one away, a second
  // put in its place can be dropped, and the message then goes to the Mac after all.
  await page.route(
    post,
    (route) => {
      posts += 1
      return posts === 1 ? route.fulfill(refusal) : route.abort()
    },
    { times: 2 },
  )
  await send_button(page).tap()
  await field_holds(field(page), 'Just this opening.')
  await expect(page.locator('.chat__take--picture img')).toBeVisible()
  await expect(page.locator('.chat__caption')).toHaveText('Not sent: Try again.')
  const first = page.waitForRequest(post)
  await send_button(page).tap()
  await expect(page.getByRole('button', { name: 'Send again' })).toBeVisible()
  await page.reload()
  const retry = page.waitForRequest(post)
  await page.getByRole('button', { name: 'Send again' }).tap()
  expect((await retry).postData() === (await first).postData()).toBe(true)
  await expect(page.getByRole('button', { name: 'Send again' })).toHaveCount(0)
}

test('a touch crop delivers only the visible partial wall to the bound CLI', async ({ page }) => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'crop-e2e-')))
  const root = path.join(parent, 'board')
  const cli = (...args: string[]) => command(root, ...args)
  const bound = (cmd: string, ...args: string[]) =>
    cli(`whiteboard-${cmd}`, '--binding', path.join(root, 'old.binding'), ...args)

  try {
    const fixture = execFileSync('bun', ['tests/fixtures/native_views.ts', root, '--crop'])
    const { session } = JSON.parse(fixture.toString())
    await start_disposable(root)
    const status = () => cli('status', '--session', session)
    const hash = status().document_hash
    await page.goto(`${new URL(status().stage_url).origin}/s/${session}/draw`)
    await chat_open(page)
    await geometry(page)
    await field(page).fill('Just this opening.')
    const wall = page.locator('.tl-shape[data-shape-id="shape:scene-wall"]')
    await cancel_and_rotate(page)
    const before = (await wall.boundingBox())!

    // Finish the two-finger gesture before choosing screen coordinates. A wheel zoom can
    // deliver a trailing camera update during the drag, correctly invalidating the crop.
    const client = await page.context().newCDPSession(page)

    try {
      await client.send('Input.synthesizePinchGesture', {
        x: before.x + 75,
        y: before.y + 40,
        scaleFactor: 1.4,
        gestureSourceType: 'touch',
      })
    } finally {
      await client.detach()
    }

    await expect.poll(async () => (await wall.boundingBox())!.width).toBeGreaterThan(before.width)
    const b = (await wall.boundingBox())!
    const x = Math.round(b.x + 42),
      y = Math.round(b.y - 30)
    await begin(page)
    await page.evaluate(() => {
      const base = HTMLCanvasElement.prototype.toBlob
      document.body.dataset.encodes = '0'
      HTMLCanvasElement.prototype.toBlob = function (...args) {
        document.body.dataset.encodes = String(Number(document.body.dataset.encodes) + 1)
        return base.apply(this, args)
      }
    })

    // Unlike a locator gesture, raw touch input does not check layout or hit testing.
    const surface = page.getByRole('group', { name: 'Crop rectangle' })
    const box = (await surface.boundingBox())!
    await surface.tap({ trial: true, position: { x: x - box.x, y: y - box.y } })
    const drag_ms = await drag(page, x, y, 168, 136, 16)
    await expect(page.locator('.crop output')).toHaveText('168 × 136')

    const corner = page.locator('.crop [data-handle="se"]')
    await corner.tap({ trial: true })
    await drag(page, x + 168, y + 136, 32, 24, 6)
    await expect(page.locator('.crop output')).toHaveText('200 × 160')
    await expect(page.locator('body')).toHaveAttribute('data-encodes', '0')
    await page.screenshot({ path: test.info().outputPath('adjusted.png') })
    const start = performance.now()
    await page.getByRole('button', { name: 'Attach', exact: true }).tap()
    const thumb = page.locator('.chat__take--picture img')
    await expect(thumb).toBeVisible()
    console.log(
      `Desktop Chromium production build: 51 shapes, 16 touch moves ${drag_ms}ms; ` +
        `200×160 Attach to thumbnail ${Math.round(performance.now() - start)}ms.`,
    )
    await expect(page.locator('body')).toHaveAttribute('data-encodes', '1')
    expect(bound('poll', '--protocol', '4').events).toEqual([])
    const url = await thumb.getAttribute('src')
    await page.reload()
    await expect(thumb).toHaveAttribute('src', url!)
    await selection_button(page).tap()
    await page.screenshot({ path: test.info().outputPath('inspect.png') })
    await page.keyboard.press('Escape')
    await retry_crop(page)
    const line = await read_event(root, path.join(root, 'old.binding'))
    const [event] = bound('poll', '--protocol', '4').events
    expect(event).toMatchObject({ include_sketch: false, crop: { width: 200, height: 160 } })
    expect(line.crop).toEqual(event.crop)
    expect(line.id).toBe(event.id)
    const out = path.join(parent, 'opening.png')
    const saved = bound('crop', '--event', event.id, '--out', out)
    expect(saved).toMatchObject({ status: 'success', sha256: event.crop.sha256 })
    const png = fs.readFileSync(out).toString('base64')
    expect(`data:image/png;base64,${png}` === url).toBe(true)
    await verify_pixels(page, png)
    expect(status().document_hash).toBe(hash)
  } finally {
    if (fs.existsSync(path.join(root, 'server.json'))) cli('stop')

    fs.rmSync(parent, { recursive: true, force: true })
  }
})
