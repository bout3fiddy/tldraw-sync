// A board is a pad of pages. Turning to a new page keeps what was drawn, each device stays on
// its own page, and a request names the page it was sent from so the agent draws there. A page
// may be named, by the person or by the agent that made it, and every screen sees the name.

import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { camera_rested, canvas_editor } from './canvas_editor'
import { finger_hold, pencil_owned } from './finger'
import { board_linked, chat_open, chat_send, draw, ipad_landscape, stroke } from './whiteboard_board'
import { shot_checked } from './layout_faults'
import { strip_open } from './top_strip'

// The pages stone, in the pen's row opened first: on the pen it folds into Menu.
async function pill(page: Page) {
  await strip_open(page)
  return page.getByRole('button', { name: /^Pages/ })
}
const page_in_front = async (page: Page) =>
  (await canvas_editor(page)).evaluate((editor) => editor.getCurrentPageId())

test('a page turned on one device stays there, and a request names it', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, cli, bound, origin, session }) => {
    expect(cli('feature-off', '--name', 'follow')).toMatchObject({ code: 'feature_off' })
    await ipad.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await ipad.setViewportSize(ipad_landscape)
    await draw(ipad)
    await expect(await pill(ipad)).toHaveAccessibleName('Pages')
    await (await pill(ipad)).click()
    const pages = ipad.getByRole('dialog', { name: 'Pages' })
    await expect(pages.getByRole('button', { name: /^Page 1, Today, you are here/ })).toBeVisible()
    await pages.getByRole('button', { name: 'New page' }).click()
    await expect(pages).toHaveCount(0)
    await expect(await pill(ipad)).toHaveAccessibleName('Pages, page 2 of 2')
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
    await expect(await pill(other)).toHaveAccessibleName('Pages, page 2 of 2')
    await (await pill(other)).click()
    await other.getByRole('button', { name: /^Page 1/ }).click()
    await expect(await pill(other)).toHaveAccessibleName('Pages, page 1 of 2')
    await expect(await pill(ipad)).toHaveAccessibleName('Pages, page 2 of 2')

    // Each keeps its own page across a reload.
    await other.reload()
    await expect(await pill(other)).toHaveAccessibleName('Pages, page 1 of 2')
    await ipad.reload()
    await expect(await pill(ipad)).toHaveAccessibleName('Pages, page 2 of 2')
    await phone.close()
  })
})

// A page is deleted by holding it, as a board in the list is, and the board asks first. The person
// could not delete a page at all. It goes from every screen; a device that had it in front turns
// to the page before it, not to the first; Undo on the device that deleted it brings it back.
test('a page held is deleted, once asked, from every screen, and Undo brings it back', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, origin, session }) => {
    await ipad.setViewportSize(ipad_landscape)
    await draw(ipad)
    const pages = ipad.getByRole('dialog', { name: 'Pages' })
    for (const n of [2, 3]) {
      await (await pill(ipad)).click()
      await pages.getByRole('button', { name: 'New page' }).click()
      await expect(await pill(ipad)).toHaveAccessibleName(`Pages, page ${n} of ${n}`)
      await draw(ipad)
    }
    const [first, second, third] = await (await canvas_editor(ipad)).evaluate((editor) =>
      [...editor.getPages()].sort((a, b) => (a.index < b.index ? -1 : 1)).map((page) => page.id),
    )

    // The phone opens on the newest page, the one the iPad has in front and will delete.
    const phone = await browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true })
    await phone.addInitScript(pencil_owned)
    const other = await phone.newPage()
    await other.goto(`${origin}/s/${session}/draw`)
    await expect(await pill(other)).toHaveAccessibleName('Pages, page 3 of 3')

    // A page held asks; Cancel keeps it, and the pages stay open.
    await (await pill(ipad)).click()
    const older = pages.getByRole('button', { name: /^Page 2, Today/ })
    await expect(older).toHaveAccessibleDescription('Hold to delete Page 2')
    await finger_hold(ipad, older, 600)
    const asked = ipad.getByRole('dialog', { name: 'Delete page 2?' })
    await expect(asked).toBeVisible()
    await asked.getByRole('button', { name: 'Cancel' }).click()
    await expect(asked).toHaveCount(0)
    await expect(pages).toBeVisible()
    await expect(await pill(ipad)).toHaveAccessibleName('Pages, page 3 of 3')

    // The page in front, held and deleted: both screens turn to the page before it.
    await finger_hold(ipad, pages.getByRole('button', { name: /^Page 3, Today, you are here/ }), 600)
    const front = ipad.getByRole('dialog', { name: 'Delete page 3?' })
    await shot_checked(ipad, 'page-delete-asked.png')
    await front.getByRole('button', { name: 'Delete page' }).click()
    await expect(front).toHaveCount(0)
    await expect(pages.getByRole('button', { name: /^Page \d/ })).toHaveCount(2)
    await expect(pages.getByRole('button', { name: /^Page 2, Today, you are here/ })).toBeVisible()
    await expect(await pill(ipad)).toHaveAccessibleName('Pages, page 2 of 2')
    await expect(await pill(other)).toHaveAccessibleName('Pages, page 2 of 2')
    expect(await page_in_front(other)).toBe(second)
    const left = (await canvas_editor(other)).evaluate((editor) => editor.getPages().map((page) => page.id))
    expect((await left).sort()).toEqual([first, second].sort())
    await shot_checked(ipad, 'page-deleted.png')

    // From the keyboard, Shift+F10 asks too, with Cancel ready; Escape is Cancel.
    await pages.getByRole('button', { name: /^Page 1, Today/ }).focus()
    await ipad.keyboard.press('Shift+F10')
    const keyed = ipad.getByRole('dialog', { name: 'Delete page 1?' })
    await expect(keyed.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await ipad.keyboard.press('Escape')
    await expect(keyed).toHaveCount(0)
    await expect(pages).toBeVisible()

    // Undo on the iPad brings the third page back, with its drawing, on both screens.
    await ipad.keyboard.press('Escape')
    await expect(pages).toHaveCount(0)
    await (await canvas_editor(ipad)).evaluate((editor) => void editor.undo())
    await expect(await pill(ipad)).toHaveAccessibleName(/^Pages, page \d of 3$/)
    await expect(await pill(other)).toHaveAccessibleName('Pages, page 2 of 3')
    const back = (await canvas_editor(other)).evaluate(
      (editor, id) => editor.getPageShapeIds(id as never).size,
      third,
    )
    expect(await back).toBe(1)
    await phone.close()
  })
})

// The last page of a board cannot be deleted: holding it is a tap.
test('the only page of a board is not offered to delete', async ({ browser }) => {
  await board_linked(browser, async ({ ipad }) => {
    await ipad.setViewportSize(ipad_landscape)
    await draw(ipad)
    await (await pill(ipad)).click()
    const only = ipad.getByRole('dialog', { name: 'Pages' }).getByRole('button', { name: /^Page 1/ })
    await expect(only).not.toHaveAttribute('aria-description')
    await only.focus()
    await ipad.keyboard.press('Shift+F10')
    await expect(ipad.getByRole('dialog', { name: /^Delete/ })).toHaveCount(0)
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
      await (await pill(ipad)).click()
      await picture_inside(ipad)
      await ipad.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)))
      await shot_checked(ipad, `pages-${size.width}.png`)
      await ipad.keyboard.press('Escape')
      await expect(ipad.getByRole('dialog', { name: 'Pages' })).toHaveCount(0)
    }
  })
})

// The page in front is named by pressing its name. The name is the board's: the pill says it,
// another device lists it, and a request from the page tells the agent.
test('a page is named where it stands, and the agent is told its name', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, bound }) => {
    await ipad.setViewportSize(ipad_landscape)
    await draw(ipad)
    await (await pill(ipad)).click()
    const pages = ipad.getByRole('dialog', { name: 'Pages' })
    await pages.getByRole('button', { name: 'New page' }).click()
    await (await pill(ipad)).click()
    await pages.getByRole('button', { name: 'Name Page 2' }).click()
    const field = pages.getByRole('textbox', { name: 'Name of page 2' })
    await expect(field).toBeFocused()
    await field.fill('Login   flow ')
    await field.press('Enter')
    await expect(pages.getByRole('button', { name: 'Rename Login flow' })).toBeFocused()
    await expect(await pill(ipad)).toHaveAccessibleName('Pages, page 2 of 2, Login flow')

    // Escape keeps the name it had, and the pages stay open.
    await pages.getByRole('button', { name: 'Rename Login flow' }).click()
    await field.fill('Something else')
    await field.press('Escape')
    await expect(pages).toBeVisible()
    await expect(await pill(ipad)).toHaveAccessibleName('Pages, page 2 of 2, Login flow')
    await shot_checked(ipad, 'pages-named.png')

    // Put away mid-word, the name is kept as typed.
    await pages.getByRole('button', { name: 'Rename Login flow' }).click()
    await field.fill('Sign-in flow')
    await ipad.mouse.click(8, 400)
    await expect(pages).toHaveCount(0)
    await expect(await pill(ipad)).toHaveAccessibleName('Pages, page 2 of 2, Sign-in flow')

    await chat_send(ipad, 'Draw it here.')
    expect(bound('poll').events.at(-1)).toMatchObject({ page_name: 'Sign-in flow' })

    // On the phone the name leads its row; a name taken away leaves the page its number.
    await ipad.setViewportSize({ width: 393, height: 852 })
    await (await pill(ipad)).click()
    await expect(pages.getByRole('button', { name: /^Sign-in flow, page 2, Today/ })).toBeVisible()
    await shot_checked(ipad, 'pages-named-phone.png')
    await pages.getByRole('button', { name: 'Rename Sign-in flow' }).click()
    await field.fill('  ')
    await field.press('Enter')
    await expect(await pill(ipad)).toHaveAccessibleName('Pages, page 2 of 2')
    const name = (await canvas_editor(ipad)).evaluate((editor) => editor.getCurrentPage().name)
    expect(await name).toBe('Page 2')
  })
})

// An agent puts its work on a page of its own, named, in one edit, as whiteboard-edit --help
// says. Nobody's screen turns to it; the person finds it among the pages by its name.
test('an agent puts work on a named page of its own, and no screen turns', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, root, cli, file }) => {
    await ipad.setViewportSize(ipad_landscape)
    await draw(ipad)
    const scene_file = path.join(root, 'scene.json')
    expect(cli('whiteboard-scene', '--binding', file, '--out', scene_file).code).toBe('scene_read')
    const scene = JSON.parse(fs.readFileSync(scene_file, 'utf8'))
    const ink = scene.records.find((record: { typeName: string }) => record.typeName === 'shape')
    const edit = {
      base_sequence: scene.base_sequence,
      adds: [
        { id: 'page:new-plan', name: 'Agent plan' },
        { id: 'shape:new-note', type: 'text', parentId: 'page:new-plan', x: 0, y: -80,
          props: { text: 'Moved here' } },
      ],
      updates: [{ record: { id: ink.id, type: ink.type, parentId: 'page:new-plan' },
        base_hash: scene.hashes[ink.id] }],
      deletes: [],
    }
    const edit_file = path.join(root, 'page.json')
    fs.writeFileSync(edit_file, JSON.stringify(edit))
    const written = cli('whiteboard-edit', '--binding', file, '--file', edit_file)
    expect(written.code, written.message).toBe('edit_written')

    await expect(await pill(ipad)).toHaveAccessibleName('Pages, page 1 of 2')
    const here = (await canvas_editor(ipad)).evaluate((editor) => editor.getCurrentPageShapeIds().size)
    expect(await here).toBe(0)
    await (await pill(ipad)).click()
    await ipad.getByRole('button', { name: /^Agent plan, page 2/ }).click()
    await expect(await pill(ipad)).toHaveAccessibleName('Pages, page 2 of 2, Agent plan')
    const there = (await canvas_editor(ipad)).evaluate((editor) => editor.getCurrentPageShapeIds().size)
    expect(await there).toBe(2)
  })
})

// The Mac shows the page being drawn on, and its own pages are a press away beside the board's
// name: the person found no way to turn the page on the Mac at all. The Mac draws nothing, so it
// makes and names no page; a page turned to there stays until the board is followed again.
test('the Mac turns its own page, and following again goes back to the page drawn on', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, cli }) => {
    expect(cli('feature-off', '--name', 'follow')).toMatchObject({ code: 'feature_off' })
    await ipad.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await stage.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    await ipad.setViewportSize(ipad_landscape)
    await draw(ipad)
    await (await pill(ipad)).click()
    await ipad.getByRole('dialog', { name: 'Pages' }).getByRole('button', { name: 'New page' }).click()
    await draw(ipad)
    await expect(await pill(stage)).toHaveAccessibleName('Pages, page 2 of 2')

    await (await pill(stage)).click()
    const pages = stage.getByRole('dialog', { name: 'Pages' })
    await expect(pages.getByRole('button', { name: /^Page 2, Today, you are here/ })).toBeVisible()
    await expect(pages.getByRole('button', { name: 'New page' })).toHaveCount(0)
    await expect(pages.getByRole('button', { name: /^Name / })).toHaveCount(0)
    await expect(pages.locator('.pages__shot img')).toHaveCount(2)
    await stage.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)))
    await shot_checked(stage, 'pages-mac.png')
    await pages.getByRole('button', { name: /^Page 1/ }).click()
    await expect(pages).toHaveCount(0)
    await expect(await pill(stage)).toHaveAccessibleName('Pages, page 1 of 2')
    const shapes = async () =>
      (await canvas_editor(stage)).evaluate((editor) => editor.getCurrentPageShapeIds().size)
    expect(await shapes()).toBe(1)

    // Drawing on the iPad's page leaves the Mac on the page it turned to.
    await stroke(ipad, { x: 420, y: 320 }, { x: 20, y: 15 })
    await expect.poll(async () =>
      (await canvas_editor(stage)).evaluate((editor) => editor.getPageShapeIds(editor.getPages()[1]!.id).size),
    ).toBe(2)
    await expect(await pill(stage)).toHaveAccessibleName('Pages, page 1 of 2')

    await stage.getByRole('button', { name: 'Recenter board', exact: true }).click()
    await expect(await pill(stage)).toHaveAccessibleName('Pages, page 2 of 2')
    expect(await shapes()).toBe(2)
  })
})

// A revision in chat can be on a page the person never opened, even one the agent made.
test('Show on canvas turns to the page the answer drew on', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, root, bound, cli }) => {
    expect(cli('feature-off', '--name', 'follow')).toMatchObject({ code: 'feature_off' })
    for (const screen of [ipad, stage]) {
      await screen.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
    }
    await ipad.setViewportSize(ipad_landscape)
    await draw(ipad)
    await chat_send(ipad, 'Put the plan on a new page.')
    const { id } = bound('poll').events.at(-1)
    expect(bound('ack', '--event', id, '--state', 'received').status).toBe('success')
    const file = path.join(root, 'plan.json')
    fs.writeFileSync(file, JSON.stringify({
      base_sequence: 1,
      adds: [
        { id: 'page:new-plan', name: 'Plan' },
        { id: 'shape:new-note', type: 'text', parentId: 'page:new-plan',
          x: 9000, y: 7000, props: { text: 'Start here' } },
      ],
    }))
    expect(bound('edit', '--file', file).code).toBe('edit_written')
    expect(bound('ack', '--event', id, '--state', 'updated', '--message', 'Ready.').status)
      .toBe('success')

    await expect(await pill(stage)).toHaveAccessibleName('Pages, page 2 of 2, Plan')
    await (await pill(stage)).click()
    await stage.getByRole('button', { name: /^Page 1, Today/ }).click()
    for (const [name, screen] of [['ipad', ipad], ['mac', stage], ['phone', ipad]] as const) {
      if (name === 'phone') {
        await screen.setViewportSize({ width: 390, height: 844 })
        await (await pill(screen)).click()
        await screen.getByRole('button', { name: /^Page 1, Today/ }).click()
      }
      expect(await page_in_front(screen)).toBe('page:page')
      await chat_open(screen)
      await screen.getByRole('button', { name: 'Show on canvas', exact: true }).click()
      await expect(screen.locator('.board')).toHaveAttribute('data-chat', 'false')
      await expect(await pill(screen)).toHaveAccessibleName('Pages, page 2 of 2, Plan')
      await camera_rested(screen)
      await shot_checked(screen, `canvas-${name}.png`)
      await expect(screen.locator('.tl-shape').getByText('Start here', { exact: true }).first())
        .toBeInViewport()
    }
  })
})
