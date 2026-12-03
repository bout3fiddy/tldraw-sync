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
