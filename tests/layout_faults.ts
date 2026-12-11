// What any screen of the app must never do, whatever it shows and at any size: a box that runs
// into another, or touches it so its edge or shadow lies over the next, or runs past the place
// that holds it, or makes the page pan sideways. The person found folded cards on Home lying on
// one another on the iPad on 2026-12-11: a rule for a fold's cards named a wrapper the fold no
// longer had, so the gap between the cards shown and the cards opened was lost. They asked for
// a test of the general case, so it is a check of every box on a screen, not of that rule.

import { expect, test, type Page } from '@playwright/test'

// Every fault on the screen now, in words, none when it is laid out right. A box is anything
// drawn as one: a shadow, a border, or a fill with round corners. Two boxes neither of which
// holds the other must stand apart, a few pixels at least, unless they lie in one row of
// controls joined on purpose; what floats (a sheet, a menu, the canvas) is left out, as is
// what is leaving.
export async function layout_faults(page: Page, scope = 'main, .bottom-sheet, .chat, .rail'): Promise<string[]> {
  return page.evaluate((scope) => {
    const faults: string[] = []
    const apart_px = 2
    const name = (node: Element) =>
      `${node.tagName.toLowerCase()}.${[...node.classList].join('.')} "${(node.textContent ?? '').trim().slice(0, 40)}"`

    const floats = (node: Element) => {
      const position = getComputedStyle(node).position
      return position === 'absolute' || position === 'fixed' || position === 'sticky'
    }

    const seen = (node: Element) => {
      const style = getComputedStyle(node)
      const rect = node.getBoundingClientRect()
      return (
        rect.width > 1 &&
        rect.height > 1 &&
        style.visibility !== 'hidden' &&
        Number(style.opacity) > 0 &&
        node.closest('[data-leaving], [data-held], .tl-container, [aria-hidden="true"]') === null
      )
    }

    const drawn = (node: Element) => {
      const style = getComputedStyle(node)
      const filled = !/rgba\(.*, 0\)|transparent/.test(style.backgroundColor)
      const round = parseFloat(style.borderTopLeftRadius) > 0
      const bordered =
        style.borderTopStyle !== 'none' &&
        parseFloat(style.borderTopWidth) > 0 &&
        style.borderBottomStyle !== 'none' &&
        parseFloat(style.borderBottomWidth) > 0
      return style.boxShadow !== 'none' || bordered || (filled && round)
    }

    const roots = [...document.querySelectorAll(scope)].filter(seen)
    const page = document.scrollingElement!

    if (page.scrollWidth > page.clientWidth + 1) faults.push('the page pans sideways')

    for (const root of roots) {
      // What overflows a box that lets it show harms nothing; a box that scrolls pans, and one
      // that clips cuts it off.
      const holds = getComputedStyle(root).overflowX !== 'visible'

      if (holds && root.scrollWidth > root.clientWidth + 1) {
        const edge = root.getBoundingClientRect().left + root.clientWidth
        const wide = [...root.querySelectorAll('*')].find(
          (node) => seen(node) && node.getBoundingClientRect().right > edge + 1,
        )
        faults.push(`${name(root)} pans sideways${wide === undefined ? '' : `: ${name(wide)}`}`)
      }

      const boxes: Element[] = []
      const walk = (node: Element) => {
        for (const child of node.children) {
          if (floats(child) || !seen(child)) continue

          if (drawn(child)) boxes.push(child)

          walk(child)
        }
      }
      walk(root)

      const outer = root.getBoundingClientRect()

      // A row that scrolls sideways, as Carry on's cards, holds more than it shows on purpose.
      const scrolls = (box: Element) => {
        for (let node = box.parentElement; node !== null && node !== root; node = node.parentElement)
          if (/auto|scroll/.test(getComputedStyle(node).overflowX)) return true

        return false
      }

      for (const box of boxes) {
        if (scrolls(box)) continue

        const rect = box.getBoundingClientRect()

        if (rect.left < outer.left - 0.5 || rect.right > outer.right + 0.5)
          faults.push(`${name(box)} runs past ${name(root)}`)
      }

      // What scrolls passes under what stays, as a thread under the chat's head: only boxes
      // that scroll together are held apart.
      const scroller = (box: Element) => {
        for (let node = box.parentElement; node !== null; node = node.parentElement)
          if (node === root || /auto|scroll/.test(getComputedStyle(node).overflowY)) return node

        return root
      }

      for (const [i, a] of boxes.entries()) {
        for (const b of boxes.slice(i + 1)) {
          if (a.contains(b) || b.contains(a) || scroller(a) !== scroller(b)) continue

          const [p, q] = [a.getBoundingClientRect(), b.getBoundingClientRect()]
          const gap = Math.max(p.left - q.right, q.left - p.right, p.top - q.bottom, q.top - p.bottom)

          if (gap >= apart_px) continue

          // Controls joined in one row on purpose, a segmented choice, share a parent and
          // a line; boxes stacked in a list never may.
          const joined =
            a.parentElement === b.parentElement &&
            Math.abs(p.top - q.top) < 0.5 &&
            Math.abs(p.bottom - q.bottom) < 0.5 &&
            gap >= -0.5

          if (joined) continue

          faults.push(
            `${name(a)} and ${name(b)} ${gap < -0.5 ? 'overlap' : 'touch'} (${gap.toFixed(1)}px apart)`,
          )
        }
      }
    }

    return faults
  }, scope)
}

// A picture of the screen for the record, once nothing on it lies over or runs past anything
// else: every journey that pictures a screen checks it so.
export async function shot_checked(page: Page, file: string) {
  await settled(page)
  expect.soft(await layout_faults(page), file).toEqual([])
  await page.screenshot({ path: test.info().outputPath(file) })
}

// Once whatever glides has come to rest, as a fold opening or rows making room; what moves for
// as long as an agent works never rests, so it is not waited on. What a finger holds is left
// out of the check: it lies over the rest on purpose.
async function settled(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() =>
        document
          .getAnimations()
          .some(
            (animation) =>
              animation.playState === 'running' &&
              animation.effect?.getTiming().iterations !== Infinity,
          ),
      ),
    )
    .toBe(false)
}
