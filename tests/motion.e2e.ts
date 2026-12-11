// Motion on the board, as the person asked for it: what opens, closes, arrives and leaves moves
// at one set of timings rather than coming and going at once, a row of work glides into its
// answer, and a finger can pull the chat and the list of boards away. Where the reader asks
// for stillness, nothing moves and nothing waits on motion.

import { expect, test, type Page } from '@playwright/test'
import { answers, board_linked, chat_button, chat_open, chat_send } from './whiteboard_board'
import { strip_open } from './top_strip'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

// Every glide the page starts by script, by the class of what moves, kept on the window.
const glides_record = () => {
  const glides: string[] = []
  Object.assign(window, { glides })
  const animate = Element.prototype.animate
  Element.prototype.animate = function (this: Element, ...args: Parameters<Element['animate']>) {
    glides.push(this.className)
    return animate.apply(this, args)
  }
}

const glides = (page: Page) =>
  page.evaluate(() => (window as unknown as { glides: string[] }).glides.slice())

const drawer_state = (page: Page) =>
  page.locator('.drawer').evaluate((one) => ({
    leaving: one.hasAttribute('data-leaving'),
    moving: one.getAnimations().length,
    pull: one.style.getPropertyValue('--pull'),
    pulling: one.hasAttribute('data-pulling'),
  }))

// A press on the chat's edge, drawn `by` px to the right in small slow steps, then let go.
async function edge_pull(page: Page, by: number, step_ms: number) {
  const edge = (await page.getByRole('separator', { name: 'Chat width' }).boundingBox())!
  const at = { x: edge.x + edge.width / 2, y: edge.y + edge.height / 2 }
  await page.mouse.move(at.x, at.y)
  await page.mouse.down()
  const steps = Math.ceil(by / 8)

  for (let step = 1; step <= steps; step++) {
    await page.mouse.move(at.x + (by * step) / steps, at.y)
    await page.waitForTimeout(step_ms)
  }
}

test('the chat slides away when closed, and its edge pulls it away', async ({ browser }) => {
  await board_linked(browser, async ({ ipad }) => {
    await chat_open(ipad)
    const width = await ipad.locator('.drawer').evaluate((one) => one.offsetWidth)

    // Closed, it leaves rather than vanishes: still there and moving, then gone.
    await chat_button(ipad).click()
    const closing = await drawer_state(ipad)
    expect(closing.leaving).toBe(true)
    expect(closing.moving).toBeGreaterThan(0)
    await expect(ipad.locator('.drawer')).toHaveCount(0)

    // Pulled past its narrowest, it follows the finger; let go short and slowly, it goes back.
    await chat_open(ipad)
    await edge_pull(ipad, width - 320 + 48, 40)
    const pulled = await drawer_state(ipad)
    expect(pulled.pulling).toBe(true)
    expect(parseFloat(pulled.pull)).toBeGreaterThan(30)
    await ipad.mouse.up()
    await expect(chat_button(ipad)).toHaveAttribute('aria-expanded', 'true')
    await expect.poll(() => drawer_state(ipad)).toMatchObject({ pulling: false, pull: '' })
    await expect.poll(() => drawer_state(ipad)).toMatchObject({ moving: 0 })

    // That pull was a resize to the narrowest as well. Pulled far, the chat is put away from
    // where the finger left it, and the width it had is kept, not the one the pull showed.
    const narrowest = await ipad.locator('.drawer').evaluate((one) => one.offsetWidth)
    expect(narrowest).toBe(320)
    await ipad.getByRole('separator', { name: 'Chat width' }).press('End')
    const widest = await ipad.locator('.drawer').evaluate((one) => one.offsetWidth)
    await edge_pull(ipad, widest - 320 + 140, 16)
    await ipad.mouse.up()
    await expect(chat_button(ipad)).toHaveAttribute('aria-expanded', 'false')
    await expect(ipad.locator('.drawer')).toHaveCount(0)
    await chat_open(ipad)
    expect(await ipad.locator('.drawer').evaluate((one) => one.offsetWidth)).toBe(widest)
  })
})

test('the list of boards is pulled away to the left, and slides away', async ({ browser }) => {
  await board_linked(browser, async ({ ipad }) => {
    const boards = ipad.getByRole('complementary', { name: 'Boards' })
    const open = ipad.getByRole('button', { name: 'Boards', exact: true })
    await strip_open(ipad)
    await open.click()
    await expect(boards).toBeVisible()

    // A finger drawn to the left over the list takes it along, and let go far, puts it away.
    await boards.evaluate(async (rail) => {
      const box = rail.getBoundingClientRect()
      const y = box.top + box.height / 2
      const at = (type: string, x: number) =>
        rail.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            pointerId: 7,
            pointerType: 'touch',
            isPrimary: true,
            clientX: x,
            clientY: y,
          }),
        )
      const start = box.left + box.width - 40
      at('pointerdown', start)

      for (let step = 1; step <= 12; step++) {
        at('pointermove', start - step * 14)
        await new Promise((done) => setTimeout(done, 16))
      }

      const moved = rail.style.getPropertyValue('--pull')
      at('pointerup', start - 12 * 14)
      return moved
    })
    await expect(open).toBeVisible()
    await expect(boards).toHaveCount(0)

    // Closed from its scrim, it slides away rather than vanishing.
    await open.click()
    await expect(boards).toBeVisible()
    await ipad.locator('.rail-scrim').click({ position: { x: 700, y: 600 } })
    expect(await boards.evaluate((one) => one.hasAttribute('data-leaving'))).toBe(true)
    await expect(boards).toHaveCount(0)
  })
})

test('a row of work glides into its answer, and steps fold open and shut', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, bound }) => {
    await ipad.addInitScript(glides_record)
    await ipad.reload()
    await chat_send(ipad, 'Smooth the board.')
    const [event] = bound('poll').events
    const told = (...rest: string[]) => bound('ack', '--event', event.id, ...rest).status
    expect(told('--state', 'received')).toBe('success')
    expect(told('--state', 'working', '--message', 'Reading the motion')).toBe('success')
    const tray = ipad.getByRole('region', { name: 'At work' })
    await expect(tray.locator('.chat__task')).toHaveCount(1)
    expect(told('--state', 'working', '--message', 'Writing the fold')).toBe('success')
    await expect(tray.locator('.chat__task .chat__status')).toHaveText('Writing the fold')

    // The answer's first words: the row leaves the tray and the answer glides from it.
    expect(told('--state', 'updated', '--message', 'It moves now.')).toBe('success')
    const answer = answers(ipad, 'It moves now.')
    await expect(answer).toBeVisible()
    await expect(tray).toHaveCount(0)
    expect(await glides(ipad)).toContain('chat__answer')

    // Under the answer, the count opens into its steps and closes again, the height gliding.
    const before = (await glides(ipad)).length
    await answer.getByRole('button', { name: /^Show 2 steps/ }).click()
    const opened = answer.getByRole('button', { name: 'Hide 2 steps' })
    await expect(opened.locator('li')).toHaveCount(2)
    await opened.click()
    await expect(answer.getByRole('button', { name: /^Show 2 steps/ })).toBeVisible()
    const after = (await glides(ipad)).slice(before)
    expect(after.filter((one) => one.startsWith('grow')).length).toBeGreaterThanOrEqual(2)
  })
})

test('where the reader asks for stillness, nothing moves or waits', async ({ browser }) => {
  await board_linked(browser, async ({ ipad }) => {
    await ipad.emulateMedia({ reducedMotion: 'reduce' })
    await chat_open(ipad)
    await chat_button(ipad).click()
    // Gone at once: no leaving motion holds it on screen.
    expect(await ipad.locator('.drawer').count()).toBe(0)
  })
})
