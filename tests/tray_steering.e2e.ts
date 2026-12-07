// Messages sent to an agent while it works steer the one job it is doing, and the tray says so:
// one row for the agent, however many of its messages are open, with one Stop that ends its work
// on all of them. On 2026-12-08 the person's phone showed three rows for Lichen, each with its
// own count of steps, its own caret and its own Stop, and one agent read as three; the tray grew
// a row with every message, up into the thread. Claude here is the stand-in of
// fake_claude.ts, whose "slow:" step lasts until it is interrupted.
//
// Run: bun run build && bunx playwright test tests/tray_steering.e2e.ts

import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  action_ms,
  answers,
  chat_open,
  chat_send,
  command,
  navigation_ms,
  start_disposable,
} from './whiteboard_board'

test.use({ trace: 'off', actionTimeout: action_ms, navigationTimeout: navigation_ms })

const joined_ms = 20_000

// An iPhone 15 Pro's page, in its browser, upright.
const upright = { width: 393, height: 659 }

const asked = [
  'slow: there are a ton of janky design flaws on the phone',
  'slow: the pills at the top are too huge',
  'slow: on my chrome these pop ups for passwords are causing issues',
]

test('messages steering one busy agent stand as one row in the tray, with one Stop', async ({
  browser,
}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tray-steering-e2e-')))
  const config = path.join(root, 'config', 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  const fake = path.resolve('tests/fake_claude.ts')
  const agents = [
    '[Claude]',
    `start = "${process.env.BUN ?? 'bun'} ${fake}"`,
    'permissions = "ask"',
    `folder = "${root}"`,
    '',
  ].join('\n')
  fs.writeFileSync(path.join(config, 'agents.toml'), agents)
  const config_before = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(root, 'config')
  const context = await browser.newContext({ viewport: upright, hasTouch: true })
  const phone = await context.newPage()
  const shot = (name: string) =>
    phone.screenshot({ path: test.info().outputPath(`${name}.png`), animations: 'disabled' })

  try {
    await start_disposable(root)
    const created = command(root, 'session-create', '--name', 'Steering')
    const session = String(created.session.id)
    await phone.goto(`${new URL(String(created.stage_url)).origin}/s/${session}/draw`)
    await chat_open(phone)

    // Started from the board on this Mac itself, which needs no pairing.
    await phone.getByRole('button', { name: 'Start Claude' }).click()
    const members = () => command(root, 'whiteboard-members', '--session', session).members
    await expect.poll(() => members().length, { timeout: joined_ms }).toBe(1)

    // Each message goes in while the agent is still on the one before.
    const tray = phone.getByRole('region', { name: 'At work' })
    const rows = tray.locator('.chat__task')
    const line = rows.locator('.chat__task-line')

    for (const [index, words] of asked.entries()) {
      await chat_send(phone, words)
      const held = index + 1
      const count = held === 1 ? 'Pip · 1 step' : `Pip · ${held} messages · ${held} steps`
      await expect(line).toHaveText(count, { timeout: joined_ms })
    }

    // One row, saying what the agent is doing now, with one caret and one Stop.
    await expect(rows).toHaveCount(1)
    await expect(rows.getByRole('status')).toHaveAccessibleName('Wait for the slow thing')
    const stop = tray.getByRole('button', { name: 'Stop', exact: true })
    await expect(stop).toHaveCount(1)
    await expect(tray.getByRole('button', { name: 'Show 3 messages' })).toHaveCount(1)
    const row = (await rows.boundingBox())!
    expect(row.height).toBeLessThan(60)
    await shot('one-row')

    // Opened, it lists the messages it has, oldest first and without the agent's own name
    // before them, and then the steps, which open in turn.
    await tray.getByRole('button', { name: 'Show 3 messages' }).click()
    const lines = rows.locator('.chat__task-asks li')
    await expect(lines).toHaveText(asked)
    await expect(tray.getByRole('button', { name: 'Hide 3 messages' })).toBeVisible()
    await shot('one-row-opened')
    await tray.getByRole('button', { name: 'Show 3 steps' }).click()
    await expect(rows.locator('.chat__task-steps li')).toHaveCount(3)
    await expect(tray.getByRole('button', { name: 'Hide 3 steps' })).toBeVisible()

    // One press ends the agent's work on all three: each says it was stopped, and the agent is
    // free for the next message at once.
    await stop.click()
    await expect(tray).toHaveCount(0)
    await expect(answers(phone, 'Stopped.')).toHaveCount(3)
    await chat_send(phone, 'still there?')
    await expect(answers(phone, /You said: still there\?/)).toBeVisible({ timeout: joined_ms })
    await expect(answers(phone, 'Stopped.')).toHaveCount(3)
    await shot('stopped')
  } finally {
    await context.close()
    // The agent's host and listener go with the board.
    spawnSync('pkill', ['-f', root])
    command(root, 'stop')
    if (config_before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = config_before
    fs.rmSync(root, { recursive: true, force: true })
  }
})
