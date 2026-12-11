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
import { pencil_owned } from './finger'
import { at_rest, fit_drawing, views_close, views_open, views_pill } from './one_canvas'
import {
  action_ms, chat_open, command, ipad_portrait, navigation_ms, pen_take, sketch_open, soon,
  start_disposable,
  step,
} from './whiteboard_board'
import { strip_menu, strip_open } from './top_strip'

type Shape = { id: string; type: string; x: number; y: number; props: Record<string, unknown> }

const shape = (page: Page, id: string) =>
  page.locator(`.surface .tl-shape[data-shape-id="shape:scene-${id}"]`)
const radio = (page: Page, name: string) => page.getByRole('radio', { name, exact: true })

// What each view shows of the fixture's season control (`scene_controlled`).
const summer = { shown: ['house', 'sun', 'shine', 'caption'], hidden: ['snow', 'note', 'crane'] }
const winter = { shown: ['house', 'snow', 'caption'], hidden: ['sun', 'shine', 'note', 'crane'] }

async function view_is(page: Page, view: { shown: string[]; hidden: string[] }) {
  for (const id of view.shown) await expect(shape(page, id)).toBeVisible()

  for (const id of view.hidden) await expect(shape(page, id)).toHaveCount(0)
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
  await ipad.addInitScript(pencil_owned)
  const asked: string[] = []
  ipad.on('request', (request) => asked.push(`${request.method()} ${request.url()}`))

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
      await fit_drawing(ipad)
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
        await views_open(ipad)
        await radio(ipad, 'WINTER').click()
        await views_close(ipad)
        await view_is(ipad, winter)
      } finally {
        await soon(ipad.context().setOffline(false))
      }

      // The page asks on its own clock how the board, the list and the chat stand, every second
      // or two, and a slow computer's choosing ran into one such asking: 36 requests for 35. So
      // what is counted is what the choice asked: anything the page was not asking, word for
      // word, before it.
      const standing = new Set(asked.slice(0, asked_count))
      expect(standing).toContain(`GET ${origin}/api/status?session=${session}`)
      expect([...standing].filter((one) => !one.startsWith('GET '))).toEqual([])
      expect(asked.slice(asked_count).filter((one) => !standing.has(one))).toEqual([])
      await view_is(stage, summer)
      expect(hash()).toBe(before)
    })

    await step('the Mac steps to build and taps the sun; the iPad keeps winter', async () => {
      await views_open(stage)
      await stage.getByRole('button', { name: 'Next: Stage' }).click()
      await expect(shape(stage, 'crane')).toBeVisible()
      await expect(shape(ipad, 'crane')).toHaveCount(0)
      await views_close(stage)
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

    await step('the pill keeps its place beside the name; its list opens under it', async () => {
      await strip_open(ipad)
      const pill = async () => (await views_pill(ipad).boundingBox())!
      const name = (await ipad.locator('.title').boundingBox())!
      const rested = await pill()
      expect(rested.x).toBeCloseTo(name.x + name.width + 8, 0)
      expect([rested.y, rested.height]).toEqual([name.y, name.height])

      // Moving the canvas leaves the pill where it was. Opening the chat over it leaves the pill
      // as it was, beside the name: on an upright iPad the open row is too long for what the
      // chat leaves, so the name gives way and the pill moves up beside it.
      await ipad.mouse.move(...(await middle(ipad, 'house')))
      await ipad.mouse.wheel(140, 260)
      await at_rest(ipad, '.tl-shape[data-shape-id="shape:scene-house"]')
      expect(await pill()).toEqual(rested)
      await chat_open(ipad)
      const beside = await pill()
      const named = (await ipad.locator('.title').boundingBox())!
      expect([beside.y, beside.height]).toEqual([rested.y, rested.height])
      expect(beside.width).toBeCloseTo(rested.width, 0)
      expect(beside.x).toBeCloseTo(named.x + named.width + 8, 0)
      expect(beside.x).toBeLessThanOrEqual(rested.x)

      // The list stays on the canvas, clear of the chat.
      await views_open(ipad)
      const list = (await ipad.locator('.switch').boundingBox())!
      const canvas = (await ipad.locator('.surface').boundingBox())!
      expect(list.y).toBeGreaterThanOrEqual(rested.y + rested.height)
      expect(list.x).toBeGreaterThanOrEqual(canvas.x)
      expect(list.x + list.width).toBeLessThanOrEqual(canvas.x + canvas.width)
      await ipad.screenshot({ path: test.info().outputPath('list.png') })

      // On a screen too short for it, the list scrolls within its sheet and fades where more
      // waits, with no scroll bar: the bar ran into the sheet's round corners.
      const screen = ipad.viewportSize()!
      await ipad.setViewportSize({ width: screen.width, height: 260 })
      const window = ipad.locator('.switch__window')
      await expect(window).toHaveAttribute('data-after', 'true')
      expect(await window.evaluate((one) => getComputedStyle(one).scrollbarWidth)).toBe('none')
      await ipad.screenshot({ path: test.info().outputPath('list-short.png') })
      await ipad.setViewportSize(screen)

      // A press anywhere else puts it away.
      await ipad.mouse.click(canvas.x + 200, canvas.y + canvas.height - 120)
      await expect(views_pill(ipad)).toHaveAttribute('aria-expanded', 'false')
      await sketch_open(ipad)
      await fit_drawing(ipad)
      await view_is(ipad, summer)
    })

    await step('a long name gives way to the pill, which stays clear of Chat', async () => {
      const long = 'A very long board name for the quarterly product vision and strategy'
      command(native, 'session-rename', '--session', session, '--name', long)
      await expect(ipad.locator('.title__name')).toHaveText(long)

      for (const width of [375, 820]) {
        await ipad.setViewportSize({ width, height: 1180 })
        await strip_open(ipad)
        const name = (await ipad.locator('.title').boundingBox())!
        const pill = (await views_pill(ipad).boundingBox())!
        const corner = (await ipad.locator('.corner').boundingBox())!
        expect(name.x + name.width).toBeLessThanOrEqual(pill.x)
        expect(pill.x + pill.width).toBeLessThanOrEqual(corner.x)
        expect(pill.width).toBeGreaterThan(80)
      }
    })

    await step('the keyboard controls change only this screen', async () => {
      const before = hash()
      await ipad.setViewportSize({ width: 375, height: 800 })
      await views_open(ipad)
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
      await views_close(ipad)
      await ipad.setViewportSize(ipad_portrait)
      await view_is(ipad, summer)
      expect(hash()).toBe(before)
    })

    await step('the iPad moves the house, which every view shares', async () => {
      // Nothing is held since the board opened, so the Pencil takes hold of the house.
      await expect(ipad.getByRole('button', { name: 'Pen', exact: true })).toHaveAttribute(
        'aria-pressed',
        'false',
      )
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
      await views_open(ipad)
      await radio(ipad, 'WINTER').click()
      await view_is(ipad, winter)
      await radio(ipad, 'SUMMER').click()
      await views_close(ipad)
      await view_is(ipad, summer)
      expect(hash()).toBe(before)
      expect((await shapes(origin, session)).get('shape:scene-house')).toEqual(moved)
      const after = (await shape(ipad, 'house').boundingBox())!
      expect([after.x, after.y]).toEqual([placed.x, placed.y])
    })

    await step('the shared drawing has no bulk ownership actions', async () => {
      await strip_open(ipad)
      await ipad.getByRole('button', { name: 'Boards', exact: true }).click()
      const row = ipad.locator('li', { has: ipad.locator('[aria-current="page"]') })
      await row.getByRole('link').click({ button: 'right' })
      await expect(row.getByRole('menuitem', { name: 'Rename' })).toBeEnabled()
      await expect(
        row.getByRole('menuitem', { name: /clear|replace|revision|my ink/i }),
      ).toHaveCount(0)
      await ipad.keyboard.press('Escape')
    })

    await step('a reload shows the iPad the drawing at rest, with the edit', async () => {
      await ipad.reload()
      await fit_drawing(ipad)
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
    await fit_drawing(ipad)
    await at_rest(ipad, '.tl-shape[data-shape-id="shape:scene-house"]')
    await pen_take(ipad)
    await strip_open(ipad)
    const pill = views_pill(ipad)
    const ink = ipad.locator('.tl-shape[data-shape-type="draw"]')

    // The Pencil writes straight through the pill, and through its open list, which it puts away.
    // Its press lands on the canvas, so the row folds out of its way.
    await pen_drag(ipad, await hit_center(pill), { x: 24, y: 0 })
    await expect(ink).toHaveCount(1)
    await expect.poll(async () => (await ink.boundingBox())?.width ?? 0).toBeGreaterThan(20)
    await expect(strip_menu(ipad)).toBeVisible()
    await strip_open(ipad)
    await expect(pill).toHaveAttribute('aria-expanded', 'false')
    await views_open(ipad)
    await pen_drag(ipad, await hit_center(radio(ipad, 'WINTER')), { x: 0, y: 20 })
    await expect(pill).toHaveAttribute('aria-expanded', 'false')
    await view_is(ipad, summer)

    // The next finger down must hit the buttons on the first try, not re-enable them on lift.
    for (const button of [pill, radio(ipad, 'WINTER')]) {
      const finger = await hit_center(button)
      await ipad.touchscreen.tap(finger.x, finger.y)
    }

    await expect(radio(ipad, 'WINTER')).toHaveAttribute('aria-checked', 'true')
    await views_close(ipad)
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

// Hit-test a visible button for each physical press without issuing any input to find it.
async function hit_center(button: Locator) {
  const point = await button.evaluate((element) => {
    const box = element.getBoundingClientRect()
    const x = Math.round(box.left + box.width / 2)
    const y = Math.round(box.top + box.height / 2)
    return { x, y, hit: element.contains(document.elementFromPoint(x, y)) }
  })
  expect(point.hit, 'the button receives input at its center').toBe(true)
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
