// The agent's marks on the canvas: the shapes it says it is working on are framed while it
// works, and the comments its answer pins are markers on their shapes, read and resolved
// there, on the iPad and on the Mac.

import { expect, test, type Page } from '@playwright/test'
import {
  answers,
  board_linked,
  chat_open,
  chat_send,
  messages,
  sketch_open,
  stroke,
} from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

const frame = (page: Page) => page.locator('.agent-marks__frame')
const note = (page: Page, n: number) =>
  page.getByRole('button', { name: new RegExp(`^Agent comment ${n}: `) })
const opened = (page: Page, n: number) =>
  page.getByRole('group', { name: `Agent comment ${n}`, exact: true })

// The strokes as drawn on the screen, the upper one first.
const shape_boxes = (page: Page) =>
  page.locator('.tl-shape[data-shape-type="draw"]').evaluateAll((shapes) =>
    shapes
      .map((shape) => {
        const box = shape.querySelector('path')!.getBoundingClientRect()
        const { left, right, top, bottom } = box
        return { id: shape.getAttribute('data-shape-id')!, left, right, top, bottom }
      })
      .sort((a, b) => a.top - b.top),
  )

test('shapes in hand are framed while the agent works, and its comments are pinned', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, stage, bound }) => {
    await stroke(ipad, { x: 300, y: 300 }, { x: 30, y: 12 })
    await stroke(ipad, { x: 520, y: 520 }, { x: 30, y: -12 })
    await expect(ipad.locator('.tl-shape[data-shape-type="draw"]')).toHaveCount(2)
    await expect
      .poll(async () => (await shape_boxes(ipad)).every((box) => box.right > 0))
      .toBe(true)
    const [upper, lower] = await shape_boxes(ipad)
    await chat_send(ipad, 'Review these')
    await sketch_open(ipad)
    const [event] = bound('poll').events
    const ack = (...args: string[]) => bound('ack', '--event', event.id, ...args)
    expect(ack('--state', 'received').status).toBe('success')
    await expect(frame(ipad)).toHaveCount(0)

    // Working on the upper stroke: it is framed, a little clear of it, with the status.
    const working = ack('--state', 'working', '--message', 'Reading this', '--at', upper!.id)
    expect(working.status).toBe('success')
    await expect(frame(ipad)).toHaveAccessibleName('Agent: Reading this')
    const around = (await frame(ipad).boundingBox())!
    expect(around.x).toBeLessThan(upper!.left)
    expect(around.y).toBeLessThan(upper!.top)
    expect(around.x + around.width).toBeGreaterThan(upper!.right)
    expect(around.y + around.height).toBeLessThan(lower!.top)
    await expect(frame(stage)).toHaveAccessibleName('Agent: Reading this')

    // The work moves on to both, and the frame with it. The chat reads the words alone.
    expect(ack('--state', 'working', '--at', `${upper!.id},${lower!.id}`).status).toBe('success')
    await expect(frame(ipad)).toHaveAccessibleName('Agent is working here')
    const both = (await frame(ipad).boundingBox())!
    expect(both.y + both.height).toBeGreaterThan(lower!.bottom)
    await ipad.screenshot({ path: test.info().outputPath('working.png') })
    expect(ack('--state', 'working', '--message', 'x', '--at', 'circle').status).toBe('failure')

    // The answer pins a comment to each stroke. The frame goes with the work.
    const ids = [upper!.id, lower!.id].sort().join(' ')
    const reply = [
      'Two things.',
      '',
      'Comments on shapes:',
      `1. [${upper!.id}] Make this bolder`,
      `2. [${ids}] These two should line up`,
    ].join('\n')
    expect(ack('--state', 'updated', '--message', reply).status).toBe('success')
    await expect(frame(ipad)).toHaveCount(0)
    await expect(frame(stage)).toHaveCount(0)

    for (const page of [ipad, stage]) {
      await expect(note(page, 1)).toHaveAccessibleName('Agent comment 1: Make this bolder')
      await expect(note(page, 2)).toBeVisible()
    }

    // A marker sits at the top left of its shapes, clear of them, and follows the canvas.
    const first = (await note(ipad, 1).boundingBox())!
    expect(first.x + first.width).toBeLessThan(upper!.left)
    expect(Math.abs(first.y - upper!.top)).toBeLessThan(6)
    await ipad.mouse.move(600, 700)
    await ipad.mouse.wheel(0, 40)
    await expect.poll(async () => (await note(ipad, 1).boundingBox())!.y).toBe(first.y - 40)

    // A press opens it to read. Resolved, it is gone from this device and stays gone.
    await note(ipad, 1).tap()
    await expect(opened(ipad, 1).locator('p')).toHaveText('Make this bolder')

    // It is headed as an answer is in the chat: a creature and a name, in the agent's colour,
    // and which of the answer's comments it is. Nothing on it is square-cut.
    await expect(opened(ipad, 1).locator('.agent-marks__head')).toContainText('1 of 2')
    await expect(opened(ipad, 1).locator('.chat__disc svg')).toBeVisible()
    await expect(note(ipad, 1)).toHaveCSS('border-radius', '50%')
    await expect(ipad.getByRole('button', { name: 'Resolve comment' }).locator('span')).toHaveCSS(
      'border-radius',
      '50%',
    )

    // Open, it lies above its marker: never over the shapes it is about.
    const reading = (await opened(ipad, 1).boundingBox())!
    expect(reading.y + reading.height).toBeLessThanOrEqual((await note(ipad, 1).boundingBox())!.y)
    await ipad.screenshot({ path: test.info().outputPath('pinned.png') })
    await ipad.getByRole('button', { name: 'Resolve comment' }).tap()
    await expect(note(ipad, 1)).toHaveCount(0)
    await expect(note(ipad, 2)).toBeVisible()
    await expect(note(stage, 1)).toBeVisible()
    await ipad.reload()
    await expect(note(ipad, 2)).toBeVisible()
    await expect(note(ipad, 1)).toHaveCount(0)

    // The chat reads the answer as its words and a numbered list, with no shape names.
    await chat_open(ipad)
    const answer = answers(ipad, 'Two things.')
    await expect(answer.getByRole('listitem')).toHaveText([
      '1Make this bolder',
      '2These two should line up · 2 shapes',
    ])
    await expect(messages(ipad)).not.toContainText('shape:')

    // Comments pinned since replace the ones before, resolved or not.
    const key = '018f1f2e-7b3c-7a11-8a22-0123456789ab'
    const fresh = `Comments on shapes:\n1. [${lower!.id}] Now this one`
    const said = bound('say', '--message', fresh, '--idempotency-key', key)
    expect(said.status).toBe('success')
    await sketch_open(ipad)
    await expect(note(ipad, 1)).toHaveAccessibleName('Agent comment 1: Now this one')
    await expect(note(ipad, 2)).toHaveCount(0)
  })
})
