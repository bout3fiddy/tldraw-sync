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
import { canvas_editor } from './canvas_editor'
import {
  microphone_fake,
  microphone_slow,
  microphone_state,
  microphone_wake,
  press_to_shown,
  say,
} from './microphone_fake'
import { answers, board_linked, field, mine, send_button, stroke, surface } from './whiteboard_board'

test.use({ trace: 'off', permissions: ['microphone'] })

const transcriber = `#!/bin/sh
name=$(basename "$1")
n=\${name#phrase-}
n=\${n%%.*}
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

test('what is said while sketching is seen as it is said, and sent tied to its strokes', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, cli, file, ipad }) => {
    const heard = listener(root, file)

    try {
      await microphone_fake(ipad)
      const rail = ipad.getByRole('navigation', { name: 'Drawing tools' })
      const start = rail.getByRole('button', { name: 'Talk while sketching' })
      const strip = ipad.getByRole('log', { name: 'What you are saying' })
      const rows = strip.locator('.talk-strip__row')
      const rest = (await rail.boundingBox())!

      // The listener has dialled the board and is asking for something to hear.
      await ipad.waitForTimeout(3000)
      await start.click()
      await microphone_wake(ipad)
      await expect(rail.getByRole('timer', { name: /^Talking 0:0\d$/ })).toBeVisible()
      await expect(strip).toHaveCount(0)

      // The first phrase, with one stroke. Its words come while it is still being said.
      const before = await shape_ids(ipad)
      const spoken_ms = Date.now()
      await say(ipad, true)
      await stroke(ipad, { x: 300, y: 260 }, { x: 40, y: 20 })
      const [first] = (await shape_ids(ipad)).filter((id) => !before.includes(id))
      await expect(rows.first()).toHaveAttribute('data-now', 'true')
      await expect(rows.first()).toContainText(/phrase 1 heard in \d+ bytes/)
      const lag_ms = Date.now() - spoken_ms
      console.log(`first words ${lag_ms} ms after the first sound`)
      expect(lag_ms).toBeLessThan(6000)
      await expect(ipad.locator('.talk-marks__ink path')).toHaveCount(1)
      await expect(ipad.locator('.talk-marks__n[data-now="true"]')).toHaveText('1')

      // A pause ends it: its words settle, and its stroke keeps a number in ink.
      await say(ipad, false)
      await expect(rows.first()).toHaveAttribute('data-now', 'false')
      await expect(ipad.locator('.talk-marks__n[data-now="false"]')).toHaveText('1')
      await expect(ipad.locator('.talk-marks__ink path')).toHaveCount(0)

      // The second phrase, with a stroke of its own.
      await say(ipad, true)
      await stroke(ipad, { x: 480, y: 420 }, { x: 40, y: 30 })
      await expect(rows).toHaveCount(2)
      await expect(rows.nth(1)).toContainText(/phrase 2 heard/)
      await expect(rows.nth(1)).toHaveAttribute('data-now', 'true')
      await expect(rows.nth(0)).toHaveText(/^1phrase 1 heard in \d+ bytes$/)

      // The Pencil writes straight through the words: a stroke begun on the strip is drawn.
      const words = (await strip.boundingBox())!
      const through = { x: words.x + words.width / 2, y: words.y + words.height / 2 }
      const drawn = await shape_ids(ipad)
      await stroke(ipad, through, { x: 30, y: -4 })
      await expect.poll(async () => (await shape_ids(ipad)).length).toBe(drawn.length + 1)
      expect(await strip.evaluate((element) => getComputedStyle(element).pointerEvents)).toBe(
        'none',
      )

      // The rail has grown longer and no wider, and lies clear of everything drawn.
      const grown = (await rail.boundingBox())!
      expect(grown.width).toBe(rest.width)
      expect(grown.height).toBeGreaterThan(rest.height + 60)
      expect(grown.x + grown.width).toBeLessThan(300)
      expect(grown.y + grown.height).toBeLessThan(words.y)
      await ipad.screenshot({ path: test.info().outputPath('running.png') })
      const second = (await shape_ids(ipad)).filter((id) => !before.includes(id) && id !== first)
      expect(second).toHaveLength(2)

      // Paused, nothing is heard and what is drawn belongs to no phrase.
      await rail.getByRole('button', { name: 'Pause talking' }).click()
      const paused = rail.getByRole('timer', { name: /^Paused at 0:\d\d$/ })
      await expect(paused).toBeVisible()
      const stood = await paused.textContent()
      await stroke(ipad, { x: 300, y: 600 }, { x: 40, y: 10 })
      await expect.poll(async () => (await shape_ids(ipad)).length).toBe(before.length + 4)
      await expect(ipad.locator('.talk-marks__ink path')).toHaveCount(0)
      await ipad.waitForTimeout(1200)
      expect(await paused.textContent()).toBe(stood)
      await expect(rows.nth(1)).toHaveText(/^2phrase 2 heard in \d+ bytes$/)
      await expect(ipad.locator('.talk-marks__n')).toHaveText(['1', '2'])
      const badge = (await ipad.locator('.talk-marks__n').nth(1).boundingBox())!
      expect(badge.y + badge.height).toBeLessThan(430)
      await ipad.screenshot({ path: test.info().outputPath('paused.png') })
      await say(ipad, false)
      await ipad.waitForTimeout(300)
      await rail.getByRole('button', { name: 'Carry on talking' }).click()
      await expect(rail.getByRole('timer', { name: /^Talking 0:\d\d$/ })).toBeVisible()

      // Stopped, the take is one draft in the chat: each phrase beside its own strokes.
      await rail.getByRole('button', { name: 'Stop talking' }).click()
      await expect(start).toBeEnabled()
      expect((await microphone_state(ipad)).live).toBe(0)
      await expect(strip).toHaveCount(0)
      const draft = ipad.locator('.talk-draft').getByRole('group', {
        name: 'Talked while sketching',
      })
      await expect(draft).toContainText(/0:\d\d · 2 phrases/)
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
      await expect(start).toBeEnabled()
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
  await rail.getByRole('button', { name: 'Talk while sketching' }).click()
  await expect(rail.getByRole('timer', { name: /^Talking/ })).toBeVisible()
  await say(ipad, true)
  await stroke(ipad, from, { x: 30, y: 12 })
  await ipad.waitForTimeout(700)
  await rail.getByRole('button', { name: 'Stop talking' }).click()
  await say(ipad, false)
  const made = (await shape_ids(ipad)).filter((id) => !before.includes(id))
  expect(made).toHaveLength(1)
  return made[0]!
}

test('a press shows at once, and several takes held are sent as one message', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, file, ipad }) => {
    const heard = listener(root, file)

    try {
      await microphone_fake(ipad)
      await microphone_slow(ipad, 1500)
      const rail = ipad.getByRole('navigation', { name: 'Drawing tools' })
      const start = rail.getByRole('button', { name: 'Talk while sketching' })
      const stop = rail.getByRole('button', { name: 'Stop talking' })
      const cards = ipad.locator('.talk-draft').getByRole('group')
      await ipad.waitForTimeout(3000)

      // The cell is grown with the press, while the microphone is still opening: the time
      // stands at nothing, there is nothing to pause, and Stop is there.
      const grown_ms = await press_to_shown(ipad, '.strip__talk', () => start.click())
      console.log(`rail cell grown ${Math.round(grown_ms)} ms after the press`)
      expect(grown_ms).toBeLessThan(100)
      await microphone_wake(ipad)
      await expect(rail.getByRole('timer', { name: 'Starting' })).toHaveText('0:00')
      await expect(rail.getByRole('button', { name: 'Pause talking' })).toBeDisabled()
      await ipad.screenshot({ path: test.info().outputPath('starting.png') })
      expect(await microphone_state(ipad)).toEqual({ live: 0, asked: 1 })

      // Stopped while it opens: the cell folds, and the microphone that arrives is closed.
      await stop.click()
      await expect(start).toBeEnabled()
      await ipad.waitForTimeout(1800)
      expect(await microphone_state(ipad)).toEqual({ live: 0, asked: 1 })
      await expect(cards).toHaveCount(0)

      // A stroke drawn while the microphone opens belongs to the first phrase.
      const before = await shape_ids(ipad)
      await start.click()
      await expect(rail.getByRole('timer', { name: 'Starting' })).toBeVisible()
      await stroke(ipad, { x: 150, y: 200 }, { x: 40, y: 20 })
      const [early] = (await shape_ids(ipad)).filter((id) => !before.includes(id))
      await expect(rail.getByRole('timer', { name: 'Starting' })).toBeVisible()
      await expect(ipad.locator('.talk-marks__n[data-now="true"]')).toHaveText('1')
      await expect(rail.getByRole('timer', { name: /^Talking 0:0\d$/ })).toBeVisible()
      expect(await microphone_state(ipad)).toEqual({ live: 1, asked: 2 })
      await say(ipad, true)
      await expect(ipad.getByRole('log').locator('.talk-strip__row')).toContainText('phrase 1')
      await stop.click()
      await say(ipad, false)
      await expect(cards).toHaveCount(1)
      expect((await microphone_state(ipad)).live).toBe(0)

      // More takes while the first waits: each adds a card, in order, up to the bound.
      await microphone_slow(ipad, 0)
      const second = await take_quick(ipad, rail, { x: 150, y: 320 })
      await expect(cards).toHaveCount(2)
      const third = await take_quick(ipad, rail, { x: 150, y: 440 })
      const fourth = await take_quick(ipad, rail, { x: 150, y: 560 })
      await expect(cards).toHaveCount(4)
      await expect(cards.nth(3)).toHaveAccessibleName('Talked while sketching 4 of 4')
      const full = rail.getByRole('button', { name: /^Talk while sketching: 4 takes are waiting/ })
      await expect(full).toBeDisabled()
      await expect(cards.nth(0).locator('li')).toHaveText(/^phrase 1 heard in \d+ bytes$/)
      await ipad.screenshot({ path: test.info().outputPath('several.png') })

      // One is thrown away by its own cross; the rest go as one message with the line typed.
      await cards.nth(1).getByRole('button', { name: 'Discard take 2 of 4' }).click()
      await expect(cards).toHaveCount(3)
      await expect(start).toBeEnabled()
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
    } finally {
      await heard.stop()
    }
  })
})
