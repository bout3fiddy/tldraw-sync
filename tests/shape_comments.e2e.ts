// Comments pinned to shapes on the iPad: written where the shapes are, kept as numbered
// markers that follow them, changed and removed, kept through a reload, and sent together as
// one message whose selection is the commented shapes.

import { expect, test, type Page } from '@playwright/test'
import { comments_parse } from '../src/shared/shape_comments'
import { screen_quarters } from './picture_file'
import {
  board_linked,
  chat_open,
  field,
  mine,
  selection_button,
  sketch_open,
  stroke,
} from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

const first = { x: 300, y: 300 }
const second = { x: 520, y: 520 }
const add = (page: Page) => page.getByRole('button', { name: 'Comment on the selection' })
const marker = (page: Page, n: number) =>
  page.getByRole('button', { name: new RegExp(`^Comment ${n}: `) })
const box_field = (page: Page) => page.getByRole('textbox', { name: 'Comment', exact: true })
const tray = (page: Page) => page.getByRole('group', { name: 'Comments', exact: true })
const send = (page: Page) => page.getByRole('button', { name: 'Send comments' })
const tap_pen = (page: Page, at: { x: number; y: number }) => stroke(page, at, { x: 0, y: 0 })

// Two strokes, then the pen put down so the Pencil selects.
async function two_strokes(ipad: Page) {
  await stroke(ipad, first, { x: 30, y: 12 })
  await stroke(ipad, second, { x: 30, y: -12 })
  await expect(ipad.locator('.tl-shape[data-shape-type="draw"]')).toHaveCount(2)
  await ipad.getByRole('button', { name: 'Pen', exact: true }).click()
}

// The strokes as drawn on the screen, the upper one first.
const shape_boxes = (page: Page) =>
  page.locator('.tl-shape[data-shape-type="draw"]').evaluateAll((shapes) =>
    shapes
      .map((shape) => {
        const box = shape.querySelector('path')!.getBoundingClientRect()
        return { id: shape.getAttribute('data-shape-id')!, right: box.right, top: box.top }
      })
      .sort((a, b) => a.top - b.top),
  )

test('comments are pinned to shapes, follow them, and are sent as one message', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, stage, bound }) => {
    await two_strokes(ipad)
    await expect(add(ipad)).toHaveCount(0)
    await expect(tray(ipad)).toHaveCount(0)

    // Select the first stroke: the button sits at its corner, and opens a focused box there.
    await tap_pen(ipad, { x: first.x + 45, y: first.y + 18 })
    await expect(add(ipad)).toBeVisible()

    // With the pen picked up the selection is out of sight, and so is the button.
    const pen = ipad.getByRole('button', { name: 'Pen', exact: true })
    await pen.click()
    await expect(add(ipad)).toHaveCount(0)
    await pen.click()
    await add(ipad).tap()
    await expect(box_field(ipad)).toBeFocused()
    await ipad.screenshot({ path: test.info().outputPath('box.png') })
    await box_field(ipad).fill('Make this\nbolder')
    await box_field(ipad).press('Enter')
    await expect(box_field(ipad)).toHaveCount(0)
    await expect(marker(ipad, 1)).toHaveAccessibleName('Comment 1: Make this bolder')
    await expect(marker(ipad, 1)).toHaveAttribute('aria-pressed', 'true')
    await expect(add(ipad)).toHaveCount(0)
    await expect(tray(ipad)).toContainText('1 comment')

    // The marker sits just outside its stroke's top right corner.
    const [stroke_box] = await shape_boxes(ipad)
    const at = (await marker(ipad, 1).boundingBox())!
    expect(Math.abs(at.x - (stroke_box!.right + 10))).toBeLessThan(6)
    expect(Math.abs(at.y - stroke_box!.top)).toBeLessThan(6)

    // The second stroke: its comment is kept by a press elsewhere, not only by Enter or Done.
    await tap_pen(ipad, { x: second.x + 45, y: second.y - 18 })
    await expect(marker(ipad, 1)).toHaveAttribute('aria-pressed', 'false')
    await add(ipad).tap()
    await box_field(ipad).fill('Remove')
    await tap_pen(ipad, { x: 700, y: 200 })
    await expect(box_field(ipad)).toHaveCount(0)
    await expect(marker(ipad, 2)).toHaveAccessibleName('Comment 2: Remove')
    await expect(tray(ipad)).toContainText('2 comments')
    await ipad.screenshot({ path: test.info().outputPath('markers.png') })

    // A reload keeps both.
    await ipad.reload()
    await expect(marker(ipad, 1)).toBeVisible()
    await expect(marker(ipad, 2)).toBeVisible()

    // Markers follow their shapes when the canvas moves.
    const before = (await marker(ipad, 2).boundingBox())!
    await ipad.mouse.move(600, 600)
    await ipad.mouse.wheel(60, 90)
    await expect.poll(async () => (await marker(ipad, 2).boundingBox())!.y).toBe(before.y - 90)
    expect((await marker(ipad, 2).boundingBox())!.x).toBe(before.x - 60)

    // A marker opens its comment: Escape leaves it as it was, Done changes it.
    await marker(ipad, 2).tap()
    await expect(box_field(ipad)).toHaveValue('Remove')
    await box_field(ipad).fill('Never mind')
    await box_field(ipad).press('Escape')
    await expect(marker(ipad, 2)).toHaveAccessibleName('Comment 2: Remove')
    await marker(ipad, 2).tap()
    await box_field(ipad).fill('Remove this one')
    await ipad.getByRole('button', { name: 'Done', exact: true }).tap()
    await expect(marker(ipad, 2)).toHaveAccessibleName('Comment 2: Remove this one')

    // Nothing has been sent yet.
    expect(bound('poll').events).toEqual([])
    await send(ipad).tap()
    await expect(tray(ipad)).toHaveText('Sent')
    await expect(marker(ipad, 1)).toHaveCount(0)
    await expect(tray(ipad)).toHaveCount(0)

    const [event] = bound('poll').events
    const comments = comments_parse(event.text)!
    expect(comments.map((comment) => comment.text)).toEqual(['Make this bolder', 'Remove this one'])
    const ids = (await shape_boxes(ipad)).map((shape) => shape.id)
    expect(comments.map((comment) => comment.ids)).toEqual([[ids[0]], [ids[1]]])
    expect(event.selection.ids).toEqual([...ids].sort())
    const delivered = event.selected_shapes.map((shape: { id: string }) => shape.id)
    expect(delivered).toEqual([...ids].sort())
    expect(event.include_sketch).toBe(false)

    // Both chats read it as the numbered list it was.
    for (const page of [ipad, stage]) {
      await chat_open(page)
      const slip = mine(page, 'Make this bolder')
      await expect(slip.getByRole('listitem')).toHaveText(['1Make this bolder', '2Remove this one'])
      await expect(slip).not.toContainText('shape:')
    }

    await ipad.screenshot({ path: test.info().outputPath('sent.png') })
    await sketch_open(ipad)
  })
})

test('a comment is removed, markers renumber, and a lost Mac holds the Send', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, bound, cli }) => {
    await two_strokes(ipad)

    for (const [at, words] of [
      [{ x: first.x + 45, y: first.y + 18 }, 'One'],
      [{ x: second.x + 45, y: second.y - 18 }, 'Two'],
    ] as const) {
      await tap_pen(ipad, at)
      await add(ipad).tap()
      await box_field(ipad).fill(words)
      await box_field(ipad).press('Enter')
    }

    // Both strokes together are a third set of shapes, with a comment of its own.
    await ipad.keyboard.press('Escape')
    await stroke(ipad, { x: 250, y: 250 }, { x: 125, y: 105 })
    await add(ipad).tap()
    await box_field(ipad).fill('Align these')
    await box_field(ipad).press('Enter')
    await expect(tray(ipad)).toContainText('3 comments')

    // Deleting the first renumbers the rest. An emptied comment is deleted too.
    await marker(ipad, 1).tap()
    await ipad.getByRole('button', { name: 'Delete comment' }).tap()
    await expect(marker(ipad, 1)).toHaveAccessibleName('Comment 1: Two')
    await expect(marker(ipad, 2)).toHaveAccessibleName('Comment 2: Align these')
    await marker(ipad, 1).tap()
    await box_field(ipad).fill(' ')
    await box_field(ipad).press('Enter')
    await expect(marker(ipad, 1)).toHaveAccessibleName('Comment 1: Align these')
    await expect(tray(ipad)).toContainText('1 comment')

    // A shape erased takes its part of the comment; Undo brings it back.
    await ipad.getByRole('button', { name: 'Eraser', exact: true }).click()
    await tap_pen(ipad, { x: first.x + 45, y: first.y + 18 })
    await expect(ipad.locator('.tl-shape[data-shape-type="draw"]')).toHaveCount(1)
    await expect(marker(ipad, 1)).toBeVisible()
    await ipad.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(ipad.locator('.tl-shape[data-shape-type="draw"]')).toHaveCount(2)

    // With the Mac gone the comments wait, and say why.
    expect(cli('stop').status).toBe('success')
    await expect(tray(ipad)).toContainText('Lost the Mac')
    await expect(send(ipad)).toBeDisabled()
    await ipad.screenshot({ path: test.info().outputPath('held.png') })
    expect(bound('poll').code).toBe('not_running')
  })
})

// One comment on the upper stroke, written and kept.
async function comment_first(ipad: Page, words: string) {
  await tap_pen(ipad, { x: first.x + 45, y: first.y + 18 })
  await add(ipad).tap()
  await box_field(ipad).fill(words)
  await box_field(ipad).press('Enter')
  await expect(marker(ipad, 1)).toBeVisible()
}

test('an unconfirmed Send leaves the chat field alone, and a refusal brings the comments back', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, bound }) => {
    await two_strokes(ipad)

    // The chat field holds its own words and a picture, which no comment may disturb.
    await chat_open(ipad)
    await field(ipad).fill('Unrelated words')
    const chooser = ipad.waitForEvent('filechooser')
    await selection_button(ipad).click()
    await ipad.getByRole('menuitem', { name: /Add a picture/ }).click()
    await (await chooser).setFiles({
      name: 'shot.png',
      mimeType: 'image/png',
      buffer: screen_quarters(320, 240),
    })
    const attached = 'Inspect attachment: Picture · 320 × 240'
    await expect(selection_button(ipad)).toHaveAccessibleName(attached)
    await sketch_open(ipad)
    await comment_first(ipad, 'Bolder')

    // The reply is lost: the comments are the request's now, and wait in the chat.
    const post = '**/event/v2?*'
    await ipad.route(post, (route) => route.abort(), { times: 1 })
    await send(ipad).tap()
    await expect(tray(ipad)).toHaveText('Not confirmed. Open the chat to send again.')
    await expect(marker(ipad, 1)).toHaveCount(0)
    await chat_open(ipad)
    await expect(field(ipad)).toHaveValue('Unrelated words')

    // Sent again and refused, they return to the canvas; the field is as it was.
    await ipad.route(
      post,
      (route) =>
        route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'Refused for the test.' }),
        }),
      { times: 1 },
    )
    await ipad.getByRole('button', { name: 'Send again' }).tap()
    await expect(ipad.getByRole('button', { name: 'Send again' })).toHaveCount(0)
    await expect(field(ipad)).toHaveValue('Unrelated words')
    await expect(selection_button(ipad)).toHaveAccessibleName(attached)
    await sketch_open(ipad)
    await expect(marker(ipad, 1)).toHaveAccessibleName('Comment 1: Bolder')
    await expect(tray(ipad)).toContainText('Refused for the test.')
    expect(bound('poll').events).toEqual([])

    // Lost again, then sent again and taken: one message, and still the field is as it was.
    await ipad.route(post, (route) => route.abort(), { times: 1 })
    await send(ipad).tap()
    await expect(marker(ipad, 1)).toHaveCount(0)
    await chat_open(ipad)
    await ipad.getByRole('button', { name: 'Send again' }).tap()
    await expect(ipad.getByRole('button', { name: 'Send again' })).toHaveCount(0)
    await expect(field(ipad)).toHaveValue('Unrelated words')
    await expect(selection_button(ipad)).toHaveAccessibleName(attached)
    const events = bound('poll').events
    expect(events).toHaveLength(1)
    expect(comments_parse(events[0].text)?.[0]?.text).toBe('Bolder')
    await sketch_open(ipad)
    await expect(marker(ipad, 1)).toHaveCount(0)
  })
})

test('comments keep apart on shared shapes, across two pages, and while the canvas moves', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, bound }) => {
    await two_strokes(ipad)
    await stroke(ipad, { x: 250, y: 250 }, { x: 125, y: 105 })
    await add(ipad).tap()
    await box_field(ipad).fill('Both')
    await box_field(ipad).press('Enter')
    await tap_pen(ipad, { x: 700, y: 200 })
    await tap_pen(ipad, { x: second.x + 45, y: second.y - 18 })
    await add(ipad).tap()
    await box_field(ipad).fill('Lower only')
    await box_field(ipad).press('Enter')

    // The upper stroke erased, both comments are about the lower one, and stay two.
    await ipad.getByRole('button', { name: 'Eraser', exact: true }).click()
    await tap_pen(ipad, { x: first.x + 45, y: first.y + 18 })
    await ipad.getByRole('button', { name: 'Eraser', exact: true }).click()
    await expect(ipad.locator('.tl-shape[data-shape-type="draw"]')).toHaveCount(1)
    await marker(ipad, 2).tap()
    await expect(box_field(ipad)).toHaveValue('Lower only')

    // The canvas moved with the box open: the box stays in the pane with its words.
    await box_field(ipad).fill('Lower only, still typing')
    await ipad.mouse.move(600, 700)
    await ipad.mouse.wheel(0, 2000)
    await expect(box_field(ipad)).toHaveValue('Lower only, still typing')
    await expect(box_field(ipad)).toBeInViewport()
    await ipad.mouse.wheel(0, -2000)
    await box_field(ipad).press('Enter')
    await expect(marker(ipad, 2)).toHaveAccessibleName('Comment 2: Lower only, still typing')
    await expect(marker(ipad, 1)).toHaveAccessibleName('Comment 1: Both')

    // A second page of the board on this device shows the same comments, and once the
    // first has sent them, has none to send again.
    const other = await ipad.context().newPage()
    await other.goto(ipad.url())
    await expect(marker(other, 2)).toBeVisible()
    await send(ipad).tap()
    await expect(marker(ipad, 1)).toHaveCount(0)
    await expect(marker(other, 1)).toHaveCount(0)
    await expect(tray(other)).toHaveCount(0)
    expect(bound('poll').events).toHaveLength(1)
    await other.close()
  })
})
