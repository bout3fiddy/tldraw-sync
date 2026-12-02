// A voice message: recorded where the page may use the microphone, sent as it was recorded,
// and saved by the agent the request reaches, who answers in text. The browser is given a
// make-believe microphone; nothing here transcribes.

import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  answers,
  board_linked,
  chat_open,
  field,
  mine,
  read_event,
  send_button,
} from './whiteboard_board'

test.use({ trace: 'off', permissions: ['microphone'] })

test('what is said is recorded, sent, and saved by the agent that answers', async ({ browser }) => {
  await board_linked(browser, async ({ root, cli, file, ipad }) => {
    await chat_open(ipad)
    const record = ipad.getByRole('button', { name: 'Record a voice message' })
    const status = ipad.locator('.chat__caption')
    await expect(record).toBeVisible()
    await record.click()
    const stop = ipad.getByRole('button', { name: 'Stop recording' })
    await expect(stop).toBeVisible()
    await expect(status).toHaveText(/^Recording 0:0[1-9]$/)
    await ipad.waitForTimeout(1200)
    await ipad.screenshot({ path: test.info().outputPath('recording.png') })
    await stop.click()

    // Held as the one attachment until it is sent, and removed as any attachment is.
    await expect(status).toHaveText(/^Voice message 0:0[1-9]$/)
    await expect(send_button(ipad)).toBeEnabled()
    const held = ipad.getByRole('button', { name: /^Inspect attachment: Voice message 0:0[1-9]$/ })
    await held.click()
    await ipad.getByRole('button', { name: 'Remove attachment' }).click()
    await expect(status).toHaveCount(0)
    await expect(send_button(ipad)).toHaveCount(0)

    // With words written the place is Send's; the microphone is back when they are gone.
    await field(ipad).fill('words')
    await expect(record).toHaveCount(0)
    await expect(send_button(ipad)).toBeEnabled()
    await field(ipad).fill('')
    await record.click()
    await ipad.waitForTimeout(1500)
    await stop.click()
    await expect(held).toBeVisible()
    await field(ipad).fill('and one typed line')
    await send_button(ipad).click()
    await expect(mine(ipad, /Voice 0:0[1-9]/)).toContainText('and one typed line')
    await expect(record).toBeVisible()

    // The agent is told a recording came, saves exactly those bytes, and answers in text.
    const event = await read_event(root, file)
    expect(event.text).toBe('and one typed line')
    expect(event.voice.type).toBe('audio/webm')
    expect(event.voice.seconds).toBeGreaterThan(1)
    const saved = path.join(root, 'said.webm')
    const bound = ['--binding', file, '--event', event.id]
    const result = cli('whiteboard-voice', ...bound, '--out', saved)
    expect(result.code).toBe('voice_saved')
    const bytes = fs.readFileSync(saved)
    expect(bytes.length).toBe(event.voice.bytes)
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(event.voice.sha256)
    expect(bytes.subarray(0, 4).toString('hex')).toBe('1a45dfa3')
    expect(cli('whiteboard-ack', ...bound, '--state', 'received').code).toBe('acknowledged')
    const heard = ['--state', 'updated', '--message', 'Heard you.']
    expect(cli('whiteboard-ack', ...bound, ...heard).code).toBe('acknowledged')
    await expect(answers(ipad, 'Heard you.')).toBeVisible()
    expect(cli('whiteboard-voice', ...bound, '--out', `${saved}.again`).code).toBe(
      'voice_unavailable',
    )
  })
})

test('where the page may not use the microphone, the button says what would let it', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad }) => {
    await ipad.addInitScript(() =>
      Object.defineProperty(window, 'isSecureContext', { get: () => false }),
    )
    await ipad.reload()
    await chat_open(ipad)
    await ipad.getByRole('button', { name: 'Record a voice message' }).click()
    await expect(ipad.locator('.chat__caption')).toHaveText(/^Voice needs a secure link/)
    await expect(ipad.getByRole('button', { name: 'Stop recording' })).toHaveCount(0)
  })
})
