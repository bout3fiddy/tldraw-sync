// A finger on a control, as the browser feels one: down at its middle, still, and up again.
// Playwright's own tap is down and up at once, and its mouse is no finger.

import type { Locator, Page } from '@playwright/test'

export async function finger_hold(page: Page, control: Locator, held_ms: number, end = 'touchEnd') {
  const box = (await control.boundingBox())!
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 }
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: string, touchPoints: object[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints } as never)

  try {
    await touch('touchStart', [at])
    await page.waitForTimeout(held_ms)
    await touch(end, [])
  } finally {
    await cdp.detach()
  }
}
