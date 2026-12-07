// A finger held still on the canvas opens no menu under it. tldraw wraps its canvas in a
// context menu that a touch hold opens, even with its interface hidden, and on the iPad a
// resting or lingering finger kept opening it over the drawing. On a secure page the hold is
// offered one small Paste, which the next touch puts away, and which lands a copied picture
// under the finger.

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

test('a finger held on a secure page is offered Paste, and the picture lands under it', async ({
  page,
  context,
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
    const { port } = new URL(command(root, 'status', '--session', session).stage_url)
    const origin = `http://localhost:${port}`
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
    await page.goto(`${origin}/s/${session}/draw`)
    await expect(page.getByRole('button', { name: 'Pen', exact: true })).toBeVisible()
    const offered = page.getByRole('status').filter({ hasText: /^Paste$/ })
    const paste = page.getByRole('button', { name: 'Paste', exact: true })
    const pictures = page.locator('.tl-shape[data-shape-type="image"]')
    const at = { x: 400, y: 500 }

    // A finger that moves is panning, and is offered nothing.
    await finger_rest(page, at, { x: 440, y: 540 }, () => expect(offered).toHaveCount(0))
    await expect(offered).toHaveCount(0)

    // Held with words on the clipboard: Paste is offered to a reader, with nothing drawn round
    // the finger, as the person asked; lifting says there is no picture.
    await page.evaluate(() => navigator.clipboard.writeText('words'))
    await finger_rest(page, at, undefined, async () => {
      await expect(offered).toHaveCount(1)
      const drawn = await page.evaluate(
        ({ x, y }) => document.elementsFromPoint(x, y).flatMap((one) => [...one.classList]),
        at,
      )
      expect(drawn.filter((name) => /^(hold|paste)/.test(name))).toEqual([])
    })
    await expect(page.getByText('There is no picture to paste. Copy one first.')).toBeVisible()
    await expect(offered).toHaveCount(0)
    await expect(pictures).toHaveCount(0)

    // Held with a picture copied: lifting the finger is the asking, with nothing else to tap.
    // The iPad turns a request away as its long press ends, just after the lift, and counts one
    // as the person's own for a second after it: it is asked between the two. WebKit holds the
    // page still while its own Paste is up, so no Paste of the board's may be in sight then.
    await page.evaluate(() => {
      type Asked = { in_lift: boolean; waited: boolean; pastes: number }
      const state = { lifting: false, lifted_at: 0, refuse: 0, asked: [] as Asked[] }
      addEventListener('pointerup', () => (state.lifting = true), true)
      addEventListener('pointerup', () => {
        state.lifting = false
        state.lifted_at = performance.now()
      })
      const read = navigator.clipboard.read.bind(navigator.clipboard)
      navigator.clipboard.read = () => {
        // A Paste of the board's in sight as the clipboard is asked for stays beside the iPad's.
        const pastes = [...document.querySelectorAll('button')].filter(
          (one) => one.textContent === 'Paste' && getComputedStyle(one).opacity !== '0',
        ).length
        const since = performance.now() - state.lifted_at
        state.asked.push({ in_lift: state.lifting, waited: since > 300 && since < 900, pastes })

        // As the person's iPad has done: the lifted finger is refused at once.
        if (state.refuse > 0) {
          state.refuse -= 1
          return Promise.reject(new DOMException('Refused', 'NotAllowedError'))
        }

        return read()
      }
      Object.assign(window, { paste_asking: state })
    })
    await page.evaluate(async (base64) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
      const picture = new Blob([bytes], { type: 'image/png' })
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': picture })])
    }, screen_quarters(320, 200).toString('base64'))
    await finger_rest(page, at)
    await expect(pictures).toHaveCount(1)
    await expect(offered).toHaveCount(0)
    await expect(paste).toHaveCount(0)
    const asked = await page.evaluate(() => (window as any).paste_asking.asked)
    expect(asked).toEqual([{ in_lift: false, waited: true, pastes: 0 }])
    const box = (await pictures.boundingBox())!
    expect(Math.abs(box.x + box.width / 2 - at.x)).toBeLessThan(4)
    expect(Math.abs(box.y + box.height / 2 - at.y)).toBeLessThan(4)

    // A touch before the iPad is asked is the person going on, and asks nothing.
    await page.evaluate(() => ((window as any).paste_asking.asked = []))
    await finger_rest(page, { x: 600, y: 700 })
    await page.touchscreen.tap(600, 300)
    await page.waitForTimeout(900)
    expect(await page.evaluate(() => (window as any).paste_asking.asked)).toEqual([])
    await expect(pictures).toHaveCount(1)

    // Where the browser will not take a lifted finger as asking, Paste stays to be tapped,
    // and the next touch anywhere puts it away.
    await context.clearPermissions()
    await finger_rest(page, { x: 200, y: 900 })
    await expect(paste).toBeVisible()
    await page.touchscreen.tap(600, 300)
    await expect(paste).toHaveCount(0)
    await expect(pictures).toHaveCount(1)

    // The iPad that refuses the lift takes the tap. The board's Paste is out of sight from the
    // moment the finger touches it, before the tap asks for the clipboard: taken away only as
    // the tap asked, it stayed drawn beside the iPad's own Paste, and the person saw two.
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin })
    await page.evaluate(() => {
      const state = (window as any).paste_asking
      state.asked = []
      state.refuse = 1
    })
    await finger_rest(page, { x: 200, y: 900 })
    await expect(paste).toBeVisible()
    await paste.tap()
    await expect(pictures).toHaveCount(2)
    await expect(paste).toHaveCount(0)
    const tapped = await page.evaluate(() =>
      (window as any).paste_asking.asked.map(({ pastes }: { pastes: number }) => pastes),
    )
    expect(tapped).toEqual([0, 0])
  } finally {
    if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

    fs.rmSync(parent, { recursive: true, force: true })
  }
})
