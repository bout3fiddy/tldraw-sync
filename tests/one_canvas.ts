// The board menu and camera geometry as a person sees them, without calling an editor API.

import { expect, type Locator, type Page } from '@playwright/test'
import { strip_open } from './top_strip'
import { soon } from './whiteboard_board'

// A fit leaves space on all four sides. Measure the edges, not a transformed element's
// IntersectionObserver area ratio: Chromium can round that below 1 even without clipping.
export async function expect_framed(shape: Locator) {
  await expect(shape).toBeInViewport()
  await expect
    .poll(() =>
      shape.evaluate((element) => {
        const canvas = element.closest('.tl-canvas')!.getBoundingClientRect()
        const box = element.getBoundingClientRect()
        return Math.min(
          box.left - canvas.left,
          box.top - canvas.top,
          canvas.right - box.right,
          canvas.bottom - box.bottom,
        )
      }),
    )
    .toBeGreaterThan(0)
}

// Where something is on the screen, rounded, so two readings a frame apart compare equal.
export async function box_of(page: Page, selector: string): Promise<string> {
  return soon(
    page
      .locator(selector)
      .first()
      .evaluate((element) => {
        const box = element.getBoundingClientRect()
        return [box.left, box.top, box.width, box.height]
          .map((value) => Math.round(value))
          .join(' ')
      }),
  )
}

// Waits until `selector` stops moving: a camera at rest.
export async function at_rest(page: Page, selector: string): Promise<string> {
  let last = ''
  await expect
    .poll(async () => {
      const now = await box_of(page, selector)
      const still = now === last
      last = now
      return still
    })
    .toBe(true)
  return last
}

// Runs one action from the board's own menu: the menu of the board on screen's row in the list,
// brought by a right-click as by a hold.
export async function board_menu(page: Page, item: string | RegExp) {
  await strip_open(page)
  await page.getByRole('button', { name: 'Boards', exact: true }).click()
  const rail = page.getByRole('complementary', { name: 'Boards' })
  const active = rail.locator('li', { has: page.locator('[aria-current="page"]') })
  await active.getByRole('link').click({ button: 'right' })
  await active.getByRole('menuitem', { name: item }).click()
  await expect(rail).toBeHidden()
}

// The round at the foot of the tool strip that brings the whole drawing into view.
export async function fit_drawing(page: Page) {
  const tools = page.getByRole('navigation', { name: 'Drawing tools' })
  await tools.getByRole('button', { name: 'Fit drawing' }).click()
}

// The pill beside the board's name that opens the list of the drawing's views, and closes it.
export const views_pill = (page: Page) =>
  page.getByRole('button', { name: /Views of this drawing$/ })

export async function views_open(page: Page) {
  await strip_open(page)

  if ((await views_pill(page).getAttribute('aria-expanded')) !== 'true') {
    await views_pill(page).click()
  }

  await expect(views_pill(page)).toHaveAttribute('aria-expanded', 'true')
}

export async function views_close(page: Page) {
  await strip_open(page)

  if ((await views_pill(page).getAttribute('aria-expanded')) === 'true') {
    await views_pill(page).click()
  }

  await expect(views_pill(page)).toHaveAttribute('aria-expanded', 'false')
}
