// A board with many views opens on the one it shows, and the others follow it in. The dense
// sheet holds 342 scenes of eight shapes; its view at rest shows half of each. Opening it
// writes nothing to the board, the other views are all there the moment one is chosen, and a
// stroke drawn while they are still arriving lies above every one of them.

import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { board_menu } from './one_canvas'
import { command, ipad_landscape, start_disposable, stroke } from './whiteboard_board'

const scenes = 342

test.use({ trace: 'off', viewport: ipad_landscape, hasTouch: true })

type Shape = { id: string; type: string; parentId: string; index: string }

type Run = (origin: string, session: string, shapes: () => Promise<Shape[]>) => Promise<void>

async function dense(run: Run) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'staged-open-'))
  const root = path.join(parent, 'board')
  const made = execFileSync('bun', ['tests/fixtures/native_views.ts', root, '--dense'])
  const { session } = JSON.parse(String(made)) as { session: string }

  try {
    await start_disposable(root)
    const { origin } = new URL(command(root, 'status', '--session', session).stage_url)
    const shapes = async () => {
      const response = await fetch(`${origin}/api/drawing.json?session=${session}`)
      expect(response.ok).toBe(true)
      return (await response.json()) as Shape[]
    }
    await run(origin, session, shapes)
  } finally {
    if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

    fs.rmSync(parent, { recursive: true, force: true })
  }
}

// The sheet is far wider than the screen, so its views are chosen from the board's menu.
async function winter(page: Page) {
  await board_menu(page, 'Drawing views…')
  await page.getByRole('radio', { name: /^winter$/i }).click()
  await page.getByRole('button', { name: 'Done' }).click()
}

const surface = (page: Page) => page.getByRole('region', { name: 'Canvas' })
const snow = (page: Page) => page.locator('[data-shape-id^="shape:scene-snow"]')

// Holds the turns the page gives to arriving batches until released, so a journey can act
// while views are still on their way. A batch's turn is a zero timeout set from a frame.
function batches_held() {
  const frame = window.requestAnimationFrame.bind(window)
  const timeout = window.setTimeout.bind(window)
  const held: (() => void)[] = []
  let in_frame = false
  let holding = true
  window.requestAnimationFrame = (run) =>
    frame((time) => {
      in_frame = true

      try {
        run(time)
      } finally {
        in_frame = false
      }
    })
  const set = (run: TimerHandler, ms?: number, ...rest: unknown[]) => {
    if (!holding || !in_frame || ms || typeof run !== 'function') return timeout(run, ms, ...rest)

    held.push(run as () => void)
    return 0
  }
  Object.assign(window, {
    setTimeout: set,
    stagedHeld: () => held.length,
    stagedRelease: () => {
      holding = false
      held.splice(0).forEach((run) => timeout(run, 0))
    },
  })
}

const held = (page: Page) => page.evaluate(() => (window as any).stagedHeld() as number)
const release = (page: Page) => page.evaluate(() => (window as any).stagedRelease())

test.setTimeout(60_000)

test('a dense board opens on its view, takes the rest in, and writes nothing', async ({ page }) => {
  await dense(async (origin, session, shapes) => {
    const before = JSON.stringify(await shapes())
    await page.addInitScript(batches_held)
    await page.goto(`${origin}/s/${session}/draw`)
    await expect(page.getByRole('button', { name: 'Pen', exact: true })).toBeVisible()

    // The board is drawn on its view at rest, and says the rest is still arriving.
    await expect(page.locator('[data-shape-id^="shape:scene-house"]')).toHaveCount(scenes)
    await expect(surface(page)).toHaveAttribute('aria-busy', 'true')
    await expect.poll(() => held(page)).toBeGreaterThan(0)
    expect(await snow(page).count()).toBeLessThan(scenes)
    await release(page)
    await expect(surface(page)).toHaveAttribute('aria-busy', 'false')
    await winter(page)
    await expect(snow(page)).toHaveCount(scenes)
    expect(JSON.stringify(await shapes())).toBe(before)
  })
})

test('a stroke drawn while the rest arrives lies above every shape of every view', async ({
  page,
}) => {
  await dense(async (origin, session, shapes) => {
    const before = await shapes()
    await page.addInitScript(batches_held)
    await page.goto(`${origin}/s/${session}/draw`)
    await expect(page.getByRole('button', { name: 'Pen', exact: true })).toBeVisible()
    await expect.poll(() => held(page)).toBeGreaterThan(0)
    await stroke(page, { x: 520, y: 420 }, { x: 24, y: 12 })
    await expect.poll(async () => (await shapes()).length).toBe(before.length + 1)
    await expect(surface(page)).toHaveAttribute('aria-busy', 'true')
    await release(page)
    await expect(surface(page)).toHaveAttribute('aria-busy', 'false')
    await expect.poll(async () => (await shapes()).length).toBe(before.length + 1)
    const after = await shapes()
    const drawn = after.filter((shape) => shape.type === 'draw')
    expect(drawn).toHaveLength(1)
    const on_page = after.filter((shape) => shape.parentId === drawn[0]!.parentId)
    const top = on_page
      .map((shape) => shape.index)
      .sort()
      .at(-1)
    expect(drawn[0]!.index).toBe(top!)

    // Everything else is as it was: the page drew one stroke and changed nothing besides.
    const rest = after.filter((shape) => shape.type !== 'draw')
    expect(JSON.stringify(rest)).toBe(JSON.stringify(before))
    await winter(page)
    await expect(snow(page)).toHaveCount(scenes)
  })
})
