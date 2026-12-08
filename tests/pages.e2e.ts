// A board is a pad of pages. Turning to a new page keeps what was drawn, each device stays on
// its own page, and a request names the page it was sent from so the agent draws there.

import { expect, test, type Page } from '@playwright/test'
import { canvas_editor } from './canvas_editor'
import { pencil_owned } from './finger'
import { board_linked, chat_send, draw, ipad_landscape } from './whiteboard_board'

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
