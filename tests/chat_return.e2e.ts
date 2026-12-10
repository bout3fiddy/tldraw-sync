// On a keyboard drawn on the screen, as a phone's, Return begins a new line and a message goes
// by Send, as in any app for messages. On 2026-12-10 the person's phone sent a message on
// Return, half written. A keyboard of the device's own still sends with Return.

import { expect, test, type Page } from '@playwright/test'
import { board_linked, chat_open, field, field_holds, mine, send_ready } from './whiteboard_board'

test.use({ trace: 'off' })

// A keyboard drawn over the foot of the page, `px` tall, as the browser tells the page of one:
// the part of the page in sight grows shorter, and the window keeps its size.
async function keyboard_shown(page: Page, px: number) {
  await page.evaluate((px) => {
    const viewport = window.visualViewport!
    const height = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(viewport), 'height')!
    const seen = () => height.get!.call(viewport) - px
    Object.defineProperty(viewport, 'height', { configurable: true, get: seen })
    viewport.dispatchEvent(new Event('resize'))
  }, px)
}

test('Return on a keyboard drawn on the screen is a new line, and Send sends', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, bound }) => {
    await chat_open(ipad)
    const box = field(ipad)
    await keyboard_shown(ipad, 320)
    await box.fill('First line')
    await box.press('End')
    await box.press('Enter')
    await box.pressSequentially('second line')
    await field_holds(box, 'First line\nsecond line')
    expect(bound('poll').events).toHaveLength(0)
    await send_ready(ipad).click()
    await field_holds(box, '')
    await expect(mine(ipad, 'second line')).toBeVisible()
    expect(bound('poll').events.map((event: { text: string }) => event.text)).toEqual([
      'First line\nsecond line',
    ])

    // A bar of shortcuts over the foot is no keyboard on the screen: Return sends.
    await keyboard_shown(ipad, 60)
    await box.fill('Sent with Return')
    await box.press('Enter')
    await field_holds(box, '')
    await expect(mine(ipad, 'Sent with Return')).toBeVisible()
  })
})
