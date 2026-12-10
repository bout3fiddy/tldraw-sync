// A comment an agent pins is a place. Pressed in the chat, it brings that screen's view to
// its shapes and washes them once: a block of text scrolled to the line it names, a block far
// off brought into view. Each screen goes by itself and nothing is written to the board. On
// a narrow screen the chat gives way to the canvas; on the Mac the frame stops following.

import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { camera_rested, canvas_editor } from './canvas_editor'
import { board_linked, chat_button, chat_open, ipad_landscape, ipad_narrow } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

const source = (count: number) =>
  Array.from({ length: count }, (_, index) => `export const line_${index + 1} = ${index}`).join(
    '\n',
  )

const place = (page: Page, words: string) =>
  page.getByRole('button', { name: `Show on the canvas: ${words}`, exact: true })
const windowed = (page: Page) => page.locator('.board-block__window')

// How much of a shape the screen shows, from 0 to 1, and the camera it is seen through.
async function seen(page: Page, id: string) {
  const editor = await canvas_editor(page)
  return editor.evaluate((editor, id) => {
    const box = editor.getShapePageBounds(id as never)!
    const view = editor.getViewportPageBounds()
    const w = Math.max(0, Math.min(box.maxX, view.maxX) - Math.max(box.minX, view.minX))
    const h = Math.max(0, Math.min(box.maxY, view.maxY) - Math.max(box.minY, view.minY))
    const { x, y, z } = editor.getCamera()
    return { part: (w * h) / (box.w * box.h), camera: [x, y, z].map(Math.round).join(' ') }
  }, id)
}

test('a comment in the chat is pressed to bring the view to its place', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, bound, root, origin, session }) => {
    const long = path.join(root, 'long.ts')
    const few = path.join(root, 'few.ts')
    fs.writeFileSync(long, source(200))
    fs.writeFileSync(few, source(4))
    const block = bound('show', '--file', long)
    expect(block).toMatchObject({ code: 'block_shown', rows: 24, last: 200 })
    const far = bound('show', '--file', few, '--x=9000', '--y=7000')
    expect(far).toMatchObject({ code: 'block_shown', rows: null })
    const said = bound(
      'say',
      '--idempotency-key',
      '00000000-0000-7000-8000-000000000001',
      '--message',
      [
        'Three places.',
        '',
        'Comments on shapes:',
        `1. [${block.shape} @120] Line 120 of the long file`,
        `2. [${far.shape}] The few lines`,
        '3. [shape:nowhere] Taken away',
      ].join('\n'),
    )
    expect(said.code).toBe('message_sent')
    const held = await (await fetch(`${origin}/api/drawing.json?session=${session}`)).text()

    for (const page of [stage, ipad]) {
      await expect(page.locator('.board-block')).toHaveCount(2)
      await chat_open(page)
      await expect(windowed(page)).toHaveAttribute('aria-label', 'long.ts · 1–24 of 200')

      // The far block is out of sight until its comment is pressed.
      const editor = await canvas_editor(page)
      await editor.evaluate((editor) => {
        editor.setCamera({ x: 0, y: 0, z: 1 }, { immediate: true })
      })
      expect((await seen(page, far.shape)).part).toBe(0)
      await place(page, 'The few lines').click()
      // A whole thing is washed from behind: the wash is under the shapes, never over them.
      const whole = page.locator(".tl-background__wrapper > .place-wash[data-kind='whole']")
      await expect(whole).toHaveCount(1)
      await expect.poll(async () => (await seen(page, far.shape)).part).toBeGreaterThan(0.99)

      // A line of a windowed block: the view comes to the block, scrolled to that line with
      // two lines above it.
      await place(page, 'Line 120 of the long file').click()
      await expect(windowed(page)).toHaveAttribute('aria-label', 'long.ts · 118–141 of 200')
      await expect.poll(async () => (await seen(page, block.shape)).part).toBeGreaterThan(0.99)
      await camera_rested(page)

      // The wash lies along that one line: the third row of the window, inside the card.
      const band = page.locator(".place-wash[data-kind='line']")
      await expect(band).toHaveCount(1)
      await expect(whole).toHaveCount(0)
      const band_box = (await band.boundingBox())!
      const window_box = (await windowed(page).boundingBox())!
      const row = (band_box.y - window_box.y) / band_box.height
      expect(row).toBeGreaterThan(1.5)
      expect(row).toBeLessThan(3.5)
      expect(band_box.x).toBeGreaterThan(window_box.x)
      expect(band_box.x + band_box.width).toBeLessThan(window_box.x + window_box.width)

      // The agent's marker for the comment stands clear of the block's card.
      const marker = (await page.getByRole('button', { name: /^Agent comment 1: / }).boundingBox())!
      const card = (await windowed(page).locator('..').boundingBox())!
      expect(marker.x + marker.width).toBeLessThanOrEqual(card.x + 1)
      const shot = page === stage ? 'mac_place.png' : 'pad_line.png'
      await page.screenshot({ path: test.info().outputPath(shot) })
      expect((await seen(page, far.shape)).part).toBe(0)

      // The wash fades by itself, and the chat stayed open beside the canvas.
      await expect(page.locator('.place-wash')).toHaveCount(0)
      await expect(chat_button(page)).toHaveAttribute('aria-expanded', 'true')

      // A place whose shapes are gone says so and moves nothing.
      const before = (await seen(page, block.shape)).camera
      await place(page, 'Taken away').click()
      await expect(place(page, 'Taken away')).toContainText('not on the board now')
      expect((await seen(page, block.shape)).camera).toBe(before)
    }

    // The Mac's frame is its reader's own once they have gone somewhere.
    await expect(stage.getByRole('button', { name: 'Recenter board' })).toBeVisible()

    // On a narrow screen the chat rests halfway up, and the view goes to the place in the half
    // of the canvas above it, the chat still open.
    await ipad.setViewportSize(ipad_narrow)
    await chat_open(ipad)
    await place(ipad, 'The few lines').click()
    await expect(chat_button(ipad)).toHaveAttribute('aria-expanded', 'true')
    await expect.poll(async () => (await seen(ipad, far.shape)).part).toBeGreaterThan(0.99)
    await ipad.screenshot({ path: test.info().outputPath('pad_place_half.png') })

    // Pulled up, the chat covers the canvas: it gives way, and the view goes once it has.
    await ipad.getByRole('separator', { name: 'Chat height' }).press('ArrowUp')
    await expect(ipad.getByRole('separator', { name: 'Chat height' })).toHaveAttribute(
      'aria-valuenow',
      '100',
    )
    await place(ipad, 'Line 120 of the long file').click()
    await expect(chat_button(ipad)).toHaveAttribute('aria-expanded', 'false')
    await expect.poll(async () => (await seen(ipad, block.shape)).part).toBeGreaterThan(0.5)
    await ipad.screenshot({ path: test.info().outputPath('pad_place.png') })

    // Going somewhere wrote nothing: the board holds what it held.
    expect(await (await fetch(`${origin}/api/drawing.json?session=${session}`)).text()).toBe(held)

    // A place on another page turns this screen to that page, and does not say it is gone.
    await ipad.setViewportSize(ipad_landscape)
    const editor = await canvas_editor(ipad)
    const first = await editor.evaluate((editor) => editor.getCurrentPageId())
    await editor.evaluate((editor) => {
      editor.createPage({ name: 'Elsewhere' })
      const other = editor.getPages().find((page) => page.name === 'Elsewhere')!
      editor.setCurrentPage(other.id)
    })
    await chat_open(ipad)
    await place(ipad, 'The few lines').click()
    await expect.poll(() => editor.evaluate((editor) => editor.getCurrentPageId())).toBe(first)
    await expect(place(ipad, 'The few lines')).not.toContainText('not on the board now')
    await expect.poll(async () => (await seen(ipad, far.shape)).part).toBeGreaterThan(0.99)
  })
})
