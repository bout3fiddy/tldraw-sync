import { expect, test } from '@playwright/test'
import {
  board_linked,
  chat_open,
  draw,
  field,
  field_holds,
  select_stroke,
  send_button,
} from './whiteboard_board'

test.use({ trace: 'off' })

// Behavioral regression, also runnable against the old one-tap toggle. The same two touches
// must never attach again, even though the same shape is still selected on the canvas.
test('a second tap at Remove cannot share the selection with the next note', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, bound, cli, session }) => {
    await draw(ipad)
    await select_stroke(ipad)
    await chat_open(ipad)
    await expect.poll(() => cli('status', '--session', session).shapes_count).toBe(1)
    const hash = cli('status', '--session', session).document_hash
    const slot = ipad.locator('button.chat__add')
    await slot.tap()
    const choice = ipad.getByRole('menuitem', { name: /1 selected shape/ })

    if (await choice.isVisible()) await choice.tap()

    await expect(slot).toHaveAttribute('aria-pressed', 'true')
    const words = 'Keep these words, not the drawing.'
    await field(ipad).fill(words)
    const remove = ipad.getByRole('button', { name: /^Remove attachment/ })

    if (!(await remove.isVisible())) await slot.tap()

    const box = (await remove.boundingBox())!
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2
    await ipad.touchscreen.tap(x, y)
    await expect(slot).toHaveAttribute('aria-pressed', 'false')
    await ipad.touchscreen.tap(x, y)
    expect(await slot.getAttribute('aria-pressed'), 'second tap must not reattach').toBe('false')
    await field_holds(field(ipad), words)
    expect(bound('poll').events).toEqual([])
    await send_button(ipad).tap()
    await field_holds(field(ipad), '')
    const [event] = bound('poll').events
    expect(event).toMatchObject({ include_sketch: false, text: words })

    for (const key of ['selection', 'selected_shapes', 'crop'])
      expect(event).not.toHaveProperty(key)

    expect(cli('status', '--session', session).document_hash).toBe(hash)
    await slot.tap()
    await expect(choice).toBeEnabled()
  })
})
