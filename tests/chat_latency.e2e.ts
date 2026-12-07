// How soon the chat shows what the board has just learned. The board holds each page's
// question until the chat changes, so an agent's answer is on the screen as it is given, not
// at the next poll a second and a half away.

import { expect, test } from '@playwright/test'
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

// What the agent says it is doing is one line just above the composer, replaced by the next,
// as the person asked, so they see it without scrolling up. It opens into every step with its
// time, closes again, and folds to a count over the answer in the thread.
test('an agent’s steps are one line that opens into the list', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, bound }) => {
    await chat_send(ipad, 'Fix the paste while recording.')
    const [event] = bound('poll').events
    const told = (...rest: string[]) => bound('ack', '--event', event.id, ...rest).status
    expect(told('--state', 'received')).toBe('success')
    const place = ipad.getByRole('region', { name: 'At work' }).locator('.chat__dock-line')
    await expect(place).toHaveCount(1)
    await expect(place.locator('.chat__work-count')).toHaveCount(0)
    expect(told('--state', 'working', '--message', 'Reading the composer')).toBe('success')
    const line = place.getByRole('status', { name: 'Reading the composer' })
    await expect(line).toBeVisible()
    await expect(ipad.getByRole('log', { name: 'Messages' }).getByRole('status')).toHaveCount(0)
    const composer = (await ipad.locator('.chat__composer').boundingBox())!
    const docked = (await place.boundingBox())!
    expect(composer.y - (docked.y + docked.height)).toBeGreaterThanOrEqual(0)
    expect(composer.y - (docked.y + docked.height)).toBeLessThan(24)
    const count = place.getByRole('button', { name: 'Show 1 step' })
    await expect(count).toHaveText(/^1 step/)
    expect(told('--state', 'working', '--message', 'Running the browser tests')).toBe('success')
    await expect(place.getByRole('status', { name: 'Running the browser tests' })).toBeVisible()
    await expect(line).toHaveCount(0)
    await ipad.screenshot({ path: test.info().outputPath('line.png') })

    // Touching the line opens the steps in its place; touching them closes them again.
    await place.getByRole('status').click()
    const list = place.getByRole('button', { name: /^Hide \d steps$/ })
    await expect(list.locator('li')).toHaveText([
      /^\d\d:\d\dReading the composer$/,
      /^\d\d:\d\dRunning the browser tests$/,
    ])
    await expect(place.getByRole('status')).toHaveCount(0)
    // The opened steps show they close, by a caret turned up in their corner.
    const close = list.locator('.chat__steps-close')
    await expect(close).toBeVisible()
    const corner = (await close.boundingBox())!
    const card = (await list.boundingBox())!
    expect(card.x + card.width - (corner.x + corner.width)).toBeLessThan(12)
    expect(corner.y - card.y).toBeLessThan(12)
    expect(told('--state', 'working', '--message', 'Committing')).toBe('success')
    await expect(list.locator('li')).toHaveCount(3)
    await ipad.screenshot({ path: test.info().outputPath('open.png') })
    await list.press('Enter')
    await expect(place.getByRole('button', { name: 'Show 3 steps' })).toBeVisible()

    // Answered, the steps fold to a count under the answer, and still open.
    expect(told('--state', 'updated', '--message', 'Pasting no longer stops it.')).toBe('success')
    const answer = answers(ipad, 'Pasting no longer stops it.')
    await expect(ipad.getByRole('region', { name: 'At work' })).toHaveCount(0)
    const folded = answer.getByRole('button', { name: /^Show 3 steps · / })
    await expect(folded).toHaveText(/^3 steps · under a minute/)
    await ipad.screenshot({ path: test.info().outputPath('answered.png') })
    await folded.click()
    await expect(answer.getByRole('button', { name: 'Hide 3 steps' }).locator('li')).toHaveCount(3)
  })
})
