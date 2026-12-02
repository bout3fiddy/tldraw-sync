import { expect, test, type Page } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Editor } from 'tldraw'
import { board_menu } from './one_canvas'
import {
  attach_shapes,
  chat_open,
  command,
  ipad_portrait,
  selection_button,
  sketch_open,
  start_disposable,
  stroke,
} from './whiteboard_board'

test.use({ viewport: ipad_portrait, hasTouch: true, deviceScaleFactor: 2 })

// Read the mounted editor, not a test-only selection or a production window global.
async function state(page: Page) {
  return page.locator('.surface .tl-canvas').evaluate((canvas) => {
    type Fiber = { return: Fiber | null; memoizedProps?: { value?: Editor } }
    const key = Object.keys(canvas).find((key) => key.startsWith('__reactFiber$'))
    let node = key && (Reflect.get(canvas, key) as Fiber)

    for (let i = 0; node && i < 100; i++, node = node.return) {
      const editor = node.memoizedProps?.value

      if (typeof editor?.getSelectedShapeIds !== 'function') continue

      const { x, y, z } = editor.getCamera()
      return {
        ids: editor.getSelectedShapeIds(),
        hovered: editor.getHoveredShapeId(),
        camera: { x, y, z },
        pinching: editor.inputs.isPinching,
        shapes: editor.getCurrentPageShapeIds().size,
      }
    }

    throw Error('Expected a mounted canvas editor.')
  })
}

async function navigate(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  const before = await state(page)

  try {
    const points = (dx: number, spread: number) => [
      { x: 260 + dx - spread, y: 1020, id: 1 },
      { x: 440 + dx + spread, y: 1020, id: 2 },
    ]
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: points(0, 0) })

    for (const [dx, spread] of [
      [25, 0],
      [50, 0],
      [50, 35],
      [50, 55],
    ] as const) {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: points(dx, spread),
      })
    }

    await expect.poll(async () => (await state(page)).pinching).toBe(true)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await expect.poll(async () => (await state(page)).pinching).toBe(false)
    const after = await state(page)
    expect(after.camera.x).not.toBe(before.camera.x)
    expect(after.camera.z).toBeGreaterThan(before.camera.z)
  } finally {
    await cdp.detach()
  }
}

// The canvas paints a selection's outline on its own layer over the drawing. How much of that
// layer is painted: none of it with nothing selected.
function outline_painted(page: Page): Promise<number> {
  return page.locator('canvas.tl-canvas-overlays').evaluate((canvas: HTMLCanvasElement) => {
    const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
    let painted = 0

    for (let i = 3; i < data.length; i += 4) if (data[i]! > 0) painted += 1

    return painted
  })
}

const dot = { x: 0, y: 0 }
const from = { x: 300, y: 1030 }
const blank = { x: 620, y: 1120 }

for (const sheet of ['ink-plain', 'ink-tabs']) {
  test(`a Pencil dismissal survives two-finger navigation on ${sheet}`, async ({ page }) => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pencil-selection-'))
    const root = path.join(parent, 'board')

    try {
      const made = spawnSync(
        process.env.BUN ?? 'bun',
        ['tests/fixtures/native_views.ts', root, sheet],
        {
          encoding: 'utf8',
          timeout: 10_000,
        },
      )
      expect(made.status, made.stderr).toBe(0)
      const { session } = JSON.parse(made.stdout)
      await start_disposable(root)
      const { origin } = new URL(command(root, 'status', '--session', session).stage_url)
      await page.goto(`${origin}/s/${session}/draw`)
      const pen = page.getByRole('button', { name: 'Pen', exact: true })
      await expect(pen).toHaveAttribute('aria-pressed', 'true')

      if (sheet === 'ink-tabs') {
        await board_menu(page, 'Drawing views…')
        await page.getByRole('radio', { name: 'Load', exact: true }).tap()
        await page.getByRole('button', { name: 'Done' }).tap()
      }

      const before = await state(page)
      await stroke(page, from, { x: 14, y: 6 })
      expect((await state(page)).shapes).toBe(before.shapes + 1)
      await pen.tap()
      await stroke(page, from, dot)
      const selected = (await state(page)).ids
      expect(selected).toHaveLength(1)
      await expect.poll(() => outline_painted(page)).toBeGreaterThan(0)

      const artwork = page.locator(`.tl-shape[data-shape-id="${selected[0]}"] path`).first()
      const geometry = await artwork.getAttribute('d')
      expect(geometry).toBeTruthy()

      // Moving the camera without a dismissal must keep a deliberate selection.
      await navigate(page)
      expect((await state(page)).ids).toEqual(selected)
      await expect.poll(() => outline_painted(page)).toBeGreaterThan(0)

      if (sheet === 'ink-tabs') {
        await chat_open(page)
        await attach_shapes(page)
        await sketch_open(page)
        await pen.tap()
        expect((await state(page)).ids).toEqual(selected)

        // A stroke, even starting on blank space with a selection, still belongs to the pen.
        await stroke(page, blank, { x: 10, y: -8 })
        expect((await state(page)).shapes).toBe(before.shapes + 2)
        await page.getByRole('button', { name: 'Undo', exact: true }).tap()
        expect((await state(page)).ids).toEqual(selected)

        // A lost release is not a dismissal. The next tip starts its own blank tap.
        await page.evaluate(() => {
          window.addEventListener('pointerup', (event) => event.stopPropagation(), {
            capture: true,
            once: true,
          })
        })
        await stroke(page, { x: blank.x - 80, y: blank.y }, dot)
        expect((await state(page)).ids).toEqual(selected)
      }

      await stroke(page, blank, dot)
      expect(await state(page)).toMatchObject({ ids: [], hovered: null, shapes: before.shapes + 1 })
      await expect.poll(() => outline_painted(page)).toBe(0)
      await navigate(page)
      expect((await state(page)).ids).toEqual([])
      await expect.poll(() => outline_painted(page)).toBe(0)
      await expect(artwork).toHaveAttribute('d', geometry!)
      const undo = page.getByRole('button', { name: 'Undo', exact: true })
      await undo.tap()
      expect((await state(page)).shapes).toBe(before.shapes)

      if (sheet === 'ink-tabs') {
        await stroke(page, blank, dot)
        expect((await state(page)).shapes).toBe(before.shapes + 1)
        await chat_open(page)
        await expect(selection_button(page)).toHaveAccessibleName(/^Inspect attachment/)
      }
    } finally {
      if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

      fs.rmSync(parent, { recursive: true, force: true })
    }
  })
}
