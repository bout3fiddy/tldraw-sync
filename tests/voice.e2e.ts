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

    // The field gives way to a strip that moves with the voice, and a count of the time.
    await expect(ipad.getByRole('timer', { name: /^Recording 0:0[1-9]$/ })).toBeVisible()
    await expect(field(ipad)).toHaveCount(0)
    const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')
    await expect.poll(() => loud.count()).toBeGreaterThan(8)
    await ipad.screenshot({ path: test.info().outputPath('recording.png') })

    // Discarded, nothing is kept and the composer is as it was.
    await ipad.getByRole('button', { name: 'Discard recording' }).click()
    await expect(field(ipad)).toBeVisible()
    await expect(ipad.locator('.chat__take')).toHaveCount(0)
    await record.click()
    await expect.poll(() => loud.count()).toBeGreaterThan(8)
    await ipad.waitForTimeout(1200)
    await stop.click()

    // Held in its own row, drawn whole, until it is sent or let go; nothing joins it.
    const held = ipad.getByRole('group', { name: /^Voice message 0:0[1-9]$/ })
    await expect(held.locator('.chat__wave i')).not.toHaveCount(0)
    await expect(held.locator('.chat__wave i[data-quiet="false"]')).not.toHaveCount(0)
    await expect(send_button(ipad)).toBeEnabled()
    await expect(ipad.getByRole('button', { name: 'Add attachment' })).toBeDisabled()
    await ipad.screenshot({ path: test.info().outputPath('held.png') })
    await ipad.getByRole('button', { name: /^Remove voice message 0:0[1-9]$/ }).click()
    await expect(held).toHaveCount(0)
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
    await expect(mine(ipad, /Voice/).locator('.chat__wave i')).not.toHaveCount(0)
    await expect(record).toBeVisible()
    await ipad.screenshot({ path: test.info().outputPath('sent.png') })

    // The agent is told a recording came, saves exactly those bytes, and answers in text.
    const event = await read_event(root, file)
    expect(event.text).toBe('and one typed line')
    expect(event.voice.type).toBe('audio/webm')
    expect(event.voice.seconds).toBeGreaterThan(1)
    expect(event.voice.peaks.length).toBeGreaterThan(8)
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

    // Said and sent in one touch: the strip's own Send stops the recording and sends it.
    await record.click()
    await expect.poll(() => loud.count()).toBeGreaterThan(8)
    await ipad.waitForTimeout(1200)
    await ipad.screenshot({ path: test.info().outputPath('recording-send.png') })
    await ipad.getByRole('button', { name: 'Send recording' }).click()
    await expect(mine(ipad, /Voice 0:0[1-9]/)).toHaveCount(2)
    await expect(held).toHaveCount(0)
    await expect(record).toBeVisible()
    const quick = await read_event(root, file)
    expect(quick.id).not.toBe(event.id)
    expect(quick.voice.seconds).toBeGreaterThan(1)
    expect(quick.text).toBeUndefined()

    // The answer is read as it is written: its first words stand where the whole will be.
    const quickly = ['--binding', file, '--event', quick.id]
    const told = (...rest: string[]) => cli('whiteboard-ack', ...quickly, ...rest).code
    // Taken, the recording is being heard: a line stands under it. Told what was heard, the
    // words stay there, under the recording, through the answer and after it.
    expect(told('--state', 'received')).toBe('acknowledged')
    const recording = ipad.locator('.chat__mine').last()
    await expect(recording.locator('.chat__heard')).toHaveAttribute('data-hearing', 'true')
    expect(told('--state', 'received', '--heard', 'move the door left')).toBe('acknowledged')
    await expect(recording.locator('.chat__heard')).toHaveText('move the door left')
    await expect(recording.locator('.chat__heard')).toHaveAttribute('data-hearing', 'false')
    await ipad.screenshot({ path: test.info().outputPath('heard.png') })
    expect(told('--state', 'working', '--draft', 'Moving the')).toBe('acknowledged')
    const writing = ipad.locator('.chat__answer[data-writing="true"]')
    await expect(writing).toContainText('Moving the')
    await expect(writing).toHaveAttribute('aria-busy', 'true')
    expect(told('--state', 'working', '--draft', 'Moving the door left')).toBe('acknowledged')
    await expect(writing).toContainText('Moving the door left')
    await ipad.screenshot({ path: test.info().outputPath('writing.png') })
    expect(told('--state', 'updated', '--message', 'Moved the door left.')).toBe('acknowledged')
    await expect(writing).toHaveCount(0)
    await expect(answers(ipad, 'Moved the door left.')).toBeVisible()
    await expect(answers(ipad, 'Moving the door left')).toHaveCount(0)
    await expect(recording.locator('.chat__heard')).toHaveText('move the door left')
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
