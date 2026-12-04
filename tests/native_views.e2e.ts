// A disposable native board with Drawing views, judged by what the Mac stage and an iPad paint.
//
// Each screen chooses its own view and shows the drawing at rest when it opens. A view only
// hides shapes on that screen: a shape a view hides comes back as it was, and the person's edit
// to a shape every view shares is still there after switching away and back. Choosing writes
// nothing to the board, needs no network, and a tap on a shape that names a view chooses it.
//
// Run: bun run build && npx playwright test tests/native_views.e2e.ts

import { expect, test, type Locator, type Page } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { at_rest, board_menu } from './one_canvas'
import {
  action_ms, command, ipad_portrait, navigation_ms, soon, start_disposable, step,
} from './whiteboard_board'

type Shape = { id: string; type: string; x: number; y: number; props: Record<string, unknown> }

const shape = (page: Page, id: string) =>
  page.locator(`.surface .tl-shape[data-shape-id="shape:scene-${id}"]`)
const radio = (page: Page, name: string) => page.getByRole('radio', { name, exact: true })
const switch_frame = (page: Page) => page.locator('.switch:not(.switch--measure)')

// What each view shows of the fixture's season control (`scene_controlled`).
const summer = { shown: ['house', 'sun', 'shine', 'caption'], hidden: ['snow', 'note', 'crane'] }
const winter = { shown: ['house', 'snow', 'caption'], hidden: ['sun', 'shine', 'note', 'crane'] }

async function view_is(page: Page, view: { shown: string[]; hidden: string[] }) {
  for (const id of view.shown) await expect(shape(page, id)).toBeVisible()

  for (const id of view.hidden) await expect(shape(page, id)).toHaveCount(0)
}

async function open_views(page: Page) {
  if (!(await switch_frame(page).isVisible())) await board_menu(page, 'Drawing views…')
}

// Puts the switch away if the board menu opened it over the canvas.
async function close_views(page: Page) {
  const done = page.getByRole('button', { name: 'Done' })

  if (await done.isVisible()) await done.click()
}

// The middle of a shape on the screen. The canvas, not the shape, takes the press there.
async function middle(page: Page, id: string): Promise<[number, number]> {
  const box = (await shape(page, id).boundingBox())!
  return [box.x + box.width / 2, box.y + box.height / 2]
}

async function shapes(origin: string, session: string): Promise<Map<string, Shape>> {
  const response = await fetch(`${origin}/api/drawing.json?session=${session}`)
  expect(response.ok).toBe(true)
  const list = (await response.json()) as Shape[]
  return new Map(list.map((record) => [record.id, record]))
}

test('each screen chooses its own view of a native board; hidden shapes and edits survive', async ({
  browser,
}) => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'native-views-e2e-')))
  const native = path.join(parent, 'native')
  const stage = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const ipad = await browser.newPage({ viewport: ipad_portrait, hasTouch: true })
  const asked: string[] = []
  ipad.on('request', (request) => asked.push(request.url()))

  for (const page of [stage, ipad]) {
    page.setDefaultTimeout(action_ms)
    page.setDefaultNavigationTimeout(navigation_ms)
  }

  try {
    const session = await step('serve a native drawing with views', async () => serve_views(native))

    const listed = command(native, 'session-list').sessions as { id: string; stage_url: string }[]
    const stage_url = listed.find((board) => board.id === session)!.stage_url
    const origin = new URL(stage_url).origin
    const hash = () => command(native, 'status', '--session', session).document_hash as string
    let house: Shape | null = null
    let sun: Shape | null = null

    await step('the Mac and the iPad both open the drawing at rest', async () => {
      await stage.goto(stage_url)
      await ipad.goto(`${origin}/s/${session}/draw`)
      await board_menu(ipad, 'Fit drawing')
      await view_is(stage, summer)
      await view_is(ipad, summer)
      const records = await shapes(origin, session)
      house = records.get('shape:scene-house')!
      sun = records.get('shape:scene-sun')!
      expect(records.get('shape:scene-snow')).toBeDefined()
    })

    await step('the iPad chooses winter, offline: its own view only, nothing written', async () => {
      const before = hash()
      const asked_count = asked.length
      await soon(ipad.context().setOffline(true))

      try {
        await open_views(ipad)
        await radio(ipad, 'WINTER').click()
        await close_views(ipad)
        await view_is(ipad, winter)
      } finally {
        await soon(ipad.context().setOffline(false))
      }

      expect(asked).toHaveLength(asked_count)
      await view_is(stage, summer)
      expect(hash()).toBe(before)
    })

    await step('the Mac steps to build and taps the sun; the iPad keeps winter', async () => {
      await open_views(stage)
      await stage.getByRole('button', { name: 'Next: Stage' }).click()
      await expect(shape(stage, 'crane')).toBeVisible()
      await expect(shape(ipad, 'crane')).toHaveCount(0)
      await close_views(stage)
      await stage.mouse.click(...(await middle(stage, 'sun')))
      await view_is(stage, { shown: winter.shown, hidden: ['sun', 'shine'] })
      await view_is(ipad, winter)
    })

    await step('a finger tap on the snow brings the iPad back to summer', async () => {
      await ipad.touchscreen.tap(...(await middle(ipad, 'snow')))
      await view_is(ipad, summer)

      // The hidden shapes come back exactly as they were.
      const records = await shapes(origin, session)
      expect(records.get('shape:scene-sun')).toEqual(sun)
    })

    await step('the folded keyboard controls change only this screen', async () => {
      const before = hash()
      await ipad.setViewportSize({ width: 375, height: 800 })

      // Folded, the switch leaves one handle in sight, clear of the drawing, that opens it.
      const handle = ipad.getByRole('button', { name: /Show this drawing’s views$/ })
      await expect(handle).toBeVisible()
      const covered = await ipad.locator('.surface .tl-shape').evaluateAll((drawn, box) => {
        const over = (r: DOMRect) =>
          r.left < box.x + box.width && r.right > box.x && r.top < box.y + box.height && r.bottom > box.y
        return drawn.filter((one) => over(one.getBoundingClientRect())).length
      }, (await handle.boundingBox())!)
      expect(covered).toBe(0)
      await ipad.screenshot({ path: test.info().outputPath('handle.png') })
      await handle.click()
      await expect(handle).toHaveCount(0)
      await radio(ipad, 'SUMMER').press('ArrowRight')
      await expect(radio(ipad, 'WINTER')).toHaveAttribute('aria-checked', 'true')
      const labels = ipad.getByRole('switch', { name: 'Labels' })
      await labels.press('Space')
      await expect(shape(ipad, 'note')).toBeVisible()
      await labels.press('Space')
      await expect(shape(ipad, 'note')).toHaveCount(0)

      // The destination must own focus before the next key, even in the same frame.
      const moved_focus = await radio(ipad, 'WINTER').evaluate((winter) => {
        winter.focus()
        winter.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Home',
            bubbles: true,
            cancelable: true,
          }),
        )
        return document.activeElement?.getAttribute('data-value')
      })
      expect(moved_focus).toBe('summer')
      await close_views(ipad)
      await ipad.setViewportSize(ipad_portrait)
      await view_is(ipad, summer)
      expect(hash()).toBe(before)
    })

    await step('the iPad moves the house, which every view shares', async () => {
      await ipad.getByRole('button', { name: 'Pen', exact: true }).click()
      const box = (await shape(ipad, 'house').boundingBox())!
      await pen_drag(ipad, { x: box.x + 2, y: box.y + box.height / 2 }, { x: 60, y: 40 })

      // Moved, and settled: the board holds the same place twice in a row.
      let last = house!.x
      await expect
        .poll(
          async () => {
            const x = (await shapes(origin, session)).get('shape:scene-house')!.x
            const settled = x === last && x !== house!.x
            last = x
            return settled
          },
          { intervals: [250] },
        )
        .toBe(true)
    })

    await step('the moved house stays through winter and back', async () => {
      const moved = (await shapes(origin, session)).get('shape:scene-house')!
      const placed = (await shape(ipad, 'house').boundingBox())!
      const before = hash()
      await open_views(ipad)
      await radio(ipad, 'WINTER').click()
      await view_is(ipad, winter)
      await radio(ipad, 'SUMMER').click()
      await close_views(ipad)
      await view_is(ipad, summer)
      expect(hash()).toBe(before)
      expect((await shapes(origin, session)).get('shape:scene-house')).toEqual(moved)
      const after = (await shape(ipad, 'house').boundingBox())!
      expect([after.x, after.y]).toEqual([placed.x, placed.y])
    })

    await step('the shared drawing has no bulk ownership actions', async () => {
      await ipad.getByRole('button', { name: 'Boards', exact: true }).click()
      const row = ipad.locator('li', { has: ipad.locator('[aria-current="page"]') })
      await row.getByRole('button', { name: /^Actions for / }).click()
      await expect(row.getByRole('menuitem', { name: 'Fit drawing' })).toBeEnabled()
      await expect(
        row.getByRole('menuitem', { name: /clear|replace|revision|my ink/i }),
      ).toHaveCount(0)
      await ipad.keyboard.press('Escape')
    })

    await step('a reload shows the iPad the drawing at rest, with the edit', async () => {
      await ipad.reload()
      await board_menu(ipad, 'Fit drawing')
      await view_is(ipad, summer)
      expect((await shapes(origin, session)).get('shape:scene-house')!.x).not.toBe(house!.x)
      expect((await shapes(origin, session)).get('shape:scene-sun')).toEqual(sun)
    })
  } finally {
    await Promise.all([stage.close(), ipad.close()])

    if (fs.existsSync(native)) command(native, 'stop')

    fs.rmSync(parent, { recursive: true, force: true })
  }
})

async function serve_views(native: string) {
  const made = spawnSync(process.env.BUN ?? 'bun', ['tests/fixtures/native_views.ts', native], {
    encoding: 'utf8',
    timeout: 30_000,
  })
  expect(made.status, made.stderr).toBe(0)
  const session = String(JSON.parse(made.stdout).session)
  await start_disposable(native)
  return session
}

// Chromium touch and pen emulation, not hardware iPad coverage.
test('a missing pen lift cannot disable subsequent finger taps', async ({ browser }) => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'native-taps-')))
  const native = path.join(parent, 'native')
  const ipad = await browser.newPage({ viewport: ipad_portrait, hasTouch: true })
  ipad.setDefaultTimeout(action_ms)
  ipad.setDefaultNavigationTimeout(navigation_ms)

  try {
    const session = await serve_views(native)
    const listed = command(native, 'session-list').sessions as { id: string; stage_url: string }[]
    const origin = new URL(listed.find((board) => board.id === session)!.stage_url).origin
    await interrupt_second_pen_lift(ipad)
    await ipad.goto(`${origin}/s/${session}/draw`)
    await board_menu(ipad, 'Fit drawing')
    await at_rest(ipad, '.tl-shape[data-shape-id="shape:scene-house"]')
    await ipad.mouse.move(...(await middle(ipad, 'house')))
    await ipad.keyboard.down('Control')

    try {
      for (let i = 0; i < 8 && !(await switch_frame(ipad).isVisible()); i++) {
        await ipad.mouse.wheel(0, -200)
      }
    } finally {
      await ipad.keyboard.up('Control')
    }

    const button = radio(ipad, 'WINTER')
    await expect(ipad.locator('.switch:not(.switch--measure, .switch--panel)')).toBeVisible()
    await button.tap({ trial: true })
    const ink = ipad.locator('.tl-shape[data-shape-type="draw"]')
    await pen_drag(ipad, await hit_center(button), { x: 24, y: 0 })
    await expect(ink).toHaveCount(1)
    await expect.poll(async () => (await ink.boundingBox())?.width ?? 0).toBeGreaterThan(20)
    await view_is(ipad, summer)

    // The next finger down must hit the button on the first try, not re-enable it on lift.
    await pen_drag(ipad, await hit_center(button), { x: 0, y: 20 })
    const finger = await hit_center(button)
    await ipad.touchscreen.tap(finger.x, finger.y)
    await expect(button).toHaveAttribute('aria-checked', 'true')
    expect(
      await ipad.evaluate(() => performance.getEntriesByName('pen-lift-interrupted').length),
    ).toBe(1)
    await view_is(ipad, winter)
    await expect(ink).toHaveCount(0)
    await non_taps(ipad)
    await ipad.touchscreen.tap(...(await middle(ipad, 'snow')))
    await view_is(ipad, summer)
  } finally {
    await ipad.close()

    if (fs.existsSync(native)) command(native, 'stop')

    fs.rmSync(parent, { recursive: true, force: true })
  }
})

// Scoped ink expands the drawing envelope. The inline switch follows its edge, so hit-test
// the visible radio anew for each physical press without issuing any input to find it.
async function hit_center(button: Locator) {
  const point = await button.evaluate((element) => {
    const box = element.getBoundingClientRect()
    const x = Math.round(box.left + box.width / 2)
    const y = Math.round(box.top + box.height / 2)
    return { x, y, hit: element.contains(document.elementFromPoint(x, y)) }
  })
  expect(point.hit, 'the radio receives input at its current center').toBe(true)
  return point
}

// Install before the app so neither its window nor its canvas listeners see the end of the
// second pen stroke. Model a focus interruption; do not claim to suspend a physical device.
async function interrupt_second_pen_lift(page: Page) {
  await page.addInitScript(() => {
    let pen_lifts = 0
    let missing: number | null = null
    window.addEventListener(
      'pointerup',
      (event) => {
        if (event.pointerType !== 'pen') return

        pen_lifts += 1

        if (pen_lifts !== 2) return

        missing = event.pointerId
        performance.mark('pen-lift-interrupted')
        event.stopImmediatePropagation()
        window.dispatchEvent(new Event('blur'))
      },
      true,
    )
    window.addEventListener(
      'lostpointercapture',
      (event) => {
        if (event.pointerId !== missing) return

        missing = null
        event.stopImmediatePropagation()
      },
      true,
    )
  })
}

// Neither a drag returning to its start nor two fingers lifting together chooses the snow.
async function non_taps(page: Page) {
  const cdp = await page.context().newCDPSession(page)

  try {
    const [x, y] = await middle(page, 'snow')
    const start = { x, y, id: 1 }
    const away = { ...start, x: x + 30 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [away] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [start] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await view_is(page, winter)
    const [next_x, next_y] = await middle(page, 'snow')
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [
        { x: next_x, y: next_y, id: 1 },
        { x: next_x + 30, y: next_y, id: 2 },
      ],
    })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await view_is(page, winter)
  } finally {
    await cdp.detach()
  }
}

// The Pencil pressed at `from`, carried by `by` in four steps, and lifted.
async function pen_drag(page: Page, from: { x: number; y: number }, by: { x: number; y: number }) {
  const cdp = await page.context().newCDPSession(page)
  const steps = 4

  try {
    for (let n = 0; n <= steps + 1; n += 1) {
      const type = n === 0 ? 'mousePressed' : n > steps ? 'mouseReleased' : 'mouseMoved'
      const along = Math.min(n, steps) / steps
      await cdp.send('Input.dispatchMouseEvent', {
        type,
        x: from.x + by.x * along,
        y: from.y + by.y * along,
        button: 'left',
        buttons: type === 'mouseReleased' ? 0 : 1,
        pointerType: 'pen',
        force: 0.5,
        clickCount: 1,
      })
    }
  } finally {
    await cdp.detach()
  }
}
