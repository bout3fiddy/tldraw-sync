// A voice message: recorded where the page may use the microphone, sent as it was recorded,
// and saved by the agent the request reaches, who answers in text. The browser is given a
// make-believe microphone; nothing here transcribes. A recording may be paused and gone on
// with, and a picture attached while speaking goes with it as one message.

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
import { finger_hold } from './finger'
import {
  microphone_dead,
  microphone_fake,
  microphone_slow,
  microphone_state,
  microphone_wake,
  press_to_shown,
  say,
} from './microphone_fake'
import { screen_quarters } from './picture_file'

test.use({ trace: 'off', permissions: ['microphone'] })

test('what is said is recorded, sent, and saved by the agent that answers', async ({ browser }) => {
  await board_linked(browser, async ({ root, cli, file, ipad }) => {
    await chat_open(ipad)
    const record = ipad.getByRole('button', { name: 'Record a voice message' })
    const pause = ipad.getByRole('button', { name: 'Pause recording' })
    const go_on = ipad.getByRole('button', { name: 'Continue recording' })
    const status = ipad.locator('.chat__caption')
    await expect(record).toBeVisible()
    await expect(send_button(ipad)).toHaveCount(0)
    await record.click()
    await expect(pause).toBeVisible()

    // A row opens above the field and moves with the voice; the field and Send stay.
    await expect(ipad.getByRole('timer', { name: /^Recording 0:0[1-9]$/ })).toBeVisible()
    await expect(field(ipad)).toBeVisible()
    const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')
    await expect.poll(() => loud.count()).toBeGreaterThan(8)

    // Discarded, nothing is kept and the composer is as it was.
    await ipad.getByRole('button', { name: 'Discard recording' }).click()
    await expect(ipad.locator('.chat__take')).toHaveCount(0)
    await expect(status).toHaveCount(0)
    await record.click()
    await expect.poll(() => loud.count()).toBeGreaterThan(8)

    // A screenshot is pasted while speaking: it takes its own row and the recording goes on.
    await field(ipad).evaluate((element, base64) => {
      const data = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))
      const transfer = new DataTransfer()
      transfer.items.add(new File([data], 'Screenshot.png', { type: 'image/png' }))
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true }))
    }, screen_quarters(400, 300).toString('base64'))
    const picture = ipad.getByRole('group', { name: 'Picture · 400 × 300' })
    await expect(picture).toBeVisible()
    await expect(pause).toBeVisible()
    await ipad.screenshot({ path: test.info().outputPath('recording.png') })

    // Paused, the time and the wave stand still; gone on with, it is the same recording.
    await ipad.waitForTimeout(1200)
    await pause.click()
    const paused = ipad.getByRole('timer', { name: /^Recording paused at 0:0[1-9]$/ })
    await expect(paused).toHaveText(/^Paused · 0:0[1-9]$/)
    const bars = ipad.locator('.chat__wave[data-live="true"] i')
    const stood = await paused.textContent()
    const drawn = await loud.count()
    await field(ipad).fill('and one typed line')
    await ipad.waitForTimeout(1500)
    expect(await paused.textContent()).toBe(stood)
    expect(await loud.count()).toBe(drawn)
    await expect(bars).not.toHaveCount(0)
    await ipad.screenshot({ path: test.info().outputPath('paused.png') })
    await go_on.click()
    await expect(pause).toBeVisible()
    await expect(ipad.locator('.chat__wave[data-live="true"] b')).toHaveCount(1)
    await ipad.waitForTimeout(1200)
    await ipad.screenshot({ path: test.info().outputPath('continued.png') })

    // Each row lets only itself go: the picture leaves, the recording stays, and it is put back.
    await ipad.getByRole('button', { name: 'Remove picture' }).click()
    await expect(picture).toHaveCount(0)
    await expect(pause).toBeVisible()
    await field(ipad).evaluate((element, base64) => {
      const data = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0))
      const transfer = new DataTransfer()
      transfer.items.add(new File([data], 'Screenshot.png', { type: 'image/png' }))
      element.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true }))
    }, screen_quarters(400, 300).toString('base64'))
    await expect(picture).toBeVisible()

    // Send takes the picture, the recording and the words as one message.
    await ipad.getByRole('button', { name: 'Send recording' }).click()
    const sent = mine(ipad, /Voice 0:0[2-9]/)
    await expect(sent).toContainText('and one typed line')
    await expect(sent.getByRole('img', { name: 'Picture' })).toBeVisible()
    await expect(sent.locator('.chat__wave i')).not.toHaveCount(0)
    await expect(ipad.locator('.chat__take')).toHaveCount(0)
    await expect(record).toBeVisible()
    await ipad.screenshot({ path: test.info().outputPath('sent.png') })

    // On a narrow screen the wave gives way and the length stays whole, inside the bubble.
    const wide = ipad.viewportSize()!
    await ipad.setViewportSize({ width: 320, height: wide.height })
    const edges = await sent.evaluate((bubble) => {
      const slip = bubble.querySelector('.chat__slip')!.getBoundingClientRect()
      const length = bubble.querySelector('.chat__length')!.getBoundingClientRect()
      return { slip: slip.right, length: length.right, tall: length.height }
    })
    expect(edges.length).toBeLessThanOrEqual(edges.slip - 8)
    expect(edges.tall).toBeLessThan(30)
    await ipad.screenshot({ path: test.info().outputPath('sent-narrow.png') })
    await ipad.setViewportSize(wide)

    // The agent is told a recording came, saves exactly those bytes, and answers in text.
    const event = await read_event(root, file)
    expect(event.text).toBe('and one typed line')
    expect(event.crop).toMatchObject({ width: 400, height: 300 })
    const shown = path.join(root, 'shown.png')
    const fetched = cli('whiteboard-crop', '--binding', file, '--event', event.id, '--out', shown)
    expect(fetched.code).toBe('crop_saved')
    expect(createHash('sha256').update(fs.readFileSync(shown)).digest('hex')).toBe(
      event.crop.sha256,
    )
    expect(event.voice.type).toBe('audio/webm')
    expect(event.voice.seconds).toBeGreaterThan(2)
    expect(event.voice.seconds).toBeLessThan(6)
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

    // Said and sent in one touch: the strip's own Send stops the recording and sends it. A
    // script's tone has made the page say it only plays sound, which on an iPad withholds the
    // microphone: while recording the page says it does both, and afterwards nothing.
    type Said = { audioSession: { type: string } }
    const said = () => ipad.evaluate(() => (navigator as unknown as Said).audioSession.type)
    await ipad.evaluate(() => {
      Object.defineProperty(navigator, 'audioSession', { value: { type: 'playback' } })
    })
    await record.click()
    await expect.poll(() => loud.count()).toBeGreaterThan(8)
    expect(await said()).toBe('play-and-record')
    await ipad.waitForTimeout(1200)
    await ipad.screenshot({ path: test.info().outputPath('recording-send.png') })
    await ipad.getByRole('button', { name: 'Send recording' }).click()
    await expect(mine(ipad, /Voice 0:0[1-9]/)).toHaveCount(2)
    expect(await said()).toBe('auto')
    await expect(ipad.locator('.chat__take')).toHaveCount(0)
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
    await expect(ipad.getByRole('button', { name: 'Pause recording' })).toHaveCount(0)
  })
})

test('the recording row opens with the press, before a slow microphone has', async ({ browser }) => {
  await board_linked(browser, async ({ ipad }) => {
    await chat_open(ipad)
    await microphone_fake(ipad)
    await microphone_slow(ipad, 1500)
    const record = ipad.getByRole('button', { name: 'Record a voice message' })
    const row = ipad.getByRole('group', { name: 'Recording' })
    const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')

    // The row is there with the press: nothing moves and no time runs while it opens.
    const shown_ms = await press_to_shown(ipad, '.chat__take', () => record.click())
    console.log(`recording row ${Math.round(shown_ms)} ms after the press`)
    expect(shown_ms).toBeLessThan(100)
    await microphone_wake(ipad)
    await say(ipad, true)
    await expect(row.getByRole('timer', { name: 'Starting to record' })).toHaveText('0:00')
    await expect(loud).toHaveCount(0)
    expect(await microphone_state(ipad)).toEqual({ live: 0, asked: 1 })

    // Thrown away while it opens: the microphone that then arrives is closed.
    await row.getByRole('button', { name: 'Discard recording' }).click()
    await expect(row).toHaveCount(0)
    await ipad.waitForTimeout(1800)
    expect(await microphone_state(ipad)).toEqual({ live: 0, asked: 1 })
    await expect(ipad.getByRole('button', { name: 'Pause recording' })).toHaveCount(0)

    // A press that leaves the button before it is a press opens nothing that stays open.
    await record.hover()
    await ipad.mouse.down()
    await ipad.mouse.move(40, 40)
    await ipad.mouse.up()
    await ipad.waitForTimeout(1800)
    expect(await microphone_state(ipad)).toEqual({ live: 0, asked: 2 })
    await expect(row).toHaveCount(0)

    // Pressed again, it opens and records: one microphone, taken from the press. The one before
    // it is closed while this one opens, and does not take back what the page said of its sound.
    await ipad.evaluate(() => {
      Object.defineProperty(navigator, 'audioSession', { value: { type: 'auto' } })
    })
    const session = () =>
      ipad.evaluate(
        () => (navigator as unknown as { audioSession: { type: string } }).audioSession.type,
      )
    await record.hover()
    await ipad.mouse.down()
    await ipad.mouse.move(40, 40)
    await ipad.mouse.up()
    await ipad.waitForTimeout(700)
    await record.click()
    await expect(row.getByRole('timer', { name: 'Starting to record' })).toBeVisible()
    await expect(row.getByRole('timer', { name: /^Recording 0:0[1-9]$/ })).toBeVisible()
    await expect.poll(() => loud.count()).toBeGreaterThan(8)
    expect(await microphone_state(ipad)).toEqual({ live: 1, asked: 4 })
    expect(await session()).toBe('play-and-record')

    // One that gives nothing at all looks like one nobody speaks into: the person is told, and
    // no longer once there is sound. Quiet is not nothing.
    const told = ipad.locator('.chat__caption')
    await say(ipad, false)
    await ipad.waitForTimeout(2600)
    await expect(told).toHaveCount(0)
    await microphone_dead(ipad, true)
    await expect(told).toHaveText(/^The microphone gives no sound/)
    await ipad.screenshot({ path: test.info().outputPath('dead.png') })
    await microphone_dead(ipad, false)
    await expect(told).toHaveCount(0)
    await row.getByRole('button', { name: 'Discard recording' }).click()
    await expect.poll(async () => (await microphone_state(ipad)).live).toBe(0)
    expect(await session()).toBe('auto')

    // A finger lifts, and only then is it a click: the recording still takes the microphone
    // the finger asked for, and no other.
    await finger_hold(ipad, record, 60)
    await expect(row.getByRole('timer', { name: /^Recording 0:0[1-9]$/ })).toBeVisible()
    expect(await microphone_state(ipad)).toEqual({ live: 1, asked: 5 })
    await row.getByRole('button', { name: 'Discard recording' }).click()
    await expect.poll(async () => (await microphone_state(ipad)).live).toBe(0)
  })
})
