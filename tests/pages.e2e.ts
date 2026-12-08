// A board is a pad of pages. Turning to a new page keeps what was drawn, each device stays on
// its own page, and a request names the page it was sent from so the agent draws there.

import { expect, test, type Page } from '@playwright/test'
import { canvas_editor } from './canvas_editor'
import { pencil_owned } from './finger'
import { board_linked, chat_send, draw, ipad_landscape, stroke } from './whiteboard_board'

const pill = (page: Page) => page.getByRole('button', { name: /^Pages/ })
const page_in_front = async (page: Page) =>
  (await canvas_editor(page)).evaluate((editor) => editor.getCurrentPageId())

test('a page turned on one device stays there, and a request names it', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, bound, origin, session }) => {
    await ipad.setViewportSize(ipad_landscape)
    await draw(ipad)
    await expect(pill(ipad)).toHaveAccessibleName('Pages')
    await pill(ipad).click()
    const pages = ipad.getByRole('dialog', { name: 'Pages' })
    await expect(pages.getByRole('button', { name: /^Page 1, Today, you are here/ })).toBeVisible()
    await pages.getByRole('button', { name: 'New page' }).click()
    await expect(pages).toHaveCount(0)
    await expect(pill(ipad)).toHaveAccessibleName('Pages, page 2 of 2')
    const second = await page_in_front(ipad)
    expect(second).not.toBe('page:page')

    // The new page is blank, and the first page's ink is kept.
    const shapes = (await canvas_editor(ipad)).evaluate((editor) => [
      editor.getCurrentPageShapeIds().size,
      editor.getPageShapeIds('page:page' as never).size,
    ])
    expect(await shapes).toEqual([0, 1])

    await chat_send(ipad, 'Draw it here.')
    expect(bound('poll').events.at(-1).page).toBe(second)

    // Another device opens on the newest page, and turning there leaves the iPad where it is.
    const phone = await browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true })
    await phone.addInitScript(pencil_owned)
    const other = await phone.newPage()
    await other.goto(`${origin}/s/${session}/draw`)
    await expect(pill(other)).toHaveAccessibleName('Pages, page 2 of 2')
    await pill(other).click()
    await other.getByRole('button', { name: /^Page 1/ }).click()
    await expect(pill(other)).toHaveAccessibleName('Pages, page 1 of 2')
    await expect(pill(ipad)).toHaveAccessibleName('Pages, page 2 of 2')

    // Each keeps its own page across a reload.
    await other.reload()
    await expect(pill(other)).toHaveAccessibleName('Pages, page 1 of 2')
    await ipad.reload()
    await expect(pill(ipad)).toHaveAccessibleName('Pages, page 2 of 2')
    await phone.close()
  })
})

// Inside its card's padding, whatever the page's shape: the person's tall page ran out of the
// foot of its card, over the ring that marks the page they are on, on the iPad and the phone.
async function picture_inside(page: Page) {
  const shot = page.getByRole('dialog', { name: 'Pages' }).locator('.pages__shot:has(img)')
  await expect(shot).toHaveCount(1)
  const img = shot.locator('img')
  await expect.poll(() => img.evaluate((image: HTMLImageElement) => image.naturalHeight)).toBeGreaterThan(0)
  const [card, picture] = await Promise.all([
    shot.evaluate((element) => {
      const box = element.getBoundingClientRect()
      const pad = parseFloat(getComputedStyle(element).paddingTop)
      return { top: box.top + pad, bottom: box.bottom - pad, left: box.left + pad, right: box.right - pad }
    }),
    img.evaluate((element) => element.getBoundingClientRect().toJSON()),
  ])
  expect(picture.height).toBeGreaterThan(8)
  expect(picture.top).toBeGreaterThanOrEqual(card.top - 0.5)
  expect(picture.bottom).toBeLessThanOrEqual(card.bottom + 0.5)
  expect(picture.left).toBeGreaterThanOrEqual(card.left - 0.5)
  expect(picture.right).toBeLessThanOrEqual(card.right + 0.5)
}

test('a tall page is pictured inside its card, on the iPad and the phone', async ({ browser }) => {
  await board_linked(browser, async ({ ipad }) => {
    await ipad.setViewportSize(ipad_landscape)

    // A page far taller than it is wide.
    await stroke(ipad, { x: 400, y: 80 }, { x: 0, y: 220 })
    await stroke(ipad, { x: 440, y: 80 }, { x: 4, y: 220 })

    for (const size of [ipad_landscape, { width: 393, height: 852 }]) {
      await ipad.setViewportSize(size)
      await pill(ipad).click()
      await picture_inside(ipad)
      await ipad.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)))
      await ipad.screenshot({ path: test.info().outputPath(`pages-${size.width}.png`) })
      await ipad.keyboard.press('Escape')
      await expect(ipad.getByRole('dialog', { name: 'Pages' })).toHaveCount(0)
    }
  })
})
