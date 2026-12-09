// A measurement, not a gate: the real Claude on a throwaway board, the same requests with and
// without a drawer (DRAWER=1), timed by the board's own clock from the person's Send to the
// answer under it. Run by hand: DRAWER=1 OUT=<file> npx playwright test tests/drawer_timing.e2e.ts

import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  chat_open,
  chat_pill,
  command,
  field,
  ipad_landscape,
  send_button,
  start_disposable,
} from './whiteboard_board'

for (const key of Object.keys(process.env)) {
  if (/^(CLAUDE|AI_AGENT|ANTHROPIC)/u.test(key)) delete process.env[key]
}

const asks_all = [
  'Add a card that says Ship on Friday, and under it a smaller note saying Sprocket owns it.',
  'Make that card green and put a title above it: This week.',
  'Draw the C major scale as sheet music, to the right of what is there.',
  'What are the three main trade-offs between SQLite and Postgres for a small app? Draw them ' +
    'below everything as three cards side by side, one trade-off each.',
]

const asks = asks_all.slice(0, Number(process.env.ASKS ?? asks_all.length))

type Item = { text: string | null; reply: string | null; created_at_ms: number; answered_at_ms: number | null }

test('the same requests, timed', async ({ browser }) => {
  test.skip(process.env.OUT === undefined, 'a measurement run by hand')
  test.setTimeout(3_000_000)
  const drawer = process.env.DRAWER === '1'
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'drawer-timing-')))
  const config = path.join(root, 'config', 'tldraw-sync')
  const work = path.join(root, 'work')
  fs.mkdirSync(config, { recursive: true })
  fs.mkdirSync(work)
  fs.writeFileSync(path.join(root, 'open'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })

  // The agents run this checkout's CLI, not the one installed on the Mac.
  const cli = `#!/bin/sh\nexec ${process.env.BUN ?? 'bun'} ${path.resolve('src/cli/main.ts')} "$@"\n`
  fs.writeFileSync(path.join(root, 'tldraw-sync'), cli, { mode: 0o755 })
  const agents = [
    '[Claude]',
    'start = "claude"',
    'permissions = "never-ask"',
    `folder = "${process.env.FOLDER ?? work}"`,
    'desk = "haiku"',
    `model = "${process.env.MODEL ?? 'sonnet'}"`,
    ...(drawer ? [`drawer = "${process.env.DRAWER_MODEL ?? 'haiku'}"`] : []),
    '',
  ].join('\n')
  fs.writeFileSync(path.join(config, 'agents.toml'), agents)
  process.env.XDG_CONFIG_HOME = path.join(root, 'config')
  const context = await browser.newContext({ viewport: ipad_landscape, hasTouch: true })
  const page = await context.newPage()
  const stage = await context.newPage()
  const rows: object[] = []

  try {
    await start_disposable(root)
    const created = command(root, 'session-create', '--name', 'Timing')
    const session = String(created.session.id)
    const port = new URL(String(created.stage_url)).port
    await stage.goto(String(created.stage_url))
    await page.goto(`http://127.0.0.1:${port}/s/${session}/draw`)
    await chat_open(page)
    const started_ms = Date.now()
    await page.getByRole('button', { name: 'Start Claude' }).click()
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: 120_000 })
    rows.push({ joined_s: (Date.now() - started_ms) / 1000 })
    const chat = async (): Promise<Item[]> => {
      const response = await fetch(`http://127.0.0.1:${port}/api/whiteboard/chat?session=${session}`)
      return ((await response.json()) as { items: Item[] }).items ?? []
    }

    for (const [n, words] of asks.entries()) {
      await field(page).fill(words)
      await send_button(page).click()
      let item: Item | undefined

      for (let waited = 0; waited < 900; waited += 2) {
        await page.waitForTimeout(2000)
        item = (await chat())[n]

        if (item !== undefined && item.answered_at_ms !== null) break
      }

      const seconds = item?.answered_at_ms == null ? null : (item.answered_at_ms - item.created_at_ms) / 1000
      rows.push({ n: n + 1, words, seconds, reply: item?.reply })
      fs.writeFileSync(process.env.OUT!, JSON.stringify({ drawer, root, rows }, null, 1))
      await page.waitForTimeout(3000)
    }

    // While the agent is busy with long work, a simple drawing is asked for.
    const answered = async (n: number) => {
      for (let waited = 0; waited < 900; waited += 2) {
        await page.waitForTimeout(2000)
        const item = (await chat())[n]

        if (item !== undefined && item.answered_at_ms !== null) return item
      }

      return undefined
    }
    // While the drawer is on a big drawing, a simple one is asked for: it gets a spare.
    let lane = 0

    if (drawer) {
      const held = fs.readdirSync(path.join(root, 'agents'))
      const file = path.join(root, 'agents', held.find((name) => name.endsWith('.binding'))!)
      const big =
        'Draw twelve cards in a grid of four by three, far to the right of everything: each ' +
        'names a month and has one line about its weather.'
      const began = Date.now()
      command(root, 'whiteboard-draw', '--binding', file, '--message', big)
      await page.waitForTimeout(4000)
      const tea = 'Add a card that says Tea at four, above everything.'
      await field(page).fill(tea)
      await send_button(page).click()
      const spare = await answered(asks.length)
      const spare_s =
        spare?.answered_at_ms == null ? null : (spare.answered_at_ms - spare.created_at_ms) / 1000
      rows.push({ n: 'while the drawer draws', words: tea, seconds: spare_s, reply: spare?.reply })
      fs.writeFileSync(process.env.OUT!, JSON.stringify({ drawer, root, rows }, null, 1))
      lane = 1

      // The big drawing is said on the board when it is done.
      for (let waited = 0; waited < 300; waited += 2) {
        if ((await page.getByText(/twelve|month/iu).count()) > 1) break

        await page.waitForTimeout(2000)
      }

      rows.push({ n: 'the big drawing', seconds_at_most: (Date.now() - began) / 1000 })
    }

    const busy = 'Run the command `sleep 75` in one step, then tell me it is done.'
    const quick = 'Add a card that says Lunch at noon, below everything.'
    await field(page).fill(busy)
    await send_button(page).click()
    await page.waitForTimeout(10_000)
    await field(page).fill(quick)
    await send_button(page).click()
    const drawn = await answered(asks.length + lane + 1)
    const seconds =
      drawn?.answered_at_ms == null ? null : (drawn.answered_at_ms - drawn.created_at_ms) / 1000
    rows.push({ n: 'while busy', words: quick, seconds, reply: drawn?.reply })
    fs.writeFileSync(process.env.OUT!, JSON.stringify({ drawer, root, rows }, null, 1))
    await answered(asks.length + lane)

    const whole = command(root, 'fetch', '--session', session)
    rows.push({ picture: whole.path })
    fs.writeFileSync(process.env.OUT!, JSON.stringify({ drawer, root, rows }, null, 1))
  } finally {
    await page.waitForTimeout(2000)
    command(root, 'stop')
    await context.close()
  }
})
