// A voice message: recorded where the page may use the microphone, sent as it was recorded,
// and saved by the agent the request reaches, who answers in text. The browser is given a
// make-believe microphone; nothing here transcribes. A recording may be paused and gone on
// with, and a picture attached while speaking goes with it as one message.

import { expect, test } from '@playwright/test'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import {
  answers,
  board_linked,
  chat_button,
  chat_open,
  field,
  messages,
  mine,
  read_event,
  send_button,
} from './whiteboard_board'
import { finger_drift, finger_hold } from './finger'
import {
  microphone_dead,
  microphone_fake,
  microphone_muted,
  microphone_slow,
  microphone_state,
  microphone_wake,
  press_to_shown,
  say,
} from './microphone_fake'
import { screen_quarters } from './picture_file'
import { shot_checked } from './layout_faults'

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

    // A row opens above the field and moves with the voice; the field and Send stay. It shows
    // no clock: the wave is the recording.
    const row = ipad.locator('.chat__take:not(.chat__take--picture)')
    await expect(row).toHaveAccessibleName('Recording')
    await expect(field(ipad)).toBeVisible()
    const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')
    await expect.poll(() => loud.count()).toBeGreaterThan(8)
    await expect(row).toHaveText('')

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
    await shot_checked(ipad, 'recording.png')

    // Paused, the wave stands still; gone on with, it is the same recording.
    await ipad.waitForTimeout(1200)
    await pause.click()
    await expect(row).toHaveAccessibleName('Recording paused')
    await expect(row).toHaveText('')
    const bars = ipad.locator('.chat__wave[data-live="true"] i')
    const drawn = await loud.count()
    await field(ipad).fill('and one typed line')
    await ipad.waitForTimeout(1500)
    expect(await loud.count()).toBe(drawn)
    await expect(bars).not.toHaveCount(0)
    await shot_checked(ipad, 'paused.png')
    await go_on.click()
    await expect(pause).toBeVisible()
    await expect(ipad.locator('.chat__wave[data-live="true"] b')).toHaveCount(1)
    await ipad.waitForTimeout(1200)
    await shot_checked(ipad, 'continued.png')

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
    const sent = mine(ipad, 'and one typed line')
    await expect(sent.getByRole('button', { name: 'Open picture' })).toBeVisible()
    await expect(sent.locator('.chat__wave i')).not.toHaveCount(0)
    await expect(sent.locator('.chat__said')).toHaveText('Voice')
    await expect(sent.locator('.chat__said .visually-hidden')).toHaveText('Voice')
    await expect(ipad.locator('.chat__take')).toHaveCount(0)
    await expect(record).toBeVisible()
    await shot_checked(ipad, 'sent.png')

    // On a narrow screen the wave gives way, inside the bubble.
    const wide = ipad.viewportSize()!
    await ipad.setViewportSize({ width: 320, height: wide.height })
    const edges = await sent.evaluate((bubble) => {
      const slip = bubble.querySelector('.chat__slip')!.getBoundingClientRect()
      const wave = bubble.querySelector('.chat__said .chat__wave')!.getBoundingClientRect()
      return { slip: slip.right, wave: wave.right, tall: wave.height }
    })
    expect(edges.wave).toBeLessThanOrEqual(edges.slip - 8)
    expect(edges.tall).toBeLessThan(30)
    await shot_checked(ipad, 'sent-narrow.png')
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
    // microphone: while the chat holds one open the page says it does both, and once the chat
    // has closed, nothing.
    type Said = { audioSession: { type: string } }
    const said = () => ipad.evaluate(() => (navigator as unknown as Said).audioSession.type)
    await chat_button(ipad).click()
    await expect(field(ipad)).toHaveCount(0)
    await ipad.evaluate(() => {
      Object.defineProperty(navigator, 'audioSession', { value: { type: 'playback' } })
    })
    await chat_open(ipad)
    await expect.poll(said).toBe('play-and-record')
    await record.click()
    await expect.poll(() => loud.count()).toBeGreaterThan(8)
    expect(await said()).toBe('play-and-record')
    await ipad.waitForTimeout(1200)
    await shot_checked(ipad, 'recording-send.png')
    await ipad.getByRole('button', { name: 'Send recording' }).click()
    await expect(messages(ipad).locator('.chat__mine .chat__said')).toHaveCount(2)
    await expect.poll(said).toBe('play-and-record')
    await chat_button(ipad).click()
    await expect.poll(said).toBe('auto')
    await chat_open(ipad)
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
    expect(told('--state', 'received', '--heard', 'move the gate left')).toBe('acknowledged')
    await expect(recording.locator('.chat__heard')).toHaveText('move the gate left')
    await expect(recording.locator('.chat__heard')).toHaveAttribute('data-hearing', 'false')
    await shot_checked(ipad, 'heard.png')
    expect(told('--state', 'working', '--draft', 'Moving the')).toBe('acknowledged')
    const writing = ipad.locator('.chat__answer[data-writing="true"]')
    await expect(writing).toContainText('Moving the')
    await expect(writing).toHaveAttribute('aria-busy', 'true')
    expect(told('--state', 'working', '--draft', 'Moving the gate left')).toBe('acknowledged')
    await expect(writing).toContainText('Moving the gate left')
    await shot_checked(ipad, 'writing.png')
    expect(told('--state', 'updated', '--message', 'Moved the gate left.')).toBe('acknowledged')
    await expect(writing).toHaveCount(0)
    await expect(answers(ipad, 'Moved the gate left.')).toBeVisible()
    await expect(answers(ipad, 'Moving the gate left')).toHaveCount(0)
    await expect(recording.locator('.chat__heard')).toHaveText('move the gate left')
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

// Typing first never takes the microphone away: not on one line, and not once the words
// have grown past it.
test('the microphone stays beside words typed first, long ones too', async ({ browser }) => {
  await board_linked(browser, async ({ stage: ipad }) => {
    await chat_open(ipad)
    await microphone_fake(ipad)
    const field = ipad.getByRole('textbox')
    const record = ipad.getByRole('button', { name: 'Record a voice message' })
    await field.click()
    await ipad.keyboard.type('hello')
    await expect(record).toBeVisible()
    await ipad.keyboard.type(' this is a long message that goes on and on'.repeat(8))
    await expect(ipad.locator('.chat__plate[data-grown="true"]')).toHaveCount(1)
    await expect(record).toBeVisible()
  })
})

// On the Mac's page, which holds no microphone open between recordings (on a touch screen the
// open chat holds one: below).
test('the recording row opens with the press, before a slow microphone has', async ({ browser }) => {
  await board_linked(browser, async ({ stage: ipad }) => {
    await chat_open(ipad)
    await microphone_fake(ipad)
    await microphone_slow(ipad, 1500)
    const record = ipad.getByRole('button', { name: 'Record a voice message' })
    const row = ipad.locator('.chat__take:not(.chat__take--picture)')
    const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')

    // The row is there with the press: nothing moves while it opens.
    const shown_ms = await press_to_shown(ipad, '.chat__take', () => record.click())
    console.log(`recording row ${Math.round(shown_ms)} ms after the press`)
    expect(shown_ms).toBeLessThan(100)
    await microphone_wake(ipad)
    await say(ipad, true)
    await expect(row).toHaveAccessibleName('Starting to record')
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
    await expect(row).toHaveAccessibleName('Starting to record')
    await expect(row).toHaveAccessibleName('Recording')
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
    await shot_checked(ipad, 'dead.png')
    await microphone_dead(ipad, false)
    await expect(told).toHaveCount(0)
    await row.getByRole('button', { name: 'Discard recording' }).click()
    await expect.poll(async () => (await microphone_state(ipad)).live).toBe(0)
    expect(await session()).toBe('auto')

    // A finger lifts, and only then is it a click: the recording still takes the microphone
    // the finger asked for, and no other.
    await finger_hold(ipad, record, 60)
    await expect(row).toHaveAccessibleName('Recording')
    expect(await microphone_state(ipad)).toEqual({ live: 1, asked: 5 })
    await row.getByRole('button', { name: 'Discard recording' }).click()
    await expect.poll(async () => (await microphone_state(ipad)).live).toBe(0)

    // A finger may lift a little off the button and still click it, since the browser aims the
    // click where it came down: the recording takes the microphone the press opened.
    const box = (await record.boundingBox())!
    const [y, right] = [box.y + box.height / 2, box.x + box.width]
    await finger_drift(ipad, { x: right - 4, y }, { x: right + 4, y })
    await expect(row).toHaveAccessibleName('Recording')
    expect(await microphone_state(ipad)).toEqual({ live: 1, asked: 6 })
    await row.getByRole('button', { name: 'Discard recording' }).click()
    await expect.poll(async () => (await microphone_state(ipad)).live).toBe(0)
  })
})

// An iPad takes most of a second to open its microphone, and a press can hide only the part of
// that it lasts. While the chat is open on a touch screen it holds one open, so a press records
// as it lands. Where the browser may ask, nothing opens before the first press of each load,
// though the board has had the microphone on this device: an iPad asks again for a board saved
// to the Home Screen, and asked as the page opened. Nothing is held while the page is hidden or
// the chat closed. One the device has muted is let go at the press, and one that never opens
// holds nothing up.
test('on a touch screen the open chat holds the microphone, so a press records as it lands', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad }) => {
    await ipad.addInitScript(() => {
      const query = navigator.permissions.query.bind(navigator.permissions)
      navigator.permissions.query = (descriptor) =>
        descriptor.name === ('microphone' as PermissionName)
          ? Promise.resolve({ state: 'prompt' } as PermissionStatus)
          : query(descriptor)
    })
    const loaded = async () => {
      await ipad.reload()
      await microphone_fake(ipad)
      await microphone_slow(ipad, 1500)
      await chat_open(ipad)
    }
    const record = ipad.getByRole('button', { name: 'Record a voice message' })
    const row = ipad.locator('.chat__take:not(.chat__take--picture)')
    const state = () => microphone_state(ipad)
    const discard = () => row.getByRole('button', { name: 'Discard recording' }).click()
    const shown = (visible: boolean) =>
      ipad.evaluate((on) => {
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          get: () => (on ? 'visible' : 'hidden'),
        })
        document.dispatchEvent(new Event('visibilitychange'))
      }, visible)

    // Never given here: nothing opens until the press is a click, and the row waits for it.
    await loaded()
    await ipad.waitForTimeout(300)
    expect(await state()).toEqual({ live: 0, asked: 0 })
    await finger_hold(ipad, record, 60)
    await expect(row).toHaveAccessibleName('Starting to record')
    await expect(row).toHaveAccessibleName('Recording')
    expect(await state()).toEqual({ live: 1, asked: 1 })

    // Done with, one is opened again for the next press, which records as it lands, though
    // this microphone takes a second and a half to open.
    await discard()
    await expect.poll(state).toEqual({ live: 1, asked: 2 })
    const recording = '.chat__take[aria-label="Recording"]'
    const shown_ms = await press_to_shown(ipad, recording, () => record.click())
    console.log(`recording ${Math.round(shown_ms)} ms after the press`)
    expect(shown_ms).toBeLessThan(100)
    expect(await state()).toEqual({ live: 1, asked: 2 })
    await discard()
    await expect.poll(state).toEqual({ live: 1, asked: 3 })

    // Muted by the device while it was held: the press lets it go and records with a new one.
    await microphone_muted(ipad)
    await record.click()
    await expect(row).toHaveAccessibleName('Recording')
    expect(await state()).toEqual({ live: 1, asked: 4 })
    await discard()
    await expect.poll(state).toEqual({ live: 1, asked: 5 })

    // Hidden, the page holds nothing; shown again, it asks for one, which never comes. A press
    // waits for it only so long, asks again, and records.
    await shown(false)
    await expect.poll(state).toEqual({ live: 0, asked: 5 })
    await microphone_slow(ipad, 60_000)
    await shown(true)
    await expect.poll(state).toEqual({ live: 0, asked: 6 })
    await microphone_slow(ipad, 1500)
    await record.click()
    await expect(row).toHaveAccessibleName('Starting to record')
    await expect(row).toHaveAccessibleName('Recording', { timeout: 8000 })
    expect(await state()).toEqual({ live: 1, asked: 7 })
    await discard()
    await expect.poll(state).toEqual({ live: 1, asked: 8 })

    // Closed, the chat holds none.
    await chat_button(ipad).click()
    await expect.poll(state).toEqual({ live: 0, asked: 8 })

    // After a reload nothing opens before the press, as on the first load.
    await loaded()
    await ipad.waitForTimeout(300)
    expect(await state()).toEqual({ live: 0, asked: 0 })
  })
})

// The agent's ear is handed a voice message while it is said, as a recording it can read, and
// the message, once sent, names it: an ear that heard the start hears only what came after.
// The stand-in ear writes down each file it was given and says which it heard.
const ear_stand_in = (given: string) => `#!/bin/sh
while read -r file; do
  name=$(basename "$file")
  if command -v ffmpeg >/dev/null 2>&1; then
    ffmpeg -v error -i "$file" -f null - >/dev/null 2>&1 || name="$name undecodable"
  fi
  echo "$name" >> '${given}'
  echo "heard \${name%%.*}"
done
`

test('a voice message reaches the ear while it is said, and names it when sent', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, file, ipad }) => {
    const given = path.join(root, 'given')
    const program = path.join(root, 'stand-in-ear')
    fs.writeFileSync(program, ear_stand_in(given), { mode: 0o755 })
    const hearing = ['--transcriber', program, '--transcriber-stays']
    const args = ['src/cli/main.ts', 'whiteboard-listen', '--binding', file, '--jsonl', ...hearing]
    const ear = spawn(process.env.BUN ?? 'bun', args, {
      env: { ...process.env, BOARD_DATA_DIR: root },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    const lines = createInterface({ input: ear.stdout })[Symbol.asyncIterator]()
    const files = () => (fs.existsSync(given) ? fs.readFileSync(given, 'utf8').trim() : '')

    try {
      await chat_open(ipad)
      await ipad.getByRole('button', { name: 'Record a voice message' }).click()
      const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')
      await expect.poll(() => loud.count()).toBeGreaterThan(8)

      // Not sent yet, and heard already, as it grows: each file one the ear could read.
      const so_far = /^voice-([0-9a-f-]{36})-so-far\.webm$/m
      await expect.poll(files, { timeout: 15_000 }).toMatch(so_far)
      await ipad.waitForTimeout(1500)
      const draft = files().match(so_far)![1]!
      expect(files().split('\n').length).toBeGreaterThan(1)
      expect(files()).not.toContain('undecodable')

      // Sent, the message is whole and names the recording; the ear is handed it by that name.
      await ipad.getByRole('button', { name: 'Send recording' }).click()
      const line = JSON.parse(String((await lines.next()).value))
      expect(line.voice.early).toBe(draft)
      expect(line.transcript).toBe(`heard voice-${draft}`)
      expect(files().split('\n').at(-1)).toBe(`voice-${draft}.webm`)
      await expect(mine(ipad, 'Voice')).toHaveCount(1)
    } finally {
      ear.kill('SIGTERM')
      await once(ear, 'close')
    }
  })
})
