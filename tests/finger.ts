// A finger on a control, as the browser feels one: down at its middle, still, and up again.
// Playwright's own tap is down and up at once, and its mouse is no finger.

import type { Locator, Page } from '@playwright/test'

export async function finger_hold(page: Page, control: Locator, held_ms: number, end = 'touchEnd') {
  const box = (await control.boundingBox())!
  await finger_at(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, held_ms, end)
}

// A finger's tap on the paper at a point.
export const finger_tap = (page: Page, at: { x: number; y: number }) => finger_at(page, at, 60)

async function finger_at(
  page: Page,
  point: { x: number; y: number },
  held_ms: number,
  end = 'touchEnd',
) {
  const at = { ...point, id: 1 }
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

// A finger that comes down at one point and lifts at another, near enough to be a tap.
export async function finger_drift(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
) {
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: string, touchPoints: object[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints } as never)

  try {
    await touch('touchStart', [{ ...from, id: 1 }])
    await page.waitForTimeout(40)
    await touch('touchMove', [{ ...to, id: 1 }])
    await page.waitForTimeout(40)
    await touch('touchEnd', [])
  } finally {
    await cdp.detach()
  }
}

// A finger drawn straight up (`dy` < 0) or down from a point, a few px at a time, about as fast
// as a quick swipe, and lifted where it ends.
export async function finger_draw(page: Page, from: { x: number; y: number }, dy: number) {
  const cdp = await page.context().newCDPSession(page)
  const touch = (type: string, touchPoints: object[]) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints } as never)
  const steps = 12

  try {
    await touch('touchStart', [{ ...from, id: 1 }])

    for (let step = 1; step <= steps; step++) {
      await touch('touchMove', [{ x: from.x, y: from.y + (dy * step) / steps, id: 1 }])
      await page.waitForTimeout(16)
    }

    await touch('touchEnd', [])
  } finally {
    await cdp.detach()
  }
}

// An iPad that has met its Pencil: a finger beside the pen draws nothing, and holding nothing it
// runs the drawings (`src/client/finger.ts`). For a context's or a page's init script.
export const pencil_owned = () => localStorage.setItem('tldraw-sync.pencil', 'yes')
