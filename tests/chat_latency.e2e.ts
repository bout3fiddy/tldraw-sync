// How soon the chat shows what the board has just learned. The board holds each page's
// question until the chat changes, so an agent's answer is on the screen as it is given, not
// at the next poll a second and a half away.

import { expect, test, type Locator } from '@playwright/test'
import { answers, board_linked, chat_open, chat_send, mine } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

// A plain poll would show an answer after 750 ms on average, and within this only two times
// in five: three in a row would pass one run in sixteen.
const shown_ms_max = 600

test('an agent’s receipt and answer reach both chats as they are given', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, bound }) => {
    await chat_open(stage)
    const waits: number[] = []

    for (const round of [1, 2, 3]) {
      await chat_send(ipad, `Question ${round}`)
      const [event] = bound('poll').events
      expect(bound('ack', '--event', event.id, '--state', 'received').status).toBe('success')
      const reply = `Answer ${round}`
      const told = bound('ack', '--event', event.id, '--state', 'updated', '--message', reply)
      const given_ms = Date.now()
      expect(told.status).toBe('success')

      for (const page of [ipad, stage]) {
        await expect(answers(page, reply)).toBeVisible()
        waits.push(Date.now() - given_ms)
      }

      // Ended: the request is in nobody's hands, and its answer's mark is ink.
      await expect(mine(stage, `Question ${round}`)).toHaveAttribute('data-state', 'updated')
      await expect(stage.locator('.chat__answer[data-writing="true"]')).toHaveCount(0)
    }

    console.log('answer shown after (ms, iPad then Mac, three rounds):', waits)
    expect(Math.max(...waits)).toBeLessThan(shown_ms_max)
  })
})

// What the agent says it is doing stands in one tray just above the composer, a row named by
// the person's words, as they asked, so they see it without scrolling up. It opens into every
// step with its time, closes again by a caret, and folds to a count over the answer.
test('an agent’s steps are one row in the tray that opens into the list', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, bound }) => {
    await chat_send(ipad, 'Fix the paste while recording.')
    const [event] = bound('poll').events
    const told = (...rest: string[]) => bound('ack', '--event', event.id, ...rest).status
    expect(told('--state', 'received')).toBe('success')
    const tray = ipad.getByRole('region', { name: 'At work' })
    const place = tray.locator('.chat__task')
    await expect(place).toHaveCount(1)
    await expect(place.locator('.chat__task-title')).toHaveText('Fix the paste while recording.')
    await expect(place.locator('.chat__work-count')).toHaveCount(0)
    expect(told('--state', 'working', '--message', 'Reading the composer')).toBe('success')
    const line = place.getByRole('status', { name: 'Reading the composer' })
    await expect(line).toBeVisible()
    await expect(ipad.getByRole('log', { name: 'Messages' }).getByRole('status')).toHaveCount(0)
    const composer = (await ipad.locator('.chat__composer').boundingBox())!
    const docked = (await tray.locator('.chat__tray').boundingBox())!
    expect(composer.y - (docked.y + docked.height)).toBeGreaterThanOrEqual(0)
    expect(composer.y - (docked.y + docked.height)).toBeLessThan(24)
    const count = place.getByRole('button', { name: 'Show 1 step' })
    await expect(count).toHaveText(/^1 step/)
    expect(told('--state', 'working', '--message', 'Running the browser tests')).toBe('success')
    await expect(place.getByRole('status', { name: 'Running the browser tests' })).toBeVisible()
    await expect(line).toHaveCount(0)
    await ipad.screenshot({ path: test.info().outputPath('line.png') })

    // Touching the row opens the steps under it, and the count turns to a caret that closes
    // them: a squircle inside the tray, not a circle against its corner.
    await place.getByRole('status').click()
    const list = place.locator('.chat__task-steps li')
    await expect(list).toHaveText([
      /^\d\d:\d\dReading the composer$/,
      /^\d\d:\d\dRunning the browser tests$/,
    ])
    const close = place.getByRole('button', { name: 'Hide 2 steps' })
    await expect(close).toBeVisible()
    await squircle_inside(close, tray.locator('.chat__tray'))
    const stop = place.getByRole('button', { name: 'Stop' })
    await squircle_inside(stop, tray.locator('.chat__tray'), true)
    expect(told('--state', 'working', '--message', 'Committing')).toBe('success')
    await expect(list).toHaveCount(3)
    await ipad.screenshot({ path: test.info().outputPath('open.png'), animations: 'disabled' })
    await place.getByRole('button', { name: 'Hide 3 steps' }).click()
    await expect(list).toHaveCount(0)
    await expect(place.getByRole('button', { name: 'Show 3 steps' })).toBeVisible()

    // Answered, the steps fold to a count under the answer, and still open, with the caret.
    expect(told('--state', 'updated', '--message', 'Pasting no longer stops it.')).toBe('success')
    const answer = answers(ipad, 'Pasting no longer stops it.')
    await expect(tray).toHaveCount(0)
    const folded = answer.getByRole('button', { name: /^Show 3 steps · / })
    await expect(folded).toHaveText(/^3 steps · under a minute/)
    await ipad.screenshot({ path: test.info().outputPath('answered.png') })
    await folded.click()
    const opened = answer.getByRole('button', { name: 'Hide 3 steps' })
    await expect(opened.locator('li')).toHaveCount(3)
    await expect(opened.locator('.chat__steps-close')).toBeVisible()
  })
})

// Four requests in hand at once: the freshest stands whole in the tray and the rest fold to
// one line that opens them all, each row named by the person's words.
test('several requests at work stand in one tray, the rest folded', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, bound }) => {
    const words = ['Add videos', 'Tidy the rail', 'Rename the stage', 'Check the paste']

    for (const one of words) await chat_send(ipad, one)

    const events = bound('poll').events
    expect(events).toHaveLength(4)

    for (const [index, event] of events.entries()) {
      const ack = (...rest: string[]) => bound('ack', '--event', event.id, ...rest).status
      expect(ack('--state', 'received')).toBe('success')
      expect(ack('--state', 'working', '--message', `Step for ${words[index]}`)).toBe('success')
    }

    const tray = ipad.getByRole('region', { name: 'At work' })
    const rows = tray.locator('.chat__task')
    await expect(rows).toHaveCount(1)
    await expect(rows.locator('.chat__task-title')).toHaveText('Check the paste')
    const fold = tray.getByRole('button', { name: '3 more at work' })
    await expect(fold).toHaveAttribute('aria-expanded', 'false')
    await expect(rows.locator('.chat__status')).toHaveText('Step for Check the paste')
    await ipad.screenshot({
      path: test.info().outputPath('tray-folded.png'),
      animations: 'disabled',
    })
    await fold.click()
    await expect(rows.locator('.chat__task-title')).toHaveText(words)
    // Unfolded, what each says it is doing stands whole at once; it is not typed out again.
    await expect(rows.locator('.chat__status')).toHaveText(words.map((one) => `Step for ${one}`), {
      timeout: 200,
    })
    await expect(tray.getByRole('button', { name: 'Show fewer' })).toBeVisible()
    await ipad.screenshot({ path: test.info().outputPath('tray-all.png'), animations: 'disabled' })

    // The tray keeps to its room and scrolls the rest.
    const room = await tray.locator('.chat__tray').evaluate((one) => one.clientHeight)
    expect(room).toBeLessThanOrEqual(400)
  })
})

// A control inside the tray turns as a squircle, or a corner well short of a circle where the
// browser has no squircle, and stands clear of the tray's edge, as the person asked: a circle
// pressed into the tray's rounded corner looked wrong to them.
async function squircle_inside(control: Locator, tray: Locator, cornered = false) {
  const shape = await control.evaluate((one) => {
    const style = getComputedStyle(one)
    const corner = style.getPropertyValue('corner-shape')
    return { radius: parseFloat(style.borderTopRightRadius), corner }
  })
  const box = (await control.boundingBox())!
  const around = (await tray.boundingBox())!
  expect(shape.corner.includes('squircle') || shape.radius < box.width / 2 - 4).toBe(true)
  const side = around.x + around.width - (box.x + box.width)
  expect(side).toBeGreaterThanOrEqual(12)

  // In the tray's corner, as far from its top as from its side: the corners are concentric.
  if (cornered) expect(Math.abs(box.y - around.y - side)).toBeLessThan(1.5)
}
