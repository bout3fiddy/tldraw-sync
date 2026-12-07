// Moving a board or project in the list of boards by hand, as a finger does: held until it
// lifts, then slid up or down a few pixels at a time, watching the list, until it shows the held
// one where it should go; then let go there. Says whether the rows were gliding as it latched.

import { expect, type Locator, type Page } from '@playwright/test'

export async function rail_slide(
  page: Page,
  held: Locator,
  way: 1 | -1,
  latched: Locator,
): Promise<boolean> {
  const box = await held.boundingBox()
  expect(box).not.toBeNull()
  const x = box!.x + 30
  let y = box!.y + box!.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await expect(page.locator('.rail__nav [data-held]')).toHaveCount(1)

  for (let step = 0; step < 150 && !(await latched.isVisible()); step += 1) {
    y += way * 4
    await page.mouse.move(x, y)
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    )
  }

  await expect(latched).toBeVisible()
  const gliding = await page.locator('.rail__nav').evaluate((nav) => {
    const glides = (motion: Animation) =>
      (motion.effect as KeyframeEffect).getKeyframes().some((frame) => frame.translate)
    return nav.getAnimations({ subtree: true }).some(glides)
  })
  await page.mouse.up()
  await expect(page.locator('.rail__nav [data-held]')).toHaveCount(0)
  return gliding
}
