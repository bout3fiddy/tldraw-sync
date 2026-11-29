// Capture the real native board with synthetic content, never a live drawing or QR.
import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { marker_write } from './native_marker'
import { at_rest } from './one_canvas'
import {
  attach_shapes,
  selection_button,
  select_stroke,
  board_linked,
  chat_open,
  chat_send,
  draw,
  field,
  sketch_open,
} from './whiteboard_board'

test.use({ trace: 'off' })

test('native ink, an agent edit, Undo and the shared chat in pictures', async ({
  browser,
}, info) => {
  const output = process.env.SHOWCASE_OUT ?? info.outputDir

  if (
    process.env.SHOWCASE_OUT &&
    (!path.isAbsolute(output) || !fs.statSync(output).isDirectory())
  ) {
    throw new Error('SHOWCASE_OUT must name an existing absolute directory.')
  }

  fs.mkdirSync(output, { recursive: true })
  const capture = async (page: Page, name: string) => {
    expect(new URL(page.url()).hash).toBe('')
    await expect(page.locator('.guide__code, .pair__sheet')).toHaveCount(0)
    await page.screenshot({ path: path.join(output, `${name}.png`) })
  }
  await board_linked(browser, async ({ ipad, stage, root, bound }) => {
    await draw(ipad)
    await at_rest(ipad, '.tl-shape[data-shape-type="draw"]')
    await select_stroke(ipad)
    await chat_open(ipad)
    await field(ipad).fill('Mark the next step.')
    await attach_shapes(ipad)
    await expect(selection_button(ipad)).toHaveAccessibleName(/1 selected shape/)
    await capture(ipad, 'ipad-attach-selection')
    await chat_send(ipad, 'Mark the next step.', true)
    await sketch_open(ipad)
    const id = marker_write(root, bound, 'Next step', 420)
    const shape = `.tl-shape[data-shape-id="${id}"]`

    for (const page of [ipad, stage]) {
      await expect(page.locator(shape).getByText('Next step')).toBeVisible()
    }

    await capture(ipad, 'ipad-one-canvas')
    await ipad.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(stage.locator(shape)).toHaveCount(0)
    await expect(stage.locator('.tl-shape[data-shape-type="draw"]')).toHaveCount(1)
    await ipad.getByRole('button', { name: 'Redo', exact: true }).click()
    await expect(stage.locator(shape)).toBeVisible()
    await chat_open(stage)
    await expect(stage.getByRole('log')).toContainText('Mark the next step.')
    await at_rest(stage, shape)
    await capture(stage, 'mac-chat')
  })
})
