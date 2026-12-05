// A script that moves the view goes to a place as a comment in the chat does: the view glides
// there, pulling back to travel, and a line of a block of code is scrolled into sight and washed
// along. A whole place a script walks to fills the screen, as a slide would, and is not washed.

import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { camera_rested, canvas_editor } from './canvas_editor'
import { by_text, seed, stop, tap_shape, type Json } from './script_board'
import { board_linked } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

const source = (count: number) =>
  Array.from({ length: count }, (_, index) => `export const line_${index + 1} = ${index}`).join(
    '\n',
  )

const walker = (block: string) => `
let shapes = []
const named = (text) => shapes.find((shape) => shape.text.startsWith(text))
board.on('scene', (now) => { shapes = now })
board.on('tap', ({ id }) => {
  if (id === named('Button')?.id) board.look(['${block}'], 120)
  if (id === named('Target')?.id) board.look([named('Extra').id])
})
`

// The seeded shapes fill the screen at once, as a person would have them.
async function near(page: Page, scene: Json) {
  const ids = ['Button', 'Target', 'Extra', 'Script'].map((name) => by_text(scene, name).id)
  await (await canvas_editor(page)).evaluate((editor, ids) => {
    const box = editor.getShapesPageBounds(ids as never)!
    editor.zoomToBounds(box, { inset: 200, immediate: true })
  }, ids)
}

// Every zoom the camera passes through until it is read, and whether a shape is in full view.
async function zooms_watch(page: Page) {
  await (await canvas_editor(page)).evaluate((editor) => {
    const zooms: number[] = []
    const watch = () => {
      zooms.push(editor.getCamera().z)
      requestAnimationFrame(watch)
    }
    watch()
    Object.assign(window, { zooms_seen: zooms })
  })
  return () => page.evaluate(() => (window as unknown as { zooms_seen: number[] }).zooms_seen)
}

async function whole(page: Page, id: string) {
  return (await canvas_editor(page)).evaluate((editor, id) => {
    const view = editor.getViewportPageBounds()
    return view.contains(editor.getShapePageBounds(id as never)!)
  }, id)
}

test('a script glides the view to a place, and to a line of a block of code', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'finger taps beside the Pencil need Chromium input')
  await board_linked(browser, async (board) => {
    const { ipad, bound, root } = board
    const long = path.join(root, 'long.ts')
    fs.writeFileSync(long, source(200))
    const block = bound('show', '--file', long, '--x=9000', '--y=7000')
    expect(block).toMatchObject({ code: 'block_shown', rows: 24, last: 200 })
    const scene = seed(board, walker(block.shape)).read()
    await near(ipad, scene)
    await tap_shape(ipad, scene, 'Script')
    await expect(stop(ipad)).toBeVisible()

    // A whole place is gone to and not washed, and something small fills the screen.
    await tap_shape(ipad, scene, 'Target')
    await expect.poll(() => whole(ipad, by_text(scene, 'Extra').id)).toBe(true)
    await camera_rested(ipad)
    await expect(ipad.locator('.place-wash')).toHaveCount(0)
    const editor = await canvas_editor(ipad)
    expect(await editor.evaluate((editor) => editor.getCamera().z)).toBeGreaterThan(1.5)

    // A line far off: the view pulls back to travel, then comes to the block scrolled to it.
    await near(ipad, scene)
    await camera_rested(ipad)
    const zooms = await zooms_watch(ipad)
    await tap_shape(ipad, scene, 'Button')
    const windowed = ipad.locator('.board-block__window')
    await expect(windowed).toHaveAttribute('aria-label', 'long.ts · 118–141 of 200')
    await expect.poll(() => whole(ipad, block.shape)).toBe(true)
    await camera_rested(ipad)
    await expect(ipad.locator(".place-wash[data-kind='line']")).toHaveCount(1)
    const seen = await zooms()
    const [first, last] = [seen[0]!, seen.at(-1)!]
    expect(new Set(seen.map((zoom) => zoom.toFixed(4))).size).toBeGreaterThan(8)
    expect(Math.min(...seen)).toBeLessThan(0.5 * Math.min(first, last))
    await ipad.screenshot({ path: test.info().outputPath('line.png') })
  })
})
