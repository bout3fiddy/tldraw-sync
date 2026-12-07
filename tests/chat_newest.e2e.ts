// The way back to the newest message. A reader who has scrolled far up a long chat gets one
// control above the field that takes them to the bottom, and it says when an answer has come
// in below. At the newest message there is no such control.

import { expect, test, type Page } from '@playwright/test'
import { answers, board_linked, chat_send } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

// Neither end of the thread fades, with more beyond it or not: words are cut clean under the
// head and above the field.
const unfaded = async (page: Page) => {
  const masks = await page
    .locator('.chat__scroll')
    .evaluate((thread) => [
      getComputedStyle(thread).maskImage,
      getComputedStyle(thread).webkitMaskImage,
    ])
  expect(masks.filter((mask) => mask !== undefined && mask !== 'none')).toEqual([])
}

// How far the thread's last words are below what is in sight.
const gap = (page: Page) =>
  page
    .locator('.chat__scroll')
    .evaluate((thread) => thread.scrollHeight - thread.scrollTop - thread.clientHeight)

test('a reader scrolled up is taken to the newest message by one press', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, bound }) => {
    const long = Array.from({ length: 40 }, (_, line) => `Line ${line} of a long answer.`)
    const answer = (reply: string) => {
      const [event] = bound('poll').events
      expect(bound('ack', '--event', event.id, '--state', 'received').status).toBe('success')
      const told = bound('ack', '--event', event.id, '--state', 'updated', '--message', reply)
      expect(told).toMatchObject({ status: 'success' })
    }
    const stone = ipad.getByRole('button', { name: /newest message$/ })

    for (const round of [1, 2, 3]) {
      await chat_send(ipad, `Question ${round}`)
      answer(`Answer ${round}.\n\n${long.join('\n\n')}`)
      await expect(answers(ipad, `Answer ${round}.`)).toBeVisible()
    }

    // At the newest words nothing is offered, and they do not fade into the composer.
    await expect.poll(() => gap(ipad)).toBeLessThan(48)
    await expect(stone).toHaveCount(0)
    await unfaded(ipad)

    // Scrolled to the top, the stone waits above the field, a full touch target, round.
    await ipad.locator('.chat__scroll').evaluate((thread) => thread.scrollTo({ top: 0 }))
    await expect(stone).toHaveAccessibleName('Go to newest message')
    await unfaded(ipad)
    const box = (await stone.boundingBox())!
    const well = (await ipad.locator('.chat__composer').boundingBox())!
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44)
    expect(box.y + box.height).toBeLessThanOrEqual(well.y)
    await ipad.screenshot({ path: test.info().outputPath('away.png') })

    // The list of chats open, the stone waits, so it never stands on the list.
    const chats = ipad.locator('[aria-controls="chat-rooms"]')
    await chats.click()
    await expect(ipad.locator('.chat__rooms')).toBeVisible()
    await expect(stone).toBeHidden()
    await chats.click()
    await expect(stone).toBeVisible()

    // An answer that comes in below is said, and the reader is left where they are.
    await chat_send(ipad, 'Question 4')
    answer('Answer 4.')
    await expect(stone).toHaveAccessibleName('New answer, go to newest message')
    await expect(stone).toHaveText('New answer')
    expect(await gap(ipad)).toBeGreaterThan(1000)
    await ipad.screenshot({ path: test.info().outputPath('fresh.png') })

    // One press, and the newest answer is in sight with the stone gone.
    await stone.click()
    await expect.poll(() => gap(ipad)).toBeLessThan(48)
    await expect(stone).toHaveCount(0)
    await expect(answers(ipad, 'Answer 4.')).toBeInViewport()
  })
})
