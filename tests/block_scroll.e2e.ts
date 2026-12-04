// A long range of a file is seen through a window: so many lines at a time, on a card as
// tall as those lines. One finger on the block scrolls its lines and the canvas stays put;
// the Pencil still draws across it; two fingers still move the canvas; the wheel over it on
// the Mac scrolls it, and at its end the canvas again. Where a window is belongs to each
// screen: the board keeps every line and never hears of a scroll.

import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { canvas_editor } from './canvas_editor'
import { board_linked, stroke } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

type Held = { id: string; type: string; meta: unknown; props: { richText: unknown } }
type Point = { x: number; y: number }

async function held(origin: string, session: string): Promise<Held[]> {
  return (await fetch(`${origin}/api/drawing.json?session=${session}`)).json()
}

const title = (page: Page) => page.locator('.board-block__window').locator('..').locator(
  '.board-block__title',
)
const shown = (page: Page) => page.locator('.board-block__window')

// One finger, or two a hand's width apart, down at `from` and dragged by `by` in steps.
async function finger_drag(page: Page, from: Point, by: Point, fingers = 1) {
  const cdp = await page.context().newCDPSession(page)
  const at = (step: number) =>
    Array.from({ length: fingers }, (_, finger) => ({
      x: from.x + finger * 90 + (by.x * step) / 8,
      y: from.y + (by.y * step) / 8,
      id: finger + 1,
    }))

  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) })

    for (let step = 1; step <= 8; step += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(step) })
    }

    // Held still before it lifts, so the lines stay where the finger left them.
    await page.waitForTimeout(140)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })

    // The canvas ends a pinch on its next frame, and takes no Pencil until it has.
    await page.waitForTimeout(120)
  } finally {
    await cdp.detach()
  }
}

// What the canvas makes of the windowed block: its box on the screen, how tall one line is
// there, and where the camera is.
async function seen(page: Page) {
  const editor = await canvas_editor(page)
  return editor.evaluate((editor) => {
    const shapes = editor.getCurrentPageShapes()
    const shape = shapes.find((s) => (s.meta.block as { rows?: number } | undefined)?.rows)!
    const bounds = editor.getShapePageBounds(shape)!
    const corner = editor.pageToViewport(bounds.point)
    const frame = editor.getContainer().getBoundingClientRect()
    const zoom = editor.getZoomLevel()
    const { x, y, z } = editor.getCamera()
    const rows = (shape.meta.block as { rows: number }).rows
    return {
      left: frame.left + corner.x,
      top: frame.top + corner.y,
      width: bounds.w * zoom,
      height: bounds.h * zoom,
      line: (bounds.h * zoom) / rows,
      camera: [x, y, z].map((value) => Math.round(value * 100) / 100).join(' '),
      draws: shapes.filter((s) => s.type === 'draw').length,
    }
  })
}

// How far the painted line `number` lies from where the canvas's box says that row is, when
// it is row `row` of the window, and the same for its number in the gutter.
async function row_off(page: Page, number: number, row: number): Promise<number> {
  const box = await seen(page)
  return shown(page).evaluate(
    (element, { number, row, box }) => {
      const lines = [...element.querySelectorAll('.board-block__paint > p')]
      const line = lines.find((p) => p.textContent?.includes(`line_${number} `))
      const numbers = element.querySelector('.board-block__numbers')!
      const first = Number(numbers.textContent!.split('\n')[0])
      const range = document.createRange()
      range.setStart(numbers.firstChild!, 0)
      range.setEnd(numbers.firstChild!, 1)
      const numbers_top = range.getBoundingClientRect().top + (number - first) * box.line

      if (line === undefined) return Infinity

      const top = box.top + row * box.line
      const painted = line.getBoundingClientRect()
      const glyphs = numbers_top + (painted.height - range.getBoundingClientRect().height) / 2
      return Math.max(
        Math.abs(painted.top - top),
        Math.abs(painted.height - box.line),
        Math.abs(painted.left - box.left),
        Math.abs(glyphs - top),
      )
    },
    { number, row, box },
  )
}

const source = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    index % 9 === 4 ? '' : `export const line_${index + 1} = tally(names, ${index}) // row`,
  ).join('\n')

const few_lines = ['// Few enough lines to be shown whole.', 'export const few = 12', '', 'few']
const short = few_lines.join('\n')

// The windowed block at its own size, its corner at one place on the screen, clear of the
// tools and with room under it.
async function settled(page: Page) {
  const editor = await canvas_editor(page)
  await editor.evaluate((editor) => {
    const shapes = editor.getCurrentPageShapes()
    const shape = shapes.find((s) => (s.meta.block as { rows?: number } | undefined)?.rows)!
    const { x, y } = editor.getShapePageBounds(shape)!
    editor.setCamera({ x: 260 - x, y: 380 - y, z: 1 }, { immediate: true })
  })
  await page.evaluate(() => document.fonts.ready)
}

test('a long block is seen through a window that a finger and the wheel scroll', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, stage, bound, root, session, origin }) => {
    const brief = path.join(root, 'few.ts')
    const long = path.join(root, 'long.ts')
    fs.writeFileSync(brief, short)
    fs.writeFileSync(long, source(60))
    expect(bound('show', '--file', brief)).toMatchObject({ code: 'block_shown', rows: null })
    const block = bound('show', '--file', long)
    expect(block).toMatchObject({ code: 'block_shown', first: 1, last: 60, rows: 24 })

    for (const page of [ipad, stage]) {
      await expect(page.locator('.board-block')).toHaveCount(2)
      await expect(shown(page)).toHaveCount(1)
      await settled(page)
      await expect(title(page)).toHaveText('long.ts · 1–24 of 60')
      await expect(shown(page)).toHaveAttribute('aria-label', 'long.ts · 1–24 of 60')
      await expect(shown(page)).toHaveAttribute('data-above', 'false')
      await expect(shown(page)).toHaveAttribute('data-below', 'true')

      // The canvas takes the block to be as tall as its window, not as its sixty lines, and
      // the card is painted on that box.
      const box = await seen(page)
      expect(box.line).toBeCloseTo(18 * 1.35 * 0.75, 0)
      expect(box.height).toBeCloseTo(24 * box.line, 5)
      const face = await shown(page).locator('..').boundingBox()
      expect(Math.abs(face!.height - box.height)).toBeLessThan(1)
      expect(Math.abs(face!.y - box.top)).toBeLessThan(1)
      await expect.poll(() => row_off(page, 1, 0)).toBeLessThan(0.75)
      await expect.poll(() => row_off(page, 24, 23)).toBeLessThan(0.75)

      // Only the lines in and near the window are painted, and the canvas lays out none of
      // its own under them.
      expect(await shown(page).locator('.board-block__paint > p').count()).toBeLessThan(62)
      await expect(page.locator('.board-block__stock')).toHaveCount(1)

      // A block that fits is as it always was: all its lines, and the canvas's own beneath.
      const whole = page.locator('.board-block').filter({ hasText: 'few.ts · 1–4' })
      await expect(whole.locator('.board-block__window')).toHaveCount(0)
      await expect(whole.locator('.board-block__paint > p')).toHaveCount(4)
      await expect(whole.locator('.board-block__numbers')).toHaveText('1\n2\n3\n4')
    }

    await ipad.screenshot({ path: test.info().outputPath('pad_top.png') })

    // One finger dragged up the block scrolls its lines by as far as it went, and the
    // canvas stays where it was.
    const before = await seen(ipad)
    const middle = { x: before.left + before.width / 2, y: before.top + before.height / 2 }
    await finger_drag(ipad, middle, { x: 0, y: -10 * before.line })
    await expect(title(ipad)).toHaveText('long.ts · 11–34 of 60')
    await expect(shown(ipad)).toHaveAttribute('data-above', 'true')
    await expect.poll(() => row_off(ipad, 11, 0)).toBeLessThan(0.75)
    await expect.poll(() => row_off(ipad, 34, 23)).toBeLessThan(0.75)
    expect((await seen(ipad)).camera).toBe(before.camera)
    await ipad.screenshot({ path: test.info().outputPath('pad_middle.png') })

    // The other screen's window is its own.
    await expect(title(stage)).toHaveText('long.ts · 1–24 of 60')

    // A finger off the block scrolls nothing. Beside the Pencil one finger does not move the
    // canvas either, as before; two fingers do, off the block and over it.
    const off = { x: middle.x, y: before.top + before.height + 160 }
    expect(off.y).toBeLessThan(1100)
    await finger_drag(ipad, off, { x: 0, y: -120 })
    expect((await seen(ipad)).camera).toBe(before.camera)
    await finger_drag(ipad, { ...off, x: off.x - 45 }, { x: 0, y: -120 }, 2)
    await expect.poll(async () => (await seen(ipad)).camera).not.toBe(before.camera)
    const panned = await seen(ipad)
    await finger_drag(ipad, { x: middle.x - 45, y: panned.top + 200 }, { x: 0, y: 120 }, 2)
    await expect.poll(async () => (await seen(ipad)).camera).not.toBe(panned.camera)
    const back = await seen(ipad)
    await expect(title(ipad)).toHaveText('long.ts · 11–34 of 60')

    // The Pencil draws across the block, and scrolls nothing.
    expect(back.draws).toBe(0)
    await stroke(ipad, { x: back.left + 40, y: back.top + 80 }, { x: 60, y: 50 })
    await expect.poll(async () => (await seen(ipad)).draws).toBe(1)
    await expect(title(ipad)).toHaveText('long.ts · 11–34 of 60')
    expect((await seen(ipad)).camera).toBe(back.camera)

    // A finger beside the Pencil is the hand that holds it: for a moment it moves nothing.
    await finger_drag(ipad, { x: middle.x, y: back.top + 200 }, { x: 0, y: -100 })
    await expect(title(ipad)).toHaveText('long.ts · 11–34 of 60')
    await ipad.waitForTimeout(1600)

    // The window stops at the last line, however far the finger goes, and at the first.
    const hold = { x: middle.x, y: back.top + back.height - 30 }
    await finger_drag(ipad, hold, { x: 0, y: -400 })
    await finger_drag(ipad, hold, { x: 0, y: -400 })
    await expect(title(ipad)).toHaveText('long.ts · 37–60 of 60')
    await expect(shown(ipad)).toHaveAttribute('data-below', 'false')
    await expect.poll(() => row_off(ipad, 60, 23)).toBeLessThan(0.75)
    await finger_drag(ipad, hold, { x: 0, y: -400 })
    await expect(title(ipad)).toHaveText('long.ts · 37–60 of 60')
    expect((await seen(ipad)).camera).toBe(back.camera)
    await ipad.screenshot({ path: test.info().outputPath('pad_end.png') })
    await finger_drag(ipad, { ...hold, y: back.top + 30 }, { x: 0, y: 2000 })
    await expect(title(ipad)).toHaveText('long.ts · 1–24 of 60')

    // Being edited, the block is all its lines and the canvas's own words again; after, it is
    // its window once more.
    const pad = await canvas_editor(ipad)
    await finger_drag(ipad, hold, { x: 0, y: -5 * back.line })
    await expect(title(ipad)).toHaveText('long.ts · 6–29 of 60')
    await pad.evaluate((editor, id) => {
      editor.setCurrentTool('select')
      editor.setEditingShape(id as Parameters<typeof editor.setEditingShape>[0])
    }, block.shape as string)
    await expect(shown(ipad)).toHaveCount(0)
    await expect(ipad.locator('.board-block__stock')).toHaveCount(2)
    await expect(ipad.locator('.board-block__title').nth(1)).toHaveText('long.ts · 1–60')
    await pad.evaluate((editor) => {
      editor.setEditingShape(null)
      editor.setCurrentTool('draw')
    })
    await expect(title(ipad)).toHaveText('long.ts · 6–29 of 60')
    await expect(ipad.locator('.board-block__stock')).toHaveCount(1)

    await stage_scrolls(stage)
    await stage.screenshot({ path: test.info().outputPath('stage_end.png') })

    // The board keeps every line as plain text, and no scroll was ever written to it.
    const kept = (await held(origin, session)).find((shape) => shape.id === block.shape)!
    expect(kept.meta).toEqual({ block: { language: 'ts', label: 'long.ts', first: 1, rows: 24 } })
    const paragraphs = (kept.props.richText as { content: { type: string }[] }).content
    expect(paragraphs.map((paragraph) => paragraph.type)).toEqual(Array(60).fill('paragraph'))
    expect(JSON.stringify(kept)).not.toContain('"marks"')

    // The picture an agent fetches shows the window from its first line, on the bounds the
    // canvas has for it: as tall as the board's shapes, not as sixty lines.
    const png = await fetch(`${origin}/api/drawing.png?session=${session}`)
    expect(png.status).toBe(200)
    const bytes = Buffer.from(await png.arrayBuffer())
    fs.writeFileSync(test.info().outputPath('drawing.png'), bytes)
    const pictured = { w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20) }
    const page = await (await canvas_editor(stage)).evaluate((editor) => {
      const { w, h } = editor.getCurrentPageBounds()!
      return { w, h }
    })
    const sixty = page.h + 36 * 18 * 1.35 * 0.75
    expect(pictured.h / pictured.w).toBeGreaterThan((page.h * 0.9) / (page.w + 200))
    expect(pictured.h / pictured.w).toBeLessThan((sixty * 0.85) / (page.w + 200))
  })
})

// On the Mac the wheel over the block scrolls it, a swipe that reaches its end stays with it,
// and the next one moves the canvas as before. With the focus, the keys scroll it too.
async function stage_scrolls(stage: Page) {
  const box = await seen(stage)
  await stage.mouse.move(box.left + box.width / 2, box.top + box.height / 2)
  await stage.mouse.wheel(0, 5 * box.line)
  await expect(title(stage)).toHaveText('long.ts · 6–29 of 60')
  await expect.poll(() => row_off(stage, 6, 0)).toBeLessThan(0.75)
  expect((await seen(stage)).camera).toBe(box.camera)

  for (let turn = 0; turn < 6; turn += 1) await stage.mouse.wheel(0, 400)

  await expect(title(stage)).toHaveText('long.ts · 37–60 of 60')
  expect((await seen(stage)).camera).toBe(box.camera)
  await stage.waitForTimeout(400)
  await stage.mouse.wheel(0, 120)
  await expect.poll(async () => (await seen(stage)).camera).not.toBe(box.camera)
  await expect(title(stage)).toHaveText('long.ts · 37–60 of 60')

  // Off the block the wheel is the canvas's, and scrolls no window.
  await stage.waitForTimeout(400)
  const moved = await seen(stage)
  await stage.mouse.move(moved.left + moved.width / 2, moved.top + moved.height + 150)
  await stage.mouse.wheel(0, -120)
  await expect.poll(async () => (await seen(stage)).camera).not.toBe(moved.camera)
  await expect(title(stage)).toHaveText('long.ts · 37–60 of 60')

  await shown(stage).focus()
  await stage.keyboard.press('Home')
  await expect(title(stage)).toHaveText('long.ts · 1–24 of 60')
  await stage.keyboard.press('ArrowDown')
  await expect(title(stage)).toHaveText('long.ts · 2–25 of 60')
  await stage.keyboard.press('PageDown')
  await expect(title(stage)).toHaveText('long.ts · 25–48 of 60')
  await stage.keyboard.press('End')
  await expect(title(stage)).toHaveText('long.ts · 37–60 of 60')
}

// A file of a thousand lines is one block. A finger scrolls it to its last line, and only the
// lines near the window are ever painted.
test('a thousand lines are one block that scrolls to its last line', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, bound, root, session, origin }) => {
    const file = path.join(root, 'long.ts')
    fs.writeFileSync(file, source(1000))
    const block = bound('show', '--file', file)
    expect(block).toMatchObject({ code: 'block_shown', first: 1, last: 1000, rows: 24 })
    await expect(title(ipad)).toHaveText('long.ts · 1–24 of 1000')
    await settled(ipad)

    // Each drag is most of the height of the screen, and the window follows it line for line.
    const box = await seen(ipad)
    const from = { x: box.left + box.width / 2, y: box.top + box.height - 20 }

    for (let drags = 0; drags < 40; drags += 1) {
      if ((await title(ipad).textContent())?.includes('–1000 of')) break

      await finger_drag(ipad, from, { x: 0, y: 40 - from.y })
      expect(await shown(ipad).locator('.board-block__paint > p').count()).toBeLessThan(62)
    }

    await expect(title(ipad)).toHaveText('long.ts · 977–1000 of 1000')
    await expect(shown(ipad)).toHaveAttribute('data-below', 'false')
    await expect.poll(() => row_off(ipad, 1000, 23)).toBeLessThan(0.75)
    expect((await seen(ipad)).camera).toBe(box.camera)
    await ipad.screenshot({ path: test.info().outputPath('pad_thousand_end.png') })

    // Every line is coloured, the last as the first: the tokenizer reads a block whole.
    const final = shown(ipad).locator('.board-block__paint > p').filter({ hasText: 'line_1000 ' })
    await expect(final.locator('.chat-code__keyword')).toHaveCount(2)
    await expect(final.locator('.chat-code__comment')).toHaveCount(1)

    // The board keeps the thousand lines in the one shape.
    const kept = (await held(origin, session)).find((shape) => shape.id === block.shape)!
    expect((kept.props.richText as { content: unknown[] }).content.length).toBe(1000)
    expect((await held(origin, session)).length).toBe(1)
  })
})

const wide = (count: number) =>
  Array.from(
    { length: count },
    (_, index) => `export const wide_${index + 1} = [${'"a long string of words", '.repeat(8)}]`,
  ).join('\n')

// The most a block holds: two thousand lines, or as many long ones as fit one record. Past
// that the command refuses with the lines that do fit, and the board takes those.
test('the longest blocks are shown, scroll smoothly, and more is refused', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, bound, root, session, origin }) => {
    const file = path.join(root, 'long.ts')
    fs.writeFileSync(file, source(2001))
    expect(String(bound('show', '--file', file).message)).toContain('at most 2000 lines')
    expect(await held(origin, session)).toEqual([])

    const began = Date.now()
    const block = bound('show', '--file', file, '--lines', '1-2000')
    expect(block).toMatchObject({ code: 'block_shown', first: 1, last: 2000, rows: 24 })

    for (const page of [ipad, stage]) {
      await expect(title(page)).toHaveText('long.ts · 1–24 of 2000')
    }

    const shown_ms = Date.now() - began
    await settled(stage)

    // What a frame of scrolling costs on the Mac, wheeled some lines a frame to the end.
    const box = await seen(stage)
    const frames = await stage.evaluate(
      async ({ x, y }) => {
        const canvas = document.elementFromPoint(x, y)!
        const spent: number[] = []

        for (let frame = 0; frame < 240; frame += 1) {
          const start = performance.now()
          const wheel = { deltaY: 160, clientX: x, clientY: y, bubbles: true, cancelable: true }
          canvas.dispatchEvent(new WheelEvent('wheel', wheel))
          await new Promise(requestAnimationFrame)
          spent.push(performance.now() - start)
        }

        spent.sort((a, b) => a - b)
        return { median_ms: spent[120]!, worst_ms: spent[239]!, nodes: document.all.length }
      },
      { x: box.left + box.width / 2, y: box.top + box.height / 2 },
    )
    await expect(title(stage)).toHaveText('long.ts · 1977–2000 of 2000')
    await expect.poll(() => row_off(stage, 2000, 23)).toBeLessThan(0.75)
    const cost = JSON.stringify({ lines: 2000, shown_ms, ...frames })
    test.info().annotations.push({ type: 'cost', description: cost })
    console.log('block cost', cost)

    // The usual frame, not the worst: the stage also pictures the board once after a change.
    expect(frames.median_ms).toBeLessThan(34)
    await stage.screenshot({ path: test.info().outputPath('stage_longest_end.png') })

    // Lines too long for one record are refused with those that fit, and those are a block.
    const long = path.join(root, 'wide.ts')
    fs.writeFileSync(long, wide(1800))
    const refused = bound('show', '--file', long)
    expect(refused).toMatchObject({ status: 'failure', code: 'usage_error' })
    const last = Number(/Lines 1-(\d+) fit/.exec(String(refused.message))?.[1])
    expect(last).toBeGreaterThan(500)
    expect(last).toBeLessThan(1800)
    expect((await held(origin, session)).length).toBe(1)
    const fitted = bound('show', '--file', long, '--lines', `1-${last}`)
    expect(fitted).toMatchObject({ code: 'block_shown', first: 1, last, rows: 24 })
    const head = ipad.locator('.board-block__title').filter({ hasText: 'wide.ts' })
    await expect(head).toHaveText(`wide.ts · 1–24 of ${last}`)
    const stored = (await held(origin, session)).find((shape) => shape.id === fitted.shape)!
    expect(JSON.stringify(stored).length).toBeGreaterThan(240 * 1024)
  })
})
