// Home and Settings, as the person asked for them on 2026-12-09: the pen on no board is at
// Home, which shows the boards touched last and the latest answers of every board; Settings
// keeps the person's words to every agent, how each agent asks, and the paired devices; a
// paired device pairs another from a code it shows, and forgets it again; a board's menu holds
// the board's own prompt. On a phone Home and the list of boards are one page.
//
// Run: bun run build && npx playwright test tests/home_settings.e2e.ts

import { expect, test, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  board_linked,
  chat_open,
  chat_send,
  ipad_landscape,
  navigation_ms,
  scan,
} from './whiteboard_board'

test.use({ trace: 'off' })

async function shot(page: Page, name: string) {
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

const agents_toml = [
  '[Claude]',
  'start = "claude"',
  'permissions = "ask"',
  'model = "opus"',
  'folder = "/tmp"',
  '',
].join('\n')

// This journey writes settings, so it has a setup of its own, apart from every other test's.
function config_own(): { home: string; restore: () => void } {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'home-settings-config-')))
  fs.mkdirSync(path.join(home, 'tldraw-sync'))
  fs.writeFileSync(path.join(home, 'tldraw-sync', 'agents.toml'), agents_toml)
  const before = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = home
  const restore = () => {
    process.env.XDG_CONFIG_HOME = before
    fs.rmSync(home, { recursive: true, force: true })
  }
  return { home, restore }
}

test('Home shows the latest work, and Settings keeps the prompt, agents and devices', async ({
  browser,
}) => {
  const config = config_own()

  try {
    await board_linked(browser, async ({ ipad, stage, bound, cli, session }) => {
      // The iPad comes by the Mac's QR, over the network: only from there is a page one of the
      // paired devices, and the code in the address pairs it.
      const scanned = await scan(stage)
      const origin = scanned.origin
      expect(['localhost', '127.0.0.1']).not.toContain(scanned.hostname)
      cli('session-create', '--name', 'Tides')
      await ipad.setViewportSize(ipad_landscape)
      await ipad.goto(`${origin}/s/${session}/draw${scanned.search}`)
      await chat_open(ipad)

      // The pen's own address, with no board, is Home. An answer that comes after this device
      // last read its board is news there.
      await ipad.goto(`${origin}/draw`)
      const key = '00000000-0000-7000-8000-0000000000a1'
      const said = bound('say', '--idempotency-key', key, '--message', 'Drew the tide table.')
      expect(said.code).toBe('message_sent')
      const home = ipad.getByRole('main', { name: 'Home' })
      await expect(home.getByRole('heading', { name: 'Home' })).toBeVisible()
      await expect(ipad.locator('.tl-canvas')).toHaveCount(0)
      const latest = home.getByRole('region', { name: 'Latest' })
      await expect(latest.getByRole('link')).toContainText('Drew the tide table.')
      await expect(latest.getByText('Not read')).toHaveCount(1)
      const carry = home.getByRole('region', { name: 'Carry on' })
      await expect(carry.getByRole('link').first()).toBeVisible()
      // A board is a card of words, with no picture of its drawing; one whose agents have
      // not yet said what it is about is told by its pages.
      const card = carry.getByRole('link', { name: /Tides/ })
      await expect(card).toContainText('1 page')
      await expect(card.locator('.home__card-about')).not.toBeEmpty()
      await expect(carry.locator('img')).toHaveCount(0)
      await expect(ipad).toHaveTitle('Home · Board')
      await shot(ipad, '1-home')

      // An answer opens its board; Back is Home again.
      await latest.getByRole('link').click()
      await expect(ipad).toHaveURL(`${origin}/s/${session}/draw`)
      await expect(ipad.locator('.tl-canvas')).toBeVisible()
      await ipad.goBack()
      await expect(home).toBeVisible()
      await expect(ipad).toHaveURL(`${origin}/draw`)

      // Settings is a row of the list of boards, with an address of its own.
      const rail = ipad.getByRole('complementary', { name: 'Boards' })
      await rail.getByRole('link', { name: 'Settings' }).click()
      await expect(ipad).toHaveURL(`${origin}/draw?at=settings`)
      const settings = ipad.getByRole('main', { name: 'Settings' })
      const prompt = settings.getByRole('textbox', { name: 'System prompt' })
      await prompt.fill('Answer in few words.')
      await prompt.blur()
      await expect(settings.getByRole('status')).toHaveText('Saved')
      const kept = path.join(config.home, 'tldraw-sync', 'prompt.md')
      expect(fs.readFileSync(kept, 'utf8').trim()).toBe('Answer in few words.')
      await shot(ipad, '2-settings')

      // An agent's row opens how it asks before it acts; the choice is kept in agents.toml.
      await settings.getByRole('button', { name: /^Claude/ }).click()
      const agent = ipad.getByRole('main', { name: 'Claude' })
      const asks = agent.getByRole('radiogroup', { name: 'Before it acts' })
      await expect(asks.getByRole('radio', { name: 'Asks first' })).toBeChecked()
      await asks.getByRole('radio', { name: 'Never asks' }).click()
      await expect(asks.getByRole('radio', { name: 'Never asks' })).toBeChecked()
      const toml = fs.readFileSync(path.join(config.home, 'tldraw-sync', 'agents.toml'), 'utf8')
      expect(toml).toContain('permissions = "never-ask"')
      await shot(ipad, '3-agent')
      await agent.getByRole('button', { name: 'Settings' }).click()
      await expect(settings.getByRole('button', { name: /^Claude/ })).toContainText('Never asks')

      // This device is listed, and pairs another from a code it shows itself.
      const devices = settings.getByRole('region', { name: 'Devices' })
      await expect(devices.getByRole('listitem')).toHaveCount(1)
      await expect(devices.getByRole('listitem')).toContainText('This device')
      await devices.getByRole('button', { name: 'Pair a device' }).click()
      const pair = ipad.getByRole('main', { name: 'Pair a device' })
      await expect(pair.getByRole('img', { name: 'QR code for the draw page' })).toBeVisible()
      await shot(ipad, '4-pair')

      // Over plain http a page has no clipboard to read back: what is copied is caught as the
      // page hands it over.
      await ipad.evaluate(() => {
        const copy = document.execCommand.bind(document)
        document.execCommand = (command: string) => {
          const field = document.activeElement as HTMLTextAreaElement
          document.documentElement.dataset.copied = field.value
          return copy(command)
        }
      })
      await pair.getByRole('button', { name: 'Copy link' }).click()
      await expect(pair.getByRole('button', { name: 'Copied' })).toBeVisible()
      const link = (await ipad.locator('html').getAttribute('data-copied'))!
      expect(link).toMatch(/\/draw\?device=[0-9a-f]{32}$/)

      // A phone opens the link, is paired, and lands on Home: the boards within the page.
      const phone_context = await browser.newContext({
        viewport: { width: 393, height: 852 },
        hasTouch: true,
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15',
      })
      const phone = await phone_context.newPage()
      await phone.goto(`${origin}${new URL(link).pathname}${new URL(link).search}`)
      const phone_home = phone.getByRole('main', { name: 'Home' })
      await expect(phone_home.getByRole('heading', { name: 'Home' })).toBeVisible()
      const within = phone_home.getByRole('complementary', { name: 'Boards' })
      await expect(within.getByRole('link', { name: /Tides/ })).toBeVisible()
      await expect(within.getByRole('link', { name: 'Settings' })).toHaveCount(0)
      await shot(phone, '5-phone-home')
      await phone_home.getByRole('button', { name: 'Settings' }).click()
      const phone_settings = phone.getByRole('main', { name: 'Settings' })
      await expect(phone_settings.getByRole('region', { name: 'Devices' })).toContainText('iPhone')
      await shot(phone, '6-phone-settings')
      await phone_settings.getByRole('button', { name: 'Home' }).click()
      await expect(phone_home).toBeVisible()

      // The iPad sees the phone, and forgets it: the phone is let in no more.
      await pair.getByRole('button', { name: 'Settings' }).click()
      await expect(devices.getByRole('listitem')).toHaveCount(2)
      await devices.getByRole('button', { name: 'Forget iPhone' }).click()
      await ipad.getByRole('button', { name: 'Forget', exact: true }).click()
      await expect(devices.getByRole('listitem')).toHaveCount(1)
      const refused = await phone.evaluate(async () => (await fetch('/api/devices')).status)
      expect(refused).toBe(403)
      await phone_context.close()

      // A board's menu holds the board's own prompt, kept in its folder on the Mac.
      const row = rail.getByRole('link', { name: /Tides/ })
      await row.click({ button: 'right' })
      await ipad.getByRole('menuitem', { name: 'Prompt' }).click()
      const words = ipad.getByRole('textbox', { name: 'Board prompt' })
      await expect(ipad.locator('.rail__menu')).toHaveCount(0)
      await words.fill('About: Tide tables for the coast.\n\nTides go on page one.')
      await words.blur()
      await expect(ipad.getByRole('dialog').getByRole('status')).toHaveText('Saved')
      await shot(ipad, '7-board-prompt')
      await ipad.getByRole('button', { name: 'Done' }).click()
      await expect(ipad.getByRole('dialog')).toHaveCount(0)

      // The line of those words that says what the board is about is what Home says of it.
      await rail.getByRole('link', { name: 'Home' }).click()
      const about = card.locator('.home__card-about')
      await expect(about).toHaveText('Tide tables for the coast.', { timeout: navigation_ms })
      await shot(ipad, '8-carry-on')
    })
  } finally {
    config.restore()
  }
})

// An agent's staying listener, connected until it is stopped.
function listener(root: string, binding: string) {
  const args = ['src/cli/main.ts', 'whiteboard-listen', '--binding', binding, '--jsonl']
  const child = spawn(process.env.BUN ?? 'bun', args, {
    env: { ...process.env, BOARD_DATA_DIR: root },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  const closed = once(child, 'close')
  return async () => {
    child.kill('SIGTERM')
    await closed
  }
}

// The person went from board to board to learn who was busy, and an agent that had finished
// showed as idle, with nothing on Home to say its answer waited. Home's Agents says it in one
// place: who is at work and on what, who finished and waits to be read, with how many wait
// beside the tab, who is idle once read, and nobody once the agent has gone.
test('Home’s Agents says who is at work, who finished, who is idle, and opens the board', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, file, ipad, bound, cli, session }) => {
    const origin = new URL(ipad.url()).origin
    const home = ipad.getByRole('main', { name: 'Home' })
    const tab = (name: string) => home.getByRole('tab', { name })
    const agents = home.getByRole('region', { name: 'Agents' })
    const group = (name: string) => agents.getByRole('region', { name })
    const there = () => cli('whiteboard-members', '--session', session).listening?.length ?? 0
    await ipad.setViewportSize(ipad_landscape)
    await chat_open(ipad)
    await chat_send(ipad, 'Draw the tide table.')
    const [event] = bound('poll').events
    const told = (...rest: string[]) => bound('ack', '--event', event.id, ...rest).status
    expect(told('--state', 'received')).toBe('success')
    expect(told('--state', 'working', '--message', 'Reading the tides')).toBe('success')

    // Nobody listens: the agent that went away mid-request is not at work.
    await ipad.goto(`${origin}/draw`)
    await expect(tab('Latest')).toHaveAttribute('aria-selected', 'true')
    await tab('Agents').click()
    await expect(agents.getByText('No agent is here.')).toBeVisible()
    const leave = listener(root, file)

    try {
      await expect.poll(there, { timeout: navigation_ms }).toBe(1)
      const row = agents.getByRole('link')
      await expect(group('Working').getByRole('link')).toContainText('Reading the tides', {
        timeout: navigation_ms,
      })
      await expect(tab('Agents')).toHaveText('Agents')
      await shot(ipad, '1-agents-working')

      // The part of Home last looked at is the one it opens on.
      await ipad.reload()
      await expect(tab('Agents')).toHaveAttribute('aria-selected', 'true')

      // Its answer given and not yet read, it has finished: its answer shows under Finished,
      // and the number beside Agents counts it, from either tab.
      expect(told('--state', 'updated', '--message', 'Drawn.')).toBe('success')
      const finished = group('Finished').getByRole('link')
      await expect(finished).toContainText('Drawn.', { timeout: navigation_ms })
      await expect(group('Working')).toHaveCount(0)
      await expect(tab('Agents')).toHaveText('Agents, 1 waiting')
      await shot(ipad, '2-agents-finished')
      await tab('Latest').click()
      await expect(tab('Agents')).toHaveText('Agents, 1 waiting')
      await tab('Agents').click()

      // Read on its board, it is idle: folded into one line that opens to name it.
      await finished.click()
      await expect(ipad).toHaveURL(`${origin}/s/${session}/draw`)
      await chat_open(ipad)
      await expect(ipad.getByRole('complementary', { name: 'Chat' })).toContainText('Drawn.')
      await ipad.goto(`${origin}/draw`)
      const idle = agents.getByRole('button', { name: /idle/ })
      await expect(idle).toHaveAttribute('aria-expanded', 'false', { timeout: navigation_ms })
      await expect(row).toHaveCount(0)
      await expect(tab('Agents')).toHaveText('Agents')
      await idle.click()
      await expect(row).toHaveCount(1)
      await shot(ipad, '3-agents-idle')
      await row.click()
      await expect(ipad).toHaveURL(`${origin}/s/${session}/draw`)
    } finally {
      await leave()
    }
  })
})
