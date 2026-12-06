// One agent asks another, and the person sees it in the asker's conversation as one line on
// moss: waiting with the question, then folded to who asked whom, opening in place into the
// question and the answer. The asked agent's conversation shows none of it.

import { expect, test } from '@playwright/test'
import path from 'node:path'
import { board_linked, chat_open, lanes, messages } from './whiteboard_board'

test.use({ trace: 'off' })

test('what one agent asked another shows in the asker’s conversation and opens', async ({
  browser,
}, info) => {
  await board_linked(browser, async ({ root, cli, session, ipad, file }) => {
    const second = path.join(root, 'second.json')
    const join = ['whiteboard-join', '--session', session, '--label', 'Second', '--out', second]
    expect(cli(...join).code).toBe('joined')
    const question = 'Is the hero gap 48 or 64 on a phone?'
    const key = '018f1f2e-7b3c-7a11-8a22-0123456789ab'
    const ask = ['--to', 'Second', '--message', question, '--idempotency-key', key]
    const asked = cli('whiteboard-ask', '--binding', file, ...ask)
    expect(asked.code).toBe('asked_waiting')
    const line = messages(ipad).locator('.chat__asked')
    const lane = (name: string) => lanes(ipad).filter({ hasText: name })

    await ipad.reload()
    await chat_open(ipad)
    await expect(lanes(ipad)).toHaveText(['Agent', 'Second'])
    await lane('Agent').click()
    await expect(line).toHaveCount(1)
    await expect(line).toContainText('Agent asked Second')
    await expect(line).toContainText('waiting')
    await expect(line).toContainText(question)
    await ipad.screenshot({ path: info.outputPath('asked-waiting.png') })

    // Handed to Second, naming who asked, and answered with Second's own binding.
    const polled = cli('whiteboard-poll', '--binding', second, '--protocol', '4')
    expect(JSON.stringify(polled)).toContain('"asked_by":"Agent"')
    const ack = (state: string, ...rest: string[]) =>
      cli('whiteboard-ack', '--binding', second, '--event', asked.event, '--state', state, ...rest)
    expect(ack('received').code).toBe('acknowledged')
    expect(ack('updated', '--message', '48. At 64 the name runs into the lede.').code).toBe(
      'acknowledged',
    )
    const read = cli('whiteboard-ask', '--binding', file, '--event', asked.event)
    expect(read).toMatchObject({ code: 'asked_answered', answer: expect.stringContaining('48.') })

    // Folded to who asked whom; touched, it opens into the question and the answer.
    const head = line.getByRole('button', { name: /Agent asked Second/ })
    await expect(head).toHaveAttribute('aria-expanded', 'false')
    await expect(head).toContainText('answered')
    await expect(line).not.toContainText(question)
    await ipad.screenshot({ path: info.outputPath('asked-folded.png') })
    await head.click()
    await expect(head).toHaveAttribute('aria-expanded', 'true')
    await expect(line.locator('.chat__asked-said li')).toHaveCount(2)
    await expect(line).toContainText(question)
    await expect(line).toContainText('At 64 the name runs into the lede.')
    await ipad.screenshot({ path: info.outputPath('asked-open.png') })
    await head.click()
    await expect(head).toHaveAttribute('aria-expanded', 'false')

    // Second's conversation shows none of it, and none of it is an answer to the person.
    await lane('Second').click()
    await expect(line).toHaveCount(0)
    await expect(messages(ipad).locator('.chat__answer')).toHaveCount(0)
  })
})
