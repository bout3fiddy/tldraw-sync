// A board or project in the list of boards, by hand, as a finger does. Moved: held until it
// lifts, then slid up or down a few pixels at a time, watching the list, until it shows the held
// one where it should go; then let go there. Says whether the rows glided as it latched along
// the way, watched at each step: a glide is over in a moment, and on a busy machine the steps
// to the last place can take longer than the glide to the place before it.
// Held: held until it lifts, and let go where it is, which brings its menu.

import { expect, type Locator, type Page } from '@playwright/test'

export async function rail_slide(
  page: Page,
  held: Locator,
  way: 1 | -1,
  latched: Locator,
): Promise<boolean> {
  // Over the row once it has come to rest: just after the list changes its rows glide, and a
  // press where one was seen is a press on another.
  await held.hover()
  const box = await held.boundingBox()
  expect(box).not.toBeNull()
  const x = box!.x + 30
  let y = box!.y + box!.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await expect(page.locator('.rail__nav [data-held]')).toHaveCount(1)

  const nav = page.locator('.rail__nav')
  const glide_seen = () =>
    nav.evaluate((element) => {
      const glides = (motion: Animation) =>
        (motion.effect as KeyframeEffect).getKeyframes().some((frame) => frame.translate)
      return element.getAnimations({ subtree: true }).some(glides)
    })
  let gliding = false

  for (let step = 0; step < 150 && !(await latched.isVisible()); step += 1) {
    y += way * 4
    await page.mouse.move(x, y)
    await page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    )
    gliding ||= await glide_seen()
  }

  await expect(latched).toBeVisible()
  gliding ||= await glide_seen()
  await page.mouse.up()
  await expect(page.locator('.rail__nav [data-held]')).toHaveCount(0)
  return gliding
}

export async function rail_hold(page: Page, held: Locator): Promise<void> {
  // Over the row once it has come to rest, as a folded project opening glides it into place.
  await held.hover()
  await page.mouse.down()
  await expect(page.locator('.rail__nav [data-held]')).toHaveCount(1)
  await page.mouse.up()
  await expect(page.locator('.rail__nav [data-held]')).toHaveCount(0)
}
