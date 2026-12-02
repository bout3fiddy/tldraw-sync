// Use real pen input, a disposable linked room and its read-only stage. An SVG existing in
// the room isn't enough: it must paint inside the exposed part of the matching stage view.
import { devices, expect, test, type Page } from '@playwright/test'
import { record_plain } from '../src/shared/ink_points'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { TLDrawShape } from 'tldraw'
import { canvas_editor } from './canvas_editor'
import { read_scene } from './ink_contact_oracle'
import { pen, position, top } from './ink_contact_probe'
import { at_rest, board_menu, expect_framed } from './one_canvas'
import { ink_in, pixels_read } from './screen_pixels'
import {
  action_ms,
  chat_open,
  command,
  field,
  ipad_portrait,
  sketch_open,
  start_disposable,
  stroke,
} from './whiteboard_board'

test.use({ trace: 'off' })

async function choose(page: Page, season: 'SUMMER' | 'WINTER') {
  await board_menu(page, 'Drawing views…')
  const button = page.getByRole('radio', { name: season, exact: true })
  await button.click()
  await expect(button).toHaveAttribute('aria-checked', 'true')
  await page.getByRole('button', { name: 'Done' }).click()
}

async function strokes(url: string) {
  return (await read_scene(url)).filter((s): s is TLDrawShape => s.type === 'draw')
}

async function drawn(url: string, y: number, complete = true) {
  const at_tip = async () => (await strokes(url)).find((s) => Math.abs(s.y - y) < 1)
  await expect.poll(async () => (await at_tip())?.props.isComplete).toBe(complete)
  const shape = (await at_tip())!
  expect(shape.props.isPen).toBe(true)
  return shape
}

async function stage_paint(page: Page, shape: TLDrawShape) {

  // The wrapper starts at pen-down, but a path may extend left or up from there.
  const selector = `.surface .tl-shape[data-shape-id="${shape.id}"] path`
  const element = page.locator(selector)
  await expect(page.locator('.stage-preview')).toHaveCount(0)
  await expect_framed(element)
  await at_rest(page, selector)
  const box = (await element.boundingBox())!
  const area = { left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height }
  const pixels = ink_in(await pixels_read(page, action_ms), area, 150)
  expect(pixels.dark_width).toBeGreaterThan(box.width * 0.7)
  expect(pixels.dark_count).toBeGreaterThan(12)
}

// Freeze the stage with its ordinary hand, then align its page coordinates to the writer's
// so that a missing stroke cannot be mistaken for content outside the viewer's camera.
async function match_cameras(ipad: Page, stage: Page) {
  await stage.mouse.move(320, 420)
  await stage.mouse.down()
  await stage.mouse.move(370, 450, { steps: 4 })
  await stage.mouse.up()
  await expect(stage.getByRole('button', { name: 'Recenter board' })).toBeVisible()
  const writer = await canvas_editor(ipad)
  const viewer = await canvas_editor(stage)

  try {
    const camera = await writer.evaluate((e) => {
      const { x, y, z } = e.getCamera()
      return { x, y, z }
    })
    expect(
      await viewer.evaluate((e, camera) => {
        e.stopCameraAnimation().setCamera(camera)
        return { ...e.pageToScreen({ x: 420, y: 960 }), read_only: e.getIsReadonly() }
      }, camera),
    ).toMatchObject({ x: 420, y: 960, read_only: true })
  } finally {
    await Promise.all([writer.dispose(), viewer.dispose()])
  }
}

// Move beyond the original divider into the newly exposed paper. Check pixels on the stage
// before lifting the pen: a renderer that waits for pen-up would fail here.
async function live_ink(ipad: Page, stage: Page, scene: string) {
  const cdp = await ipad.context().newCDPSession(ipad)
  const last = 56

  try {
    for (let i = 0; i <= last; i++) await pen(cdp, 0, i)

    const pending = await drawn(scene, top(0), false)
    await stage_paint(stage, pending)
    const painted = stage.locator(`[data-shape-id="${pending.id}"] path`)
    expect((await painted.boundingBox())!.width).toBeGreaterThan(position(last).x - pending.x - 4)
    await pen(cdp, 0, last, true)
  } finally {
    await cdp.detach()
  }

  const mark = await drawn(scene, top(0))
  expect(mark.x).toBe(position(0).x)
  const tail = mark.props.segments.at(-1)!.points.at(-1)!
  expect(mark.x + tail.x).toBe(position(last).x)
  return mark
}

async function write_beside_chat(ipad: Page, stage: Page, scene: string, interactive: boolean) {
  await chat_open(ipad)
  const edge = ipad.getByRole('separator', { name: 'Chat width' })
  await edge.press('Home')
  await expect(edge).toHaveAttribute('aria-valuenow', '320')
  const drawer = ipad.getByRole('complementary', { name: 'Chat' })
  const right = (await drawer.boundingBox())!.x
  await match_cameras(ipad, stage)
  const draft = 'Keep this thought'
  await field(ipad).fill(draft)
  await expect(field(ipad)).toBeFocused()
  const mark = await live_ink(ipad, stage, scene)
  expect(mark.meta.view).toEqual(
    interactive
      ? {
          visible_when: [
            { control: 'season', values: ['winter'] },
            { control: 'stage', values: ['plan'] },
            { control: 'labels', values: ['off'] },
          ],
        }
      : undefined,
  )
  await stage_paint(stage, mark)
  await expect(field(ipad)).toBeFocused()
  await ipad.keyboard.type(' here')
  await expect(field(ipad)).toHaveValue(draft + ' here')

  // A press inside chat is never a drawing start. A captured stroke starting beside it
  // should stop at the divider, not silently record points underneath the drawer.
  await stroke(ipad, { x: right + 72, y: 700 }, { x: 8, y: 8 })
  await stroke(ipad, { x: right - 36, y: 1050 }, { x: 24, y: 10 })
  const crossing = await drawn(scene, 1050)
  const xs = crossing.props.segments.flatMap((s) => s.points.map((p) => crossing.x + p.x))
  expect(Math.max(...xs)).toBeGreaterThanOrEqual(right - 12)
  expect(Math.max(...xs)).toBeLessThan(right)
  expect(await strokes(scene)).toHaveLength(3)
  return mark
}

async function other_view(ipad: Page, stage: Page, scene: string) {
  await choose(stage, 'SUMMER')
  const x = 4
  const y = 900
  const area = { left: x - 2, top: y - 2, right: x + 60, bottom: y + 40 }
  const ink = async () => ink_in(await pixels_read(stage, action_ms), area, 150).dark_count
  const before = await ink()
  await stroke(ipad, { x, y }, { x: 18, y: 10 })
  const hidden = await drawn(scene, y)
  const editor = await canvas_editor(stage)

  try {
    await expect
      .poll(async () => record_plain(await editor.evaluate((e, id) => e.store.get(id), hidden.id)))
      .toEqual(hidden)
  } finally {
    await editor.dispose()
  }

  await expect(stage.locator(`[data-shape-id="${hidden.id}"]`)).toHaveCount(0)
  expect(await ink()).toBe(before)
  await choose(stage, 'WINTER')
  await stage_paint(stage, hidden)
  expect(await ink()).toBeGreaterThan(before + 12)
}

for (const interactive of [true, false]) {
  const sheet = interactive ? 'tabs' : 'plain'
  test(`Pencil ink beside a focused chat reaches the stage: ${sheet}`, async ({
    browser,
    page: stage,
  }) => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-ink-'))
    const root = path.join(parent, 'board')
    const ipad = await browser.newPage({ ...devices['iPad (gen 7)'], viewport: ipad_portrait })

    try {
      const fixture = interactive ? 'seasons' : 'contact-blank'
      const made = spawnSync('bun', ['tests/fixtures/native_views.ts', root, fixture], {
        encoding: 'utf8',
        timeout: 10_000,
      })
      expect(made.status, made.stderr).toBe(0)
      await start_disposable(root)
      const { session } = JSON.parse(made.stdout)
      const url = command(root, 'status', '--session', session).stage_url
      const scene = `${new URL(url).origin}/api/drawing.json?session=${session}`
      await stage.setViewportSize({ width: 1440, height: ipad_portrait.height })
      await Promise.all([ipad.goto(`${url}/draw`), stage.goto(url)])
      await expect(ipad.getByRole('button', { name: 'Pen', exact: true })).toBeVisible()

      if (interactive) {
        await choose(ipad, 'WINTER')
        await choose(stage, 'WINTER')
      }

      await stroke(ipad, { x: 160, y: 780 }, { x: 18, y: 12 })
      await stage_paint(stage, await drawn(scene, 780))
      await chat_open(stage)
      const mark = await write_beside_chat(ipad, stage, scene, interactive)

      if (interactive) await other_view(ipad, stage, scene)

      // Return to the stage's own fit. Even far from the cards, the stroke is still on screen.
      await stage.getByRole('button', { name: 'Recenter board' }).click()
      await stage_paint(stage, mark)
      await sketch_open(ipad)
      await chat_open(ipad)
      await expect(field(ipad)).toHaveValue('Keep this thought here')
    } finally {
      await ipad.close()

      if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

      fs.rmSync(parent, { recursive: true, force: true })
    }
  })
}
