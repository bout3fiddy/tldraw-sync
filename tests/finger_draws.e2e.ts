// A board on a touch screen that has never met a Pencil takes a finger as the pen: with the pen
// held one finger draws, and is told once that two move the board. With nothing held one finger
// moves the board; held still first, it picks up what is under it and moves it, or chooses what
// it is dragged across; a tap on the empty board lets go. The first Pencil makes it the pen, and
// the device keeps that: after a reload a finger beside the pen draws nothing.

import { expect, test, type Page } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { canvas_editor } from './canvas_editor'
import { command, ipad_portrait, soon, start_disposable, stroke } from './whiteboard_board'

test.use({ viewport: ipad_portrait, hasTouch: true, deviceScaleFactor: 2 })

type Point = { x: number; y: number }

// One finger down at `from`, held `held_ms`, then drawn in eight steps to `to`, and lifted.
async function finger_drag(page: Page, from: Point, to: Point, held_ms = 0) {
  const cdp = await page.context().newCDPSession(page)
  const send = (type: string, touchPoints: object[]) =>
    soon(cdp.send('Input.dispatchTouchEvent', { type, touchPoints } as never))

  try {
    await send('touchStart', [{ ...from, id: 1 }])

    if (held_ms > 0) await page.waitForTimeout(held_ms)

    for (let step = 1; step <= 8; step += 1) {
      const x = from.x + ((to.x - from.x) * step) / 8
      const y = from.y + ((to.y - from.y) * step) / 8
      await send('touchMove', [{ x, y, id: 1 }])
    }

    // Still a moment before the lift, so the board stops where the finger left it.
    await page.waitForTimeout(120)
    await send('touchEnd', [])
  } finally {
    await cdp.detach()
  }
}

const finger_tap = (page: Page, at: Point) => finger_drag(page, at, at)

async function board(page: Page) {
  const editor = await canvas_editor(page)
  return editor.evaluate((e) => ({
    pen_mode: e.getInstanceState().isPenMode,
    camera: e.getCamera(),
    chosen: e.getSelectedShapeIds() as string[],
    strokes: e
      .getCurrentPageShapes()
      .filter((shape) => shape.type === 'draw')
      .map((shape) => ({ id: shape.id as string, x: shape.x, y: shape.y })),
  }))
}

test('a finger is the pen until a Pencil touches the board, and the device keeps that', async ({
  page,
}) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'finger-draws-'))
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

    // The board opens with nothing held: one finger moves it and draws nothing. With the pen
    // held from the start, the person's phone scribbled where they had meant to move the board.
    await expect(pen).toHaveAttribute('aria-pressed', 'false')
    const opened = await board(page)
    expect(opened.pen_mode).toBe(false)
    await finger_drag(page, { x: 600, y: 900 }, { x: 500, y: 800 })
    await expect.poll(async () => (await board(page)).camera).not.toEqual(opened.camera)
    expect((await board(page)).strokes).toEqual(opened.strokes)

    // And back, so the board below lies where the rest expects it.
    await finger_drag(page, { x: 500, y: 800 }, { x: 600, y: 900 })
    await expect.poll(async () => (await board(page)).camera).toEqual(opened.camera)
    const before = await board(page)
    expect(before.strokes).toEqual(opened.strokes)

    // The pen held: one finger draws, and is told once how the board goes.
    await pen.tap()
    await expect(pen).toHaveAttribute('aria-pressed', 'true')
    await finger_drag(page, { x: 300, y: 600 }, { x: 420, y: 660 })
    const line = before.strokes.length
    await expect.poll(async () => (await board(page)).strokes.length).toBe(line + 1)
    const told = page.getByRole('status').filter({ hasText: 'Draw with one finger.' })
    await expect(told).toHaveText('Draw with one finger. Two fingers move the board.')

    // Nothing held: one finger moves the board and draws nothing.
    await pen.tap()
    await expect(pen).toHaveAttribute('aria-pressed', 'false')
    const drawn = await board(page)
    await finger_drag(page, { x: 600, y: 900 }, { x: 500, y: 800 })
    const moved = await board(page)
    expect(moved.strokes).toEqual(drawn.strokes)
    expect(moved.chosen).toEqual([])
    const z = drawn.camera.z
    expect(moved.camera.x - drawn.camera.x).toBeCloseTo(-100 / z, 0)
    expect(moved.camera.y - drawn.camera.y).toBeCloseTo(-100 / z, 0)

    // Held still on the stroke first, the finger picks it up and moves it, the board kept still.
    const stroke_at = { x: 360 - 100, y: 630 - 100 }
    await finger_drag(page, stroke_at, { x: stroke_at.x + 120, y: stroke_at.y }, 450)
    const carried = await board(page)
    expect(carried.camera).toEqual(moved.camera)
    expect(carried.chosen).toEqual([moved.strokes[line]!.id])
    expect(carried.strokes[line]!.x - moved.strokes[line]!.x).toBeCloseTo(120 / z, -1)

    // A tap on the empty board lets go.
    await finger_tap(page, { x: 600, y: 1000 })
    await expect.poll(async () => (await board(page)).chosen).toEqual([])

    // Held still on the empty board, the finger chooses what it is dragged across.
    const across = { x: stroke_at.x + 120, y: stroke_at.y }
    const corner = (by: number) => ({ x: across.x + by * 120, y: across.y + by * 90 })
    await finger_drag(page, corner(-1), corner(1), 450)
    const brushed = await board(page)
    expect(brushed.chosen).toContain(moved.strokes[line]!.id)
    expect(brushed.camera).toEqual(moved.camera)
    expect(brushed.strokes).toEqual(carried.strokes)
    await finger_tap(page, { x: 600, y: 1000 })
    await expect.poll(async () => (await board(page)).chosen).toEqual([])

    // The first Pencil makes it the pen, and the device keeps that.
    await pen.tap()
    await expect(pen).toHaveAttribute('aria-pressed', 'true')
    await stroke(page, { x: 300, y: 300 }, { x: 30, y: 10 })
    await expect.poll(async () => (await board(page)).pen_mode).toBe(true)
    await page.reload()
    await expect(pen).toHaveAttribute('aria-pressed', 'false')
    await pen.tap()
    await expect(pen).toHaveAttribute('aria-pressed', 'true')
    const kept = await board(page)
    expect(kept.pen_mode).toBe(true)
    await finger_drag(page, { x: 300, y: 900 }, { x: 420, y: 960 })
    await page.waitForTimeout(300)
    expect((await board(page)).strokes).toEqual(kept.strokes)
  } finally {
    if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

    fs.rmSync(parent, { recursive: true, force: true })
  }
})
