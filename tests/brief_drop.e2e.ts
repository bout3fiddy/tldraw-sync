// A connection that drops and is back within a moment, as when an iPad tab is brought forward
// again, is not announced: a notice shown for it only flashes, unread. A Mac that stays lost
// is announced, and the notice goes as soon as it is back.

import { expect, test } from '@playwright/test'
import { board_linked, chat_open } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

test('a momentary drop shows no notice; a lost Mac does, until it is back', async ({ browser }) => {
  await board_linked(browser, async ({ ipad }) => {
    await chat_open(ipad)
    const notice = ipad.locator('.chat__notice')
    await ipad.evaluate(() => {
      const page = window as unknown as { noticed: number }
      page.noticed = 0
      new MutationObserver(() => {
        const shown = '.chat__notice, .chat__standing:not([data-present])'
        if (document.querySelector(shown)) page.noticed += 1
      }).observe(document.body, { subtree: true, childList: true })
    })

    for (let drop = 0; drop < 3; drop++) {
      await ipad.context().setOffline(true)
      await ipad.waitForTimeout(250)
      await ipad.context().setOffline(false)
      await ipad.waitForTimeout(900)
    }

    await ipad.waitForTimeout(1500)
    expect(await ipad.evaluate(() => (window as unknown as { noticed: number }).noticed)).toBe(0)

    await ipad.context().setOffline(true)
    await expect(notice).toContainText('Lost the computer')
    await ipad.context().setOffline(false)
    await expect(notice).toHaveCount(0)
  })
})
