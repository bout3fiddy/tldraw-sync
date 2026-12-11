// The pen's top left is one stone, Menu, until it is pressed: then it is a strip of Boards,
// Home, the board's name and the drawing's views and pages. A journey that acts on any of those
// on the pen opens the strip first. On the stage, which keeps its row, this does nothing.

import { expect, type Page } from '@playwright/test'

export const strip_menu = (page: Page) => page.getByRole('button', { name: 'Menu', exact: true })

export async function strip_open(page: Page) {
  const boards = page.getByRole('button', { name: 'Boards', exact: true })
  await expect(strip_menu(page).or(boards)).toBeVisible()

  if (await strip_menu(page).isVisible()) await strip_menu(page).click()

  await expect(boards).toBeVisible()

  // It comes out sideways: what is measured next is measured where it comes to rest.
  const row = page.locator('.headline')
  await expect.poll(() => row.evaluate((one) => one.getAnimations().length)).toBe(0)
}
