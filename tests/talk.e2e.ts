// Talk while sketching, in a real browser on a disposable linked board. The page is given a
// make-believe microphone the test can make speak and fall silent, and the agent's listener a
// stand-in transcriber that says which phrase's file it was given, so nothing here calls a
// speech model. Where ffmpeg is installed the stand-in also decodes every file, so a phrase
// heard before it is whole is proven to be a recording a transcriber can read.

import { expect, test, type Locator, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { hold_ms } from '../src/client/press_hold'
import { canvas_editor } from './canvas_editor'
import { finger_hold, finger_tap } from './finger'
import {
  microphone_dead,
  microphone_fake,
  microphone_slow,
  microphone_state,
  microphone_wake,
  press_to_shown,
  say,
} from './microphone_fake'
import {
  answers,
  board_linked,
  chat_open,
  field,
  mine,
  send_button,
  sketch_open,
  stroke,
  surface,
} from './whiteboard_board'

test.use({ trace: 'off', permissions: ['microphone'] })

const transcriber = `#!/bin/sh
name=$(basename "$1")
n=\${name#phrase-}
n=\${n%%.*}
case "$n" in
  *-so-far) n="\${n%-so-far} so far" ;;
esac
if command -v ffmpeg >/dev/null 2>&1; then
  if ffmpeg -v error -i "$1" -f null - >/dev/null 2>&1; then heard=heard; else heard=undecodable; fi
else
  heard=heard
fi
echo "phrase $n $heard in $(wc -c < "$1" | tr -d ' ') bytes"
`

async function shape_ids(page: Page): Promise<string[]> {
  const editor = await canvas_editor(page)
  return editor.evaluate((e) => [...e.getCurrentPageShapeIds()].sort())
}

// The agent's listener, hearing with the stand-in, and its lines as they are written.
function listener(root: string, file: string) {
  const program = path.join(root, 'stand-in-transcriber')
  fs.writeFileSync(program, transcriber, { mode: 0o755 })
  const args = ['src/cli/main.ts', 'whiteboard-listen', '--binding', file, '--jsonl']
  const child = spawn(process.env.BUN ?? 'bun', [...args, '--transcriber', program], {
    env: { ...process.env, BOARD_DATA_DIR: root },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  const stop = async () => {
    child.kill('SIGTERM')
    await once(child, 'close')
  }
  return { lines, stop }
}

// The strokes of the phrase being said, green while it is.
const green = (ipad: Page) => ipad.locator('.talk-marks path')

// The words said with something drawn, each on a thread from its ink.
const words_by_drawings = (ipad: Page) =>
  ipad.getByRole('group', { name: 'Words by their drawings' })

const pen_of = (rail: Locator) => rail.getByRole('button', { name: 'Pen', exact: true })

// Long enough to be a hold on a busy machine, and not so long as to look like a resting hand.
const talk_hold = (ipad: Page, rail: Locator) => finger_hold(ipad, pen_of(rail), hold_ms + 160)

test('what is said while sketching is seen as it is said, and sent tied to its strokes', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, cli, file, ipad }) => {
    const heard = listener(root, file)

    try {
      await microphone_fake(ipad)
      const rail = ipad.getByRole('navigation', { name: 'Drawing tools' })
      const pen = pen_of(rail)
      const strip = ipad.getByRole('log', { name: 'What you are saying' })
      const threads = words_by_drawings(ipad)
      const cards = threads.locator('.talk-thread')
      const now = threads.locator('.talk-thread[data-open="true"]')
      const rest = (await rail.boundingBox())!
      const pen_rest = (await pen.boundingBox())!

      // The listener has dialled the board and is asking for something to hear.
      await ipad.waitForTimeout(3000)

      // A tap is only a tap: it puts the pen down and takes it up, and no microphone is asked.
      await expect(pen).toHaveAttribute('aria-pressed', 'true')
      await finger_hold(ipad, pen, 40)
      await expect(pen).toHaveAttribute('aria-pressed', 'false')
      expect(await microphone_state(ipad)).toEqual({ live: 0, asked: 0 })

      // Held, it is taken up and listens. The finger lifts where it came down, on the pen, and
      // that is not a second press: the pen stays held.
      await talk_hold(ipad, rail)
      await microphone_wake(ipad)
      const talking = rail.locator('.strip__talk')
      await expect(talking).toHaveAccessibleName('Talking')

      // It shows no clock: only what is said is kept, a phrase at a time, so time spent quiet
      // or only drawing is no recording's.
      await expect(talking).toHaveText('')
      await expect(pen).toHaveAttribute('aria-pressed', 'true')
      expect(await microphone_state(ipad)).toEqual({ live: 1, asked: 1 })
      await expect(strip).toHaveCount(0)

      // The first phrase, with one stroke. Its words come while it is still being said.
      const before = await shape_ids(ipad)
      const spoken_ms = Date.now()
      await say(ipad, true)
      await stroke(ipad, { x: 300, y: 260 }, { x: 40, y: 20 })
      const [first] = (await shape_ids(ipad)).filter((id) => !before.includes(id))
      await expect(now).toContainText(/phrase 1 so far heard in \d+ bytes/)
      const lag_ms = Date.now() - spoken_ms
      console.log(`first words ${lag_ms} ms after the first sound`)
      expect(lag_ms).toBeLessThan(6000)
      await expect(green(ipad)).toHaveCount(1)

      // They hang on a thread above the stroke, tied where its ink is highest, and are not put
      // at the foot of the canvas.
      await expect(strip).toHaveCount(0)
      const tie = (await threads.locator('circle').boundingBox())!
      expect(Math.abs(tie.x + tie.width / 2 - 300)).toBeLessThan(2)
      expect(Math.abs(tie.y + tie.height / 2 - 260)).toBeLessThan(2)
      const card = (await now.boundingBox())!
      expect(Math.abs(card.y + card.height - 232)).toBeLessThan(2)
      expect(card.x).toBeLessThan(300)
      expect(card.x + card.width).toBeGreaterThan(300)

      // Its words and its stroke are the same green, and nothing else is put on the canvas.
      const stroke_color = await green(ipad).evaluate((path) => getComputedStyle(path).stroke)
      await expect(now.locator('.talk-thread__words')).toHaveCSS('color', stroke_color)
      await expect(ipad.locator('.talk-marks')).toHaveText('')

      // A pause ends it: its words fold to a pill, and both go back to what they were.
      await say(ipad, false)
      await expect(now).toHaveCount(0)
      await expect(cards).toHaveCount(1)
      await expect(cards.first()).not.toHaveCSS('color', stroke_color)
      await expect(green(ipad)).toHaveCount(0)

      // The second phrase, with a stroke of its own, on a thread of its own.
      await say(ipad, true)
      await stroke(ipad, { x: 480, y: 420 }, { x: 40, y: 30 })
      await expect(cards).toHaveCount(2)
      await expect(now).toContainText('phrase 2 so far heard')
      await expect(cards.first()).toHaveText(/^phrase 1 heard in \d+ bytes$/)

      // The Pencil writes straight through the words: a stroke begun on them is drawn.
      const words = (await now.boundingBox())!
      const through = { x: words.x + words.width / 2, y: words.y + words.height / 2 }
      const drawn = await shape_ids(ipad)
      await stroke(ipad, through, { x: 30, y: -4 })
      await expect.poll(async () => (await shape_ids(ipad)).length).toBe(drawn.length + 1)
      expect(await now.evaluate((element) => getComputedStyle(element).pointerEvents)).toBe('none')

      // The rail has grown longer and no wider, and lies clear of everything drawn and said.
      const grown = (await rail.boundingBox())!
      expect(grown).toMatchObject({ x: rest.x, y: rest.y, width: rest.width })
      expect(grown.height).toBe(rest.height + 104)
      expect(await pen.boundingBox()).toEqual(pen_rest)
      expect(grown.x + grown.width).toBeLessThan((await cards.first().boundingBox())!.x)
      await ipad.screenshot({ path: test.info().outputPath('running.png') })
      const second = (await shape_ids(ipad)).filter((id) => !before.includes(id) && id !== first)
      expect(second).toHaveLength(2)

      // Paused, nothing is heard and what is drawn belongs to no phrase.
      await rail.getByRole('button', { name: 'Pause talking' }).click()
      await expect(talking).toHaveAccessibleName('Paused')
      await expect(talking).toHaveText('')
      await stroke(ipad, { x: 300, y: 600 }, { x: 40, y: 10 })
      await expect.poll(async () => (await shape_ids(ipad)).length).toBe(before.length + 4)
      await expect(green(ipad)).toHaveCount(0)
      await ipad.waitForTimeout(1200)
      await expect(cards.filter({ hasText: 'phrase 2' })).toHaveText(/^phrase 2 heard in \d+ bytes$/)
      await ipad.screenshot({ path: test.info().outputPath('paused.png') })
      await say(ipad, false)
      await ipad.waitForTimeout(300)
      await rail.getByRole('button', { name: 'Carry on talking' }).click()
      await expect(talking).toHaveAccessibleName('Talking')

      // Stopped, the take is one draft in the chat: each phrase beside its own strokes. Its
      // microphone is closed, and the chat, open now, holds a new one for its next press.
      await rail.getByRole('button', { name: 'Stop talking' }).click()
      await expect(talking).toHaveCount(0)
      await expect.poll(() => microphone_state(ipad)).toEqual({ live: 1, asked: 2 })
      expect(await rail.boundingBox()).toEqual(rest)
      await expect(strip).toHaveCount(0)
      await expect(threads).toHaveCount(0)
      const draft = ipad.locator('.talk-draft').getByRole('group', {
        name: 'Talked while sketching',
      })
      await expect(draft.locator('.talk-card__name')).toHaveText('Talked while sketching')
      await expect(draft.locator('li')).toHaveCount(2)
      await expect(draft.locator('li').nth(0)).toHaveText(/^phrase 1 heard in \d+ bytes$/)
      await expect(draft.locator('li').nth(1)).toHaveText(/^phrase 2 heard in \d+ bytes$/)
      await expect(draft.locator('li').nth(0).locator('svg path')).toHaveCount(1)
      await expect(draft.locator('li').nth(1).locator('svg path')).toHaveCount(2)
      await expect(draft).not.toContainText('undecodable')
      await ipad.screenshot({ path: test.info().outputPath('draft.png') })

      // Sent with a line under it, it reads the same in the thread.
      await field(ipad).fill('is this the right order?')
      await send_button(ipad).click()
      await expect(field(ipad)).toHaveValue('')
      await expect(ipad.locator('.talk-draft')).toHaveCount(0)
      const sent = mine(ipad, 'is this the right order?')
      await expect(sent.getByRole('group', { name: 'Talked while sketching' })).toContainText(
        'phrase 2 heard',
      )
      await ipad.screenshot({ path: test.info().outputPath('sent.png') })

      // The agent's line carries the phrases in order, each with its words and its shapes.
      const next = await heard.lines.next()
      const event = JSON.parse(String(next.value))
      expect(event.text).toMatch(/^Talked while sketching: take [\da-f-]{36}\n\nis this the right/)
      expect(event.include_sketch).toBe(false)
      expect(event.take.id).toBe(event.text.slice(29, 65))
      expect(event.take.phrases).toHaveLength(2)
      const [one, two] = event.take.phrases
      expect(one).toMatchObject({ n: 1, start_ms: 0, ids: [first] })
      expect(one.text).toMatch(/^phrase 1 heard in \d+ bytes$/)
      expect(two).toMatchObject({ n: 2, start_ms: one.end_ms, ids: second })
      expect(two.text).toMatch(/^phrase 2 heard in \d+ bytes$/)
      expect(event.take.seconds * 1000).toBeGreaterThanOrEqual(two.end_ms - 100)

      // Each stroke has its own time within its phrase, and one was drawn after the other.
      for (const { start_ms, end_ms, ids, drawn_ms } of [one, two]) {
        expect(drawn_ms).toHaveLength(ids.length)

        for (const [from, to] of drawn_ms) {
          expect(from).toBeGreaterThanOrEqual(start_ms)
          expect(to).toBeGreaterThan(from)
          expect(to).toBeLessThanOrEqual(end_ms)
        }
      }
      const [earlier, later] = [...two.drawn_ms].sort(([a], [b]) => a - b)
      expect(earlier[1]).toBeLessThan(later[0])

      // The shapes themselves are saved by the agent, and only those the phrases name.
      const saved = path.join(root, 'take.json')
      const taken = cli('whiteboard-take', '--binding', file, '--take', event.take.id, '--out', saved)
      expect(taken).toMatchObject({ code: 'take_saved', phrases_count: 2, shapes_count: 3 })
      const kept = JSON.parse(fs.readFileSync(saved, 'utf8'))
      expect(kept.shapes.map((shape: { id: string }) => shape.id).sort()).toEqual(
        [first, ...second].sort(),
      )
      const bound = ['--binding', file, '--event', event.id]
      expect(cli('whiteboard-ack', ...bound, '--state', 'received').code).toBe('acknowledged')
      const done = ['--state', 'updated', '--message', 'Yes, that order.']
      expect(cli('whiteboard-ack', ...bound, ...done).code).toBe('acknowledged')
      await expect(answers(ipad, 'Yes, that order.')).toBeVisible()
      await expect(surface(ipad)).toBeVisible()
    } finally {
      await heard.stop()
    }
  })
})

// One short take: pressed, a stroke drawn, something said, stopped. Gives the stroke's id.
async function take_quick(ipad: Page, rail: Locator, from: { x: number; y: number }) {
  const before = await shape_ids(ipad)
  await talk_hold(ipad, rail)
  await expect(rail.locator('.strip__talk')).toHaveAccessibleName('Talking')
  await say(ipad, true)
  await stroke(ipad, from, { x: 30, y: 12 })
  await ipad.waitForTimeout(700)
  await rail.getByRole('button', { name: 'Stop talking' }).click()
  await say(ipad, false)
  const made = (await shape_ids(ipad)).filter((id) => !before.includes(id))
  expect(made).toHaveLength(1)
  return made[0]!
}

// Said while the pen is down: a press on the rail that no finger makes, so the pen stays down.
const press_quietly = (rail: Locator, name: string) =>
  rail.getByRole('button', { name }).evaluate((button) => (button as HTMLElement).click())

test('a phrase waits for what is drawn for it, and a stroke is one phrase’s', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad }) => {
    const rail = ipad.locator('.strip')
    const now = green(ipad)
    const rows = ipad.locator('.talk-draft li')
    await microphone_fake(ipad)
    await talk_hold(ipad, rail)
    await microphone_wake(ipad)
    await expect(rail.locator('.strip__talk')).toHaveAccessibleName('Talking')

    // A breath before drawing does not part the words from what is then drawn.
    await say(ipad, true)
    await ipad.waitForTimeout(400)
    await say(ipad, false)
    await ipad.waitForTimeout(1100)
    await say(ipad, true)
    await ipad.waitForTimeout(400)

    // Quiet while the pen is down, the phrase is still the one being said. The pen up, it ends.
    await stroke(ipad, { x: 300, y: 260 }, { x: 40, y: 20 }, async () => {
      await say(ipad, false)
      await ipad.waitForTimeout(1500)
      await expect(now).toHaveCount(1)
    })

    // Nor is it ended by the pen lifting between the strokes of one thing.
    for (const [drawn, x] of [420, 540].entries()) {
      await ipad.waitForTimeout(350)
      await expect(now).toHaveCount(drawn + 1)
      await stroke(ipad, { x, y: 260 }, { x: 20, y: 20 })
    }
    await expect(now).toHaveCount(3)
    await expect(now).toHaveCount(0)

    // A phrase ended under the pen keeps its stroke, and the next one does not get it too.
    await say(ipad, true)
    await stroke(ipad, { x: 300, y: 460 }, { x: 40, y: 20 }, async () => {
      await ipad.waitForTimeout(400)
      await expect(now).toHaveCount(1)
      await press_quietly(rail, 'Pause talking')
      await press_quietly(rail, 'Carry on talking')
      await expect(now).toHaveCount(0)
    })
    await ipad.waitForTimeout(400)
    await expect(now).toHaveCount(0)
    await stroke(ipad, { x: 300, y: 660 }, { x: 40, y: 20 })
    await expect(now).toHaveCount(1)
    await say(ipad, false)
    await expect(now).toHaveCount(0)

    // A microphone that gives nothing is said where the canvas says its troubles.
    await microphone_dead(ipad, true)
    await expect(ipad.getByText(/^The microphone gives no sound/)).toBeVisible()
    await microphone_dead(ipad, false)

    // Words said for a while before the hand comes in were not said of what it draws, as the
    // person found: they are a phrase of their own, said without drawing, whose tile shows a
    // voice in place of strokes. The stroke begins the next phrase, and stays green with it.
    await say(ipad, true)
    await ipad.waitForTimeout(3600)
    await stroke(ipad, { x: 500, y: 660 }, { x: 40, y: 20 })
    await expect(now).toHaveCount(1)
    await ipad.waitForTimeout(1600)
    await expect(now).toHaveCount(1)
    await rail.getByRole('button', { name: 'Stop talking' }).click()
    await say(ipad, false)
    await ipad.getByRole('button', { name: 'Show all 5' }).click()
    await expect(rows).toHaveCount(5)

    for (const [index, strokes] of [3, 1, 1].entries()) {
      await expect(rows.nth(index).locator('svg path')).toHaveCount(strokes)
    }
    await expect(rows.nth(3).locator('svg')).toHaveAttribute('width', '20')
    await expect(rows.nth(4).locator('svg path')).toHaveCount(1)
    await expect(rows.nth(4).locator('svg')).toHaveAttribute('width', '48')
    await ipad.waitForTimeout(400)
    await ipad.screenshot({ path: test.info().outputPath('phrases.png') })
  })
})

test('a finger tap on a drawing gives it what is said next, until the paper is tapped', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, file, ipad }) => {
    const heard = listener(root, file)

    try {
      await microphone_fake(ipad)
      const rail = ipad.locator('.strip')
      const threads = words_by_drawings(ipad)
      const now = threads.locator('.talk-thread[data-open="true"]')
      const said = now.locator('.talk-thread__words')
      const said_before = now.locator('.talk-thread__before')
      const strip = ipad.getByRole('log', { name: 'What you are saying' })
      await ipad.waitForTimeout(3000)
      await talk_hold(ipad, rail)
      await microphone_wake(ipad)
      await expect(rail.locator('.strip__talk')).toHaveAccessibleName('Talking')

      // A figure, said with, and a long arrow, said with: a thread each.
      const before = await shape_ids(ipad)
      await say(ipad, true)
      await stroke(ipad, { x: 300, y: 300 }, { x: 10, y: 40 })
      const [figure] = (await shape_ids(ipad)).filter((id) => !before.includes(id))
      await expect(said).toContainText('phrase 1 so far')
      await say(ipad, false)
      await expect(now).toHaveCount(0)
      await say(ipad, true)
      await stroke(ipad, { x: 500, y: 250 }, { x: 80, y: 60 })
      const [arrow] = (await shape_ids(ipad)).filter((id) => ![...before, figure].includes(id))
      await expect(said).toContainText('phrase 2 so far')
      await say(ipad, false)
      await expect(now).toHaveCount(0)
      await expect(threads.locator('.talk-thread')).toHaveCount(2)
      const drawn = await shape_ids(ipad)

      // A finger on the paper inside the arrow's box, far from its ink, gives it nothing: the
      // person pointed there and found their words stuck to the arrow.
      await finger_tap(ipad, { x: 520, y: 350 })
      await ipad.waitForTimeout(300)
      await expect(green(ipad)).toHaveCount(0)
      await expect(now).toHaveCount(0)

      // A finger taps the figure. Nothing is drawn; its ink is green again, and its thread
      // opens on what was said of it.
      await finger_tap(ipad, { x: 310, y: 340 })
      await expect(green(ipad)).toHaveCount(1)
      await expect(said_before).toHaveText(/^phrase 1 heard in \d+ bytes$/)
      await expect(threads.locator('.talk-thread')).toHaveCount(2)
      expect(await shape_ids(ipad)).toEqual(drawn)

      // What is said next is the figure's, and so is the phrase after it, with nothing drawn.
      await say(ipad, true)
      await expect(said).toContainText('phrase 3 so far')
      await say(ipad, false)
      await expect(said_before).toHaveText(/^phrase 3 heard in \d+ bytes$/)
      await expect(green(ipad)).toHaveCount(1)
      await ipad.screenshot({ path: test.info().outputPath('tapped.png') })
      await say(ipad, true)
      await expect(said).toContainText('phrase 4 so far')
      await say(ipad, false)
      await expect(said_before).toHaveText(/^phrase 4 heard in \d+ bytes$/)

      // A tap on the paper lets go: words said with nothing drawn hang from the Chat button
      // again, for they go with the chat's message.
      await finger_tap(ipad, { x: 450, y: 640 })
      await expect(now).toHaveCount(0)
      await expect(green(ipad)).toHaveCount(0)
      await say(ipad, true)
      await expect(strip.locator('.talk-strip__row[data-now="true"]')).toContainText('phrase 5')
      await say(ipad, false)
      await expect(strip.locator('.talk-strip__row')).toHaveText(/^phrase 5 heard in \d+ bytes$/)
      expect(await shape_ids(ipad)).toEqual(drawn)

      const words = (await strip.boundingBox())!
      const chat = (await ipad.locator('.chat-toggle').boundingBox())!
      expect(Math.abs(words.x + words.width - (chat.x + chat.width))).toBeLessThan(2)
      expect(words.y - (chat.y + chat.height)).toBeGreaterThan(20)
      expect(words.y - (chat.y + chat.height)).toBeLessThan(36)
      await ipad.screenshot({ path: test.info().outputPath('hung.png') })

      // A finger on those words gives nothing to what is drawn under them.
      const middle = words.y + words.height / 2
      await rail.getByRole('button', { name: 'Pause talking' }).click()
      await stroke(ipad, { x: words.x + 20, y: middle }, { x: 40, y: 0 })
      await rail.getByRole('button', { name: 'Carry on talking' }).click()
      await finger_tap(ipad, { x: words.x + 60, y: middle })
      await ipad.waitForTimeout(300)
      await expect(green(ipad)).toHaveCount(0)
      await expect(now).toHaveCount(0)

      // The agent is told which drawing each phrase was said of.
      await rail.getByRole('button', { name: 'Stop talking' }).click()
      await field(ipad).fill('which is the figure?')
      await send_button(ipad).click()
      const event = JSON.parse(String((await heard.lines.next()).value))
      const tied = event.take.phrases.map(({ ids }: { ids: string[] }) => ids)
      expect(tied).toEqual([[figure], [arrow], [figure], [figure], []])
    } finally {
      await heard.stop()
    }
  })
})

test('a press shows at once, and several takes held are sent as one message', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, file, ipad }) => {
    const heard = listener(root, file)

    try {
      await microphone_fake(ipad)
      await microphone_slow(ipad, 1500)
      const rail = ipad.getByRole('navigation', { name: 'Drawing tools' })
      const pen = pen_of(rail)
      const talking = rail.locator('.strip__talk')
      const stop = rail.getByRole('button', { name: 'Stop talking' })
      const cards = ipad.locator('.talk-draft').getByRole('group')
      await ipad.waitForTimeout(3000)

      // The cell is grown with the press, while the microphone is still opening: there is
      // nothing to pause, and Stop is there.
      const grown_ms = await press_to_shown(ipad, '.strip__talk', () => talk_hold(ipad, rail))
      console.log(`the pen's cell grown ${Math.round(grown_ms)} ms after the finger came down`)
      expect(grown_ms).toBeLessThan(hold_ms + 100)
      await microphone_wake(ipad)
      await expect(talking).toHaveAccessibleName('Starting')
      await expect(rail.getByRole('button', { name: 'Pause talking' })).toBeDisabled()
      await ipad.screenshot({ path: test.info().outputPath('starting.png') })
      expect(await microphone_state(ipad)).toEqual({ live: 0, asked: 1 })

      // Stopped while it opens: the cell folds, and the microphone that arrives is closed.
      await stop.tap()
      await expect(talking).toHaveCount(0)
      await ipad.waitForTimeout(1800)
      expect(await microphone_state(ipad)).toEqual({ live: 0, asked: 1 })
      await expect(cards).toHaveCount(0)

      // Lifted between a tap and a hold, or taken away by the system, the microphone that was
      // asked for is closed and nothing starts.
      await finger_hold(ipad, pen, hold_ms - 90)
      await finger_hold(ipad, pen, hold_ms - 90, 'touchCancel')
      await ipad.waitForTimeout(1800)
      await expect(talking).toHaveCount(0)
      expect((await microphone_state(ipad)).live).toBe(0)
      const { asked } = await microphone_state(ipad)

      // A stroke drawn while the microphone opens belongs to the first phrase.
      const before = await shape_ids(ipad)
      await talk_hold(ipad, rail)
      await expect(talking).toHaveAccessibleName('Starting')
      await stroke(ipad, { x: 150, y: 200 }, { x: 40, y: 20 })
      const [early] = (await shape_ids(ipad)).filter((id) => !before.includes(id))
      await expect(talking).toHaveAccessibleName('Starting')
      await expect(green(ipad)).toHaveCount(1)
      await expect(talking).toHaveAccessibleName('Talking')
      expect(await microphone_state(ipad)).toEqual({ live: 1, asked: asked + 1 })
      await say(ipad, true)
      await expect(words_by_drawings(ipad)).toContainText('phrase 1')
      await stop.click()
      await say(ipad, false)
      await expect(cards).toHaveCount(1)

      // The take's microphone is closed, and the chat, opened on it, holds a new one.
      await expect.poll(() => microphone_state(ipad)).toEqual({ live: 1, asked: asked + 2 })

      // More takes while the first waits: each adds a card, in order, up to the bound.
      // The chat, closed to draw, opens again on the one just stopped.
      await microphone_slow(ipad, 0)
      await sketch_open(ipad)
      const second = await take_quick(ipad, rail, { x: 150, y: 320 })
      await expect(cards).toHaveCount(2)
      const third = await take_quick(ipad, rail, { x: 150, y: 440 })
      const fourth = await take_quick(ipad, rail, { x: 150, y: 560 })
      await expect(cards).toHaveCount(4)
      await expect(cards.nth(3)).toHaveAccessibleName('Talked while sketching 4 of 4')
      await expect.poll(async () => (await microphone_state(ipad)).live).toBe(1)
      const before_full = await microphone_state(ipad)
      await talk_hold(ipad, rail)
      const full = ipad.getByText('4 takes are waiting in the chat. Send them first.')
      await expect(full).toBeVisible()

      // Said where it can be read: on the canvas beside the open chat, clear of its controls.
      const said = (await full.boundingBox())!
      const chat = (await ipad.locator('.drawer').boundingBox())!
      const name = (await ipad.locator('.title').boundingBox())!
      expect(said.x).toBeGreaterThan(0)
      expect(said.x + said.width).toBeLessThan(chat.x)
      expect(said.y).toBeGreaterThan(name.y + name.height)
      await expect(talking).toHaveCount(0)
      expect(await microphone_state(ipad)).toEqual(before_full)

      // The newest is open and the others are a row each, with how they begin. Pressed, a row
      // opens and the open one folds.
      await expect(cards.locator('li')).toHaveCount(1)
      await expect(cards.nth(3).locator('li')).toHaveText(/^phrase 1 heard in \d+ bytes$/)
      await expect(cards.nth(0)).toHaveText(/^Take 1phrase 1 heard in \d+ bytes$/)
      await ipad.screenshot({ path: test.info().outputPath('several.png') })
      await cards.nth(0).getByRole('button', { name: 'Show take 1 of 4' }).click()
      await expect(cards.nth(0).locator('li')).toHaveCount(1)
      await expect(cards.nth(3).locator('li')).toHaveCount(0)

      // One is thrown away by its own cross; the rest go as one message with the line typed.
      await cards.nth(1).getByRole('button', { name: 'Discard take 2 of 4' }).click()
      await expect(cards).toHaveCount(3)
      await field(ipad).fill('all three of these')
      await send_button(ipad).click()
      await expect(field(ipad)).toHaveValue('')
      await expect(cards).toHaveCount(0)
      const sent = mine(ipad, 'all three of these')
      await expect(sent.getByRole('group')).toHaveCount(3)
      await expect(sent.getByRole('group').nth(2)).toContainText(/phrase 1 heard/)
      await ipad.screenshot({ path: test.info().outputPath('several-sent.png') })

      // The agent's line names them in order: `take` is the first, `takes` all of them.
      const next = await heard.lines.next()
      const event = JSON.parse(String(next.value))
      const lines = event.text.split('\n')
      expect(lines.slice(0, 3).every((line: string) => /^Talked while sketching: take /.test(line)))
        .toBe(true)
      expect(lines.slice(3)).toEqual(['', 'all three of these'])
      expect(event.takes).toHaveLength(3)
      expect(event.take).toEqual(event.takes[0])
      expect(event.takes.map((take: { id: string }) => take.id)).toEqual(
        lines.slice(0, 3).map((line: string) => line.slice(-36)),
      )
      const drawn = event.takes.map((take: { phrases: { ids: string[] }[] }) =>
        take.phrases.flatMap((phrase) => phrase.ids),
      )
      expect(drawn).toEqual([[early], [third], [fourth]])
      expect(drawn.flat()).not.toContain(second)
      expect(event.takes[0].phrases[0]).toMatchObject({ n: 1, start_ms: 0, ids: [early] })

      // On a canvas too low for the grown rail the pen still stays under the finger, and the
      // finger lifts on it and on nothing else.
      const tall = ipad.viewportSize()!
      await ipad.setViewportSize({ width: 844, height: 390 })
      await sketch_open(ipad)
      const low = await pen.boundingBox()
      await talk_hold(ipad, rail)
      await expect(talking).toHaveAccessibleName('Talking')
      expect(await pen.boundingBox()).toEqual(low)
      await stop.tap()
      await expect(talking).toHaveCount(0)
      await ipad.setViewportSize(tall)
    } finally {
      await heard.stop()
    }
  })
})

// A take and a voice message are one message, as the person tried: the microphone stays
// beside the take that waits, and Send ends the recording still open and sends them together,
// with the line typed under them.
test('a take and a voice message beside it are sent as one message', async ({ browser }) => {
  await board_linked(browser, async ({ root, file, ipad }) => {
    const heard = listener(root, file)

    try {
      await microphone_fake(ipad)
      const rail = ipad.getByRole('navigation', { name: 'Drawing tools' })
      const cards = ipad.locator('.talk-draft').getByRole('group')
      await ipad.waitForTimeout(3000)
      const drawn = await take_quick(ipad, rail, { x: 150, y: 200 })
      await expect(cards).toHaveCount(1)

      const record = ipad.getByRole('button', { name: 'Record a voice message' })
      await record.click()
      await say(ipad, true)
      await expect(ipad.getByRole('group', { name: 'Recording', exact: true })).toBeVisible()

      // Sound is recorded before Send: a recording sent within a few hundredths of a second
      // can hold nothing yet, and is refused as nothing recorded.
      const loud = ipad.locator('.chat__wave[data-live="true"] i[data-quiet="false"]')
      await expect.poll(() => loud.count()).toBeGreaterThan(4)
      await field(ipad).fill('and this as well')
      await expect(cards).toHaveCount(1)
      await ipad.screenshot({ path: test.info().outputPath('take-and-voice.png') })
      await send_button(ipad).click()
      await say(ipad, false)

      const sent = mine(ipad, 'and this as well')
      await expect(sent).toHaveCount(1)
      await expect(sent.getByRole('group')).toHaveCount(1)
      await expect(sent.locator('.chat__said')).toHaveText('Voice')
      await expect(cards).toHaveCount(0)
      await expect(ipad.locator('.chat__take')).toHaveCount(0)
      await expect(field(ipad)).toHaveValue('')
      await expect(record).toBeVisible()
      await ipad.screenshot({ path: test.info().outputPath('take-and-voice-sent.png') })

      // The agent hears one request: the take's line and phrases, the recording, the words.
      const event = JSON.parse(String((await heard.lines.next()).value))
      expect(event.text.split('\n')).toEqual([
        `Talked while sketching: take ${event.take.id}`,
        '',
        'and this as well',
      ])
      expect(event.take.phrases.flatMap((phrase: { ids: string[] }) => phrase.ids)).toEqual([
        drawn,
      ])
      expect(event.voice.seconds).toBeGreaterThan(0)
      expect(event.transcript).toMatch(/heard in \d+ bytes$/)
    } finally {
      await heard.stop()
    }
  })
})

// Held, the pen's take is written into the open chat as it is said, as the person chose: a row
// for each phrase, with its stroke or a voice where nothing was drawn. Words said with nothing
// drawn are written there, and not hung from the Chat button that the open chat covers. The
// chat's microphone stays its own, and Send ends the take and sends it with the line typed.
test('the open chat writes along with the pen’s take, and Send sends it', async ({ browser }) => {
  await board_linked(browser, async ({ root, file, ipad }) => {
    const heard = listener(root, file)

    try {
      await microphone_fake(ipad)
      const rail = ipad.getByRole('navigation', { name: 'Drawing tools' })
      const talking = rail.locator('.strip__talk')
      const chat = ipad.getByRole('complementary', { name: 'Chat' })
      const live = chat.getByRole('group', { name: 'Talking while sketching' })
      const rows = live.locator('li')
      const record = chat.getByRole('button', { name: 'Record a voice message' })
      await ipad.waitForTimeout(3000)
      await chat_open(ipad)
      await talk_hold(ipad, rail)
      await microphone_wake(ipad)
      await expect(talking).toHaveAccessibleName('Talking')
      await expect(live.locator('.talk-card__name')).toHaveText('Talking while sketching')
      await expect(record).toBeVisible()
      await expect(chat.locator('.chat__take')).toHaveCount(0)

      // Said with a stroke: its row comes with the stroke, green while it is being said.
      const before = await shape_ids(ipad)
      await say(ipad, true)
      await stroke(ipad, { x: 150, y: 200 }, { x: 40, y: 20 })
      const [drawn] = (await shape_ids(ipad)).filter((id) => !before.includes(id))
      await expect(rows).toHaveCount(1)
      await expect(rows.first()).toHaveAttribute('data-now', 'true')
      await expect(rows.first()).toContainText('phrase 1 so far')
      await expect(rows.first().locator('svg path')).toHaveCount(1)
      const ink = await green(ipad).evaluate((path) => getComputedStyle(path).stroke)
      await expect(rows.first().locator('.talk-card__words')).toHaveCSS('color', ink)
      await say(ipad, false)
      await expect(rows.first()).toHaveText(/^phrase 1 heard in \d+ bytes$/)
      await expect(rows.first()).toHaveAttribute('data-now', 'false')

      // Said with nothing drawn: a voice in place of strokes, here and nowhere on the canvas.
      await say(ipad, true)
      await expect(rows).toHaveCount(2)
      await expect(rows.nth(1)).toContainText('phrase 2 so far')
      await expect(rows.nth(1).locator('svg')).toHaveAttribute('width', '20')
      await expect(ipad.getByRole('log', { name: 'What you are saying' })).toHaveCount(0)
      await ipad.screenshot({ path: test.info().outputPath('writing-along.png') })
      await say(ipad, false)
      await expect(rows.nth(1)).toHaveText(/^phrase 2 heard in \d+ bytes$/)

      // Send ends the take and sends it with the line typed under it.
      await field(ipad).fill('and this as well')
      const { asked } = await microphone_state(ipad)
      await send_button(ipad).click()
      const sent = mine(ipad, 'and this as well')
      await expect(sent).toHaveCount(1)
      await expect(sent.getByRole('group')).toHaveCount(1)
      await expect(talking).toHaveCount(0)
      await expect(chat.locator('.talk-draft')).toHaveCount(0)
      await expect(field(ipad)).toHaveValue('')

      // The take's microphone is closed, and the open chat holds a new one for its next press.
      await expect.poll(() => microphone_state(ipad)).toEqual({ live: 1, asked: asked + 1 })

      // The agent hears one request: the take's line and phrases, then the words.
      const event = JSON.parse(String((await heard.lines.next()).value))
      expect(event.text.split('\n')).toEqual([
        `Talked while sketching: take ${event.take.id}`,
        '',
        'and this as well',
      ])
      const tied = event.take.phrases.map(({ ids }: { ids: string[] }) => ids)
      expect(tied).toEqual([[drawn], []])
      expect(event.voice).toBeUndefined()
    } finally {
      await heard.stop()
    }
  })
})

test('the Mac shows the words said while sketching on the iPad, and only watches', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, file, ipad, stage }) => {
    const heard = listener(root, file)

    try {
      await microphone_fake(ipad)
      const rail = ipad.getByRole('navigation', { name: 'Drawing tools' })
      const threads = words_by_drawings(stage)
      const cards = threads.locator('.talk-thread')
      const now = threads.locator('.talk-thread[data-open="true"]')
      const strip = stage.getByRole('log', { name: 'What you are saying' })
      await expect(threads).toHaveCount(0)
      await ipad.waitForTimeout(3000)

      // Said with a stroke on the iPad: on the Mac the words hang by the stroke as they come,
      // and the stroke is green while they are being said.
      await talk_hold(ipad, rail)
      await microphone_wake(ipad)
      await say(ipad, true)
      await stroke(ipad, { x: 300, y: 260 }, { x: 40, y: 20 })
      await expect(now).toContainText(/phrase 1 so far heard in \d+ bytes/)
      await expect(green(stage)).toHaveCount(1)
      const ink = (await green(stage).boundingBox())!
      const tie = (await threads.locator('circle').boundingBox())!
      expect(Math.abs(tie.y + tie.height / 2 - ink.y)).toBeLessThan(6)
      expect(tie.x + tie.width / 2).toBeGreaterThan(ink.x - 2)
      expect(tie.x + tie.width / 2).toBeLessThan(ink.x + ink.width + 2)
      await stage.screenshot({ path: test.info().outputPath('stage-talking.png') })

      // A pause folds them to a pill, as on the iPad.
      await say(ipad, false)
      await expect(now).toHaveCount(0)
      await expect(cards).toHaveText([/^phrase 1 heard in \d+ bytes$/])
      await expect(green(stage)).toHaveCount(0)

      // Said with nothing drawn: the words hang from the Mac's Chat button.
      await say(ipad, true)
      await expect(strip).toContainText(/phrase 2 so far heard/)
      await say(ipad, false)
      await expect(strip).toContainText(/phrase 2 heard in \d+ bytes/)
      await stage.screenshot({ path: test.info().outputPath('stage-said.png') })

      // The Mac only watches: it has nothing to pause or stop, and a click on the words or the
      // stroke changes nothing on the iPad.
      await expect(stage.getByRole('button', { name: /talking/i })).toHaveCount(0)
      await cards.first().click({ force: true })
      await expect(rail.getByRole('group', { name: 'Talking' })).toBeVisible()

      // Stopped on the iPad, it is gone from the Mac too, as from the iPad's canvas.
      await rail.getByRole('button', { name: 'Stop talking' }).click()
      await expect(threads).toHaveCount(0)
      await expect(strip).toHaveCount(0)
      await expect(green(stage)).toHaveCount(0)
      await expect(words_by_drawings(ipad)).toHaveCount(0)
    } finally {
      await heard.stop()
    }
  })
})
