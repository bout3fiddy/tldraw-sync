// How soon the chat shows what the board has just learned. The board holds each page's
// question until the chat changes, so an agent's answer is on the screen as it is given, not
// at the next poll a second and a half away.

import { expect, test, type Locator, type Page, type Request } from '@playwright/test'
import { answers, board_linked, chat_open, chat_send, mine } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

// The question a page keeps with its board (chat?…&wait=1): when each was asked, and what
// each was answered with.
type Held = { asked_ms: number; text: string | null }

function held_watch(page: Page): Held[] {
  const held = new Map<Request, Held>()
  const seen: Held[] = []
  page.on('request', (request) => {
    if (!request.url().includes('wait=1') || !request.url().includes('/chat?')) return
    const entry = { asked_ms: Date.now(), text: null }
    held.set(request, entry)
    seen.push(entry)
  })
  page.on('response', (response) => {
    const entry = held.get(response.request())
    if (entry) void response.text().then((text) => (entry.text = text), () => {})
  })
  return seen
}

// An answer is on the screen as it is given when the question that brought it was already
// with the board: asked before the answer was given, and held until it came. A plain poll
// answers at once with nothing, and brings the answer with a question asked afterwards, a
// second and a half later. Which question brought it does not depend on the machine's speed,
// as a count of milliseconds did: a busy Mac of GitHub's once took 663 of an allowed 600.
test('an agent’s receipt and answer reach both chats as they are given', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, bound }) => {
    await chat_open(stage)
    const watched = [ipad, stage].map((page) => ({ page, held: held_watch(page) }))
    const waits: number[] = []

    for (const round of [1, 2, 3]) {
      await chat_send(ipad, `Question ${round}`)
      const [event] = bound('poll').events
      expect(bound('ack', '--event', event.id, '--state', 'received').status).toBe('success')

      // Each page has seen the receipt and asked again: that question now waits at the board.
      for (const { page, held } of watched) {
        await expect(mine(page, `Question ${round}`)).toHaveAttribute('data-state', 'received')
        await expect.poll(() => held.some((entry) => entry.text === null)).toBe(true)
      }

      const reply = `Answer ${round}`
      const given_ms = Date.now()
      const told = bound('ack', '--event', event.id, '--state', 'updated', '--message', reply)
      expect(told.status).toBe('success')

      for (const { page, held } of watched) {
        await expect(answers(page, reply)).toBeVisible()
        waits.push(Date.now() - given_ms)
        const bringing = () => held.filter((entry) => entry.text?.includes(reply))
        await expect.poll(() => bringing().length).toBeGreaterThan(0)
        const brought = bringing()
        expect(Math.min(...brought.map((entry) => entry.asked_ms))).toBeLessThanOrEqual(given_ms)
      }

      // Ended: the request is in nobody's hands, and its answer's mark is ink.
      await expect(mine(stage, `Question ${round}`)).toHaveAttribute('data-state', 'updated')
      await expect(stage.locator('.chat__answer[data-writing="true"]')).toHaveCount(0)
    }

    console.log('answer shown after (ms, iPad then Mac, three rounds):', waits)
  })
})

test('an agent’s steps are one row in the tray that opens into the list', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, bound }) => {
    await chat_send(ipad, 'Fix the paste while recording.')
    const [event] = bound('poll').events
    const told = (...rest: string[]) => bound('ack', '--event', event.id, ...rest).status
    expect(told('--state', 'received')).toBe('success')
    const tray = ipad.getByRole('region', { name: 'At work' })
    const place = tray.locator('.chat__task')
    const title = place.locator('.chat__task-title')
    const under = place.locator('.chat__task-line')
    await expect(place).toHaveCount(1)
    await expect(title).toHaveText('Fix the paste while recording.')
    await expect(under).not.toContainText('step')
    expect(told('--state', 'working', '--message', 'Reading the composer')).toBe('success')
    const line = place.getByRole('status', { name: 'Reading the composer' })
    await expect(line).toBeVisible()
    await expect(title).toHaveText('Reading the composer')
    await expect(under).toHaveText(/ · 1 step$/)
    await expect(ipad.getByRole('log', { name: 'Messages' }).getByRole('status')).toHaveCount(0)
    const composer = (await ipad.locator('.chat__composer').boundingBox())!
    const docked = (await tray.locator('.chat__tray').boundingBox())!
    expect(composer.y - (docked.y + docked.height)).toBeGreaterThanOrEqual(0)
    expect(composer.y - (docked.y + docked.height)).toBeLessThan(24)
    // The tray opens upwards, so the caret that opens the row points up.
    const turned = (button: Locator) =>
      button.locator('svg').evaluate((one) => getComputedStyle(one).transform)
    expect(await turned(place.getByRole('button', { name: 'Show 1 message' }))).toBe(
      'matrix(-1, 0, 0, -1, 0, 0)',
    )
    expect(told('--state', 'working', '--message', 'Running the browser tests')).toBe('success')
    await expect(place.getByRole('status', { name: 'Running the browser tests' })).toBeVisible()
    await expect(line).toHaveCount(0)
    await ipad.screenshot({ path: test.info().outputPath('line.png') })

    // Touching the row opens it under its head: the message it is on, then the words that open
    // its steps, and the caret turns down to close it.
    await place.getByRole('status').click()
    await expect(place.locator('.chat__task-asks li')).toHaveText([
      'Fix the paste while recording.',
    ])
    const hide = place.getByRole('button', { name: 'Hide 1 message' })
    expect(await turned(hide)).toBe('none')
    await place.getByRole('button', { name: 'Show 2 steps' }).click()
    const list = place.locator('.chat__task-steps li')
    await expect(list).toHaveText([
      /^\d\d:\d\dReading the composer$/,
      /^\d\d:\d\dRunning the browser tests$/,
    ])
    // The steps grow into place rather than appear at once; measured once they have.
    const opening = place.locator('.chat__task-steps-fold')
    expect(await opening.evaluate((one) => one.getAnimations().length)).toBeGreaterThan(0)
    await settled(opening)
    const stop = place.getByRole('button', { name: 'Stop' })
    await squircle_inside(stop, tray.locator('.chat__tray'), true)
    expect(told('--state', 'working', '--message', 'Committing')).toBe('success')
    await expect(list).toHaveCount(3)
    await ipad.screenshot({ path: test.info().outputPath('open.png'), animations: 'disabled' })
    await place.getByRole('button', { name: 'Hide 3 steps' }).click()
    await expect(place.locator('.chat__task-steps')).toBeHidden()
    await expect(place.getByRole('button', { name: 'Show 3 steps' })).toBeVisible()
    await hide.click()
    await expect(place.locator('.chat__task-asks')).toBeHidden()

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

// A tray with more than its room scrolls within its moss, and fades at an end that holds more
// rather than cut a line at its rim: the person found a scrolled tray cut its top line off at
// the edge, where its foot left room under the last. An end with nothing beyond does not fade.
// The fades stand for its scroll bar: the person saw the bar run into the tray's round ends.
test('a tray that scrolls fades at an end that holds more, not cutting its lines', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, bound }) => {
    await chat_send(ipad, 'Tidy the tray.')
    const [event] = bound('poll').events
    const told = (...rest: string[]) => bound('ack', '--event', event.id, ...rest).status
    expect(told('--state', 'received')).toBe('success')
    const many = 24

    for (let index = 1; index <= many; index++) {
      expect(told('--state', 'working', '--message', `Step ${index} of the tidy`)).toBe('success')
    }

    const tray = ipad.getByRole('region', { name: 'At work' })
    await tray.getByRole('button', { name: 'Show 1 message' }).click()
    await tray.getByRole('button', { name: `Show ${many} steps` }).click()
    await expect(tray.locator('.chat__task-steps li')).toHaveCount(many)
    await settled(tray.locator('.chat__task-fold'))
    await settled(tray.locator('.chat__task-steps-fold'))
    const moss = tray.locator('.chat__tray')
    const held = tray.locator('.chat__tray-window')
    const mask = (one: Locator) =>
      one.evaluate((node) => {
        const style = getComputedStyle(node)
        return style.maskImage || style.getPropertyValue('-webkit-mask-image')
      })
    const ends = async (before: boolean, after: boolean) => {
      await expect(held).toHaveAttribute('data-before', String(before))
      await expect(held).toHaveAttribute('data-after', String(after))
    }

    // The moss stands still and whole; only the window in it scrolls, and only it fades.
    const room = await held.evaluate((one) => ({
      shown: one.clientHeight,
      whole: one.scrollHeight,
      tray: one.parentElement!.scrollHeight - one.parentElement!.clientHeight,
      bar: getComputedStyle(one).scrollbarWidth,
    }))
    expect(room.whole).toBeGreaterThan(room.shown)
    expect(room.bar).toBe('none')
    expect(room.shown).toBeLessThanOrEqual(400)
    expect(room.tray).toBe(0)
    expect(['none', '']).toContain(await mask(moss))
    await ends(false, true)
    const at_top = await mask(held)

    await held.evaluate((one) => one.scrollTo({ top: (one.scrollHeight - one.clientHeight) / 2 }))
    await ends(true, true)
    expect(await mask(held)).not.toBe(at_top)
    await ipad.screenshot({ path: test.info().outputPath('tray-scrolled.png'), animations: 'disabled' })

    await held.evaluate((one) => one.scrollTo({ top: one.scrollHeight }))
    await ends(true, false)

    // More steps while it is open keep it measured: nothing waits below the newest yet.
    expect(told('--state', 'working', '--message', 'One more step')).toBe('success')
    await expect(tray.locator('.chat__task-steps li')).toHaveCount(many + 1)
    await ends(true, true)
  })
})

// A tray of one row holds all it has, so it does not fade: the person saw the row's second
// line, the agent and its status, fade into the composer, now and then, after sending a message.
// The row rises 10px into place as it arrives, and was measured while still below its rest.
test('a tray of one row that fits does not fade once the row has arrived', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, bound }) => {
    await chat_send(ipad, 'Check the fade.')
    const [event] = bound('poll').events
    const told = (...rest: string[]) => bound('ack', '--event', event.id, ...rest).status
    expect(told('--state', 'received')).toBe('success')
    expect(told('--state', 'working', '--message', 'Reading the tray')).toBe('success')
    const tray = ipad.getByRole('region', { name: 'At work' })
    await expect(tray.getByRole('status', { name: 'Reading the tray' })).toBeVisible()
    const held = tray.locator('.chat__tray-window')
    await settled(tray.locator('.chat__task'))
    const room = await held.evaluate((one) => ({ shown: one.clientHeight, whole: one.scrollHeight }))
    expect(room.whole).toBe(room.shown)
    await expect(held).toHaveAttribute('data-before', 'false')
    await expect(held).toHaveAttribute('data-after', 'false')
  })
})

// Four requests in the hands of one agent at once, as when the person steers it while it works:
// one row in the tray, saying what the agent did last, with one Stop; opened, it lists the
// messages oldest first and then its steps, from all four, in the order they were taken.
test('several requests to one agent stand as one row in the tray', async ({ browser }) => {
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
    await expect(rows.locator('.chat__task-line')).toHaveText(/ · 4 messages · 4 steps$/)
    await expect(rows).toHaveCount(1)
    await expect(rows.locator('.chat__status')).toHaveText('Step for Check the paste')
    await expect(tray.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(1)
    await expect(tray.getByRole('button', { name: /more at work$/ })).toHaveCount(0)
    await ipad.screenshot({
      path: test.info().outputPath('tray-folded.png'),
      animations: 'disabled',
    })
    await tray.getByRole('button', { name: 'Show 4 messages' }).click()
    await expect(rows.locator('.chat__task-asks li')).toHaveText(words)
    await tray.getByRole('button', { name: 'Show 4 steps' }).click()
    await expect(rows.locator('.chat__task-steps li span')).toHaveText(
      words.map((one) => `Step for ${one}`),
    )
    await ipad.screenshot({ path: test.info().outputPath('tray-all.png'), animations: 'disabled' })

    // The tray keeps to its room and scrolls the rest.
    const room = await tray.locator('.chat__tray').evaluate((one) => one.clientHeight)
    expect(room).toBeLessThanOrEqual(400)
  })
})

// Waits for what is moving there, such as steps growing open, to come to rest.
async function settled(moving: Locator) {
  await moving.evaluate((one) => Promise.all(one.getAnimations().map((motion) => motion.finished)))
}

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
