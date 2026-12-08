// Agents on a phone held upright. The plus offers the agents set up on the Mac in a sheet that
// rises from the foot of the chat, as wide as the screen, each agent one row with its words on
// one line, over a flat tint; the tint, Escape or a pull down puts it away, and the plus stays
// a plus. On 2026-12-08 the iPad's floating card was squeezed onto the phone instead: Claude's
// row hung off its right edge and its line stood a word to a line. An agent that has left
// leaves its chat a bar in the field's own place and height, with two agents to add one press
// away; the card that stood there before was 170pt tall and hid the last words of the thread.
// Claude and Codex here are both the stand-in that speaks Claude's stream-json
// (fake_claude.ts), and the page is opened over loopback, from the Mac itself, so no pairing
// is asked.
//
// Run: bun run build && npx playwright test tests/phone_agents.e2e.ts

import { expect, test, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  action_ms,
  answers,
  chat_open,
  chat_pill,
  command,
  field,
  ipad_portrait,
  navigation_ms,
  pill_name,
  send_button,
  start_disposable,
} from './whiteboard_board'

test.use({ trace: 'off', actionTimeout: action_ms, navigationTimeout: navigation_ms })

const joined_ms = 20_000

// An iPhone 15 Pro's page, in its browser, upright.
const upright = { width: 393, height: 659 }

const box = async (locator: Locator) => (await locator.boundingBox())!

async function shot(page: Page, name: string) {
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

// Once whatever moves in the chat has come to rest.
async function rested(page: Page) {
  const chat = page.getByRole('complementary', { name: 'Chat' })
  await expect
    .poll(() =>
      chat.evaluate((one) =>
        one.getAnimations({ subtree: true }).every((motion) => motion.playState !== 'running'),
      ),
    )
    .toBe(true)
}

// The offer lies along the foot of the screen, as wide as it, and every row and its words fit
// inside it: the name and what it is on a line each, none cut short.
async function offer_fits(offer: Locator) {
  const sheet = await box(offer)
  expect(sheet.x).toBe(0)
  expect(sheet.width).toBe(upright.width)
  expect(Math.abs(sheet.y + sheet.height - upright.height)).toBeLessThan(1)
  const rows = await offer.getByRole('listitem').all()
  expect(rows.length).toBeGreaterThan(0)

  for (const row of rows) {
    const place = await box(row)
    expect(place.x).toBeGreaterThanOrEqual(sheet.x)
    expect(place.x + place.width).toBeLessThanOrEqual(sheet.x + sheet.width)
    const press = await box(row.getByRole('button'))
    expect(press.x + press.width).toBeLessThanOrEqual(place.x + place.width)

    for (const words of await row.locator('.chat__start-name, .chat__start-line').all()) {
      const [height, line, cut] = await words.evaluate((one) => [
        one.getBoundingClientRect().height,
        parseFloat(getComputedStyle(one).lineHeight),
        one.scrollWidth > one.clientWidth ? 1 : 0,
      ])
      expect(height).toBeLessThanOrEqual(line + 1)
      expect(cut).toBe(0)
    }
  }
}

// The last words of the thread are wholly in sight, above the bar in the field's place.
async function last_in_sight(page: Page, last: Locator, bar: Locator) {
  await rested(page)
  const words = await box(last)
  const thread = await box(page.locator('.chat__scroll'))
  const foot = await box(bar)
  expect(words.y).toBeGreaterThanOrEqual(thread.y)
  expect(words.y + words.height).toBeLessThanOrEqual(thread.y + thread.height)
  expect(words.y + words.height).toBeLessThanOrEqual(foot.y)
}

test('agents are started and carried on from a phone held upright', async ({ browser }) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'phone-agents-e2e-')))
  const config = path.join(root, 'config', 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  const fake = `${process.env.BUN ?? 'bun'} ${path.resolve('tests/fake_claude.ts')}`
  const agent = (name: string) =>
    [`[${name}]`, `start = "${fake}"`, 'permissions = "ask"', `folder = "${root}"`, ''].join('\n')
  fs.writeFileSync(path.join(config, 'agents.toml'), [agent('Claude'), agent('Codex')].join('\n'))
  const config_before = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(root, 'config')
  const context = await browser.newContext({ viewport: upright, hasTouch: true })
  const page = await context.newPage()

  try {
    await start_disposable(root)
    const created = command(root, 'session-create', '--name', 'Agents')
    const session = String(created.session.id)
    const port = new URL(String(created.stage_url)).port
    await page.goto(`http://127.0.0.1:${port}/s/${session}/draw`)
    await chat_open(page)
    await page.getByRole('button', { name: 'Start Claude' }).click()
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    await field(page).fill('hello there')
    await send_button(page).click()
    const last = answers(page, /You said: hello there/)
    await expect(last).toBeVisible({ timeout: joined_ms })

    // The plus offers the agents in a sheet from the foot of the chat, and stays a plus.
    const plus = page.getByRole('button', { name: 'Start an agent' })
    const offer = page.getByRole('group', { name: 'Start an agent' })
    const closed = await plus.evaluate((one) => getComputedStyle(one).backgroundColor)
    await plus.click()
    await expect(offer.getByRole('listitem')).toHaveText([
      'ClaudeWorks here, on your MacStart',
      'CodexWorks here, on your MacStart',
    ])
    await rested(page)
    await offer_fits(offer)
    await expect(plus).toHaveAttribute('aria-expanded', 'true')
    await expect(plus).toHaveCSS('background-color', closed)
    await expect(plus.locator('svg')).toHaveCSS('transform', 'none')
    await expect(offer.getByRole('button', { name: 'Start Codex' })).toBeInViewport({ ratio: 1 })
    await shot(page, 'start-offer-half')

    // A tap on the tint over the chat puts it away, and so does Escape; the chat stays.
    const sheet = await box(offer)
    await page.touchscreen.tap(upright.width / 2, sheet.y - 24)
    await expect(offer).toHaveCount(0)
    await expect(plus).toHaveAttribute('aria-expanded', 'false')
    await plus.click()
    await expect(offer).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(offer).toHaveCount(0)
    await expect(page.getByRole('complementary', { name: 'Chat' })).toBeVisible()

    // Pulled down a little by its head it goes back; pulled far, it is put away.
    await plus.click()
    await rested(page)
    const head = await box(offer.locator('.bottom-sheet__head'))
    const x = head.x + head.width / 2
    const y = head.y + 12
    await page.mouse.move(x, y)
    await page.mouse.down()

    for (let i = 1; i <= 4; i++) await page.mouse.move(x, y + i * 10, { steps: 2 })

    await page.waitForTimeout(150)
    await page.mouse.up()
    await rested(page)
    expect(Math.abs((await box(offer)).y - sheet.y)).toBeLessThan(1)
    await page.mouse.move(x, y)
    await page.mouse.down()

    for (let i = 1; i <= 8; i++) await page.mouse.move(x, y + i * 20, { steps: 2 })

    await page.mouse.up()
    await expect(offer).toHaveCount(0)

    // Pip ends. Its chat stays, and the bar in the field's place is no taller than the field,
    // with the last words in sight above it, halfway up and pulled up.
    const well = await box(page.locator('.chat__composer'))
    await chat_pill(page).focus()
    await page.keyboard.press('Shift+F10')
    const ending = page.getByRole('group', { name: 'End Pip?' })
    await ending.getByRole('button', { name: 'End Pip' }).click()
    const carry = page.getByRole('group', { name: 'Carry this chat on' })
    await expect(carry).toHaveText('Pip has left this chatAdd an agent', { timeout: joined_ms })
    await expect(field(page)).toHaveCount(0)
    const bar = await box(carry)
    expect(bar.height).toBeLessThanOrEqual(well.height + 0.5)
    expect(Math.abs(bar.y + bar.height - (well.y + well.height))).toBeLessThan(1)
    await last_in_sight(page, last, carry)
    await shot(page, 'left-half')
    await page.getByRole('separator', { name: 'Chat height' }).click()
    await last_in_sight(page, last, carry)
    await shot(page, 'left-full')

    // The bar is the same on the iPad, in the chat beside the drawing.
    await page.setViewportSize(ipad_portrait)
    await last_in_sight(page, last, carry)
    expect((await box(carry)).height).toBeLessThanOrEqual(well.height + 0.5)
    await shot(page, 'left-ipad')
    await page.setViewportSize(upright)

    // Two agents could carry it on: one press offers both, each saying it reads the chat first.
    const add = carry.getByRole('button', { name: 'Add an agent' })
    await expect(add).toHaveAccessibleDescription('It reads what is here first.')
    await add.click()
    const adding = page.getByRole('group', { name: 'Add an agent' })
    await expect(adding.getByRole('listitem')).toHaveCount(2)
    await rested(page)
    await offer_fits(adding)
    const claude = adding.getByRole('button', { name: 'Add Claude' })
    await expect(claude).toHaveAccessibleDescription('It reads what is here first.')
    await shot(page, 'left-add')
    await claude.click()
    await expect(pill_name(page)).toHaveText('Ash', { timeout: joined_ms })
    await expect(carry).toHaveCount(0)
    await expect(field(page)).toBeVisible()
    await expect(last).toBeVisible()
  } finally {
    await context.close()
    // A listener left reconnecting to this board, once stopped, is ended with it; its host
    // goes with it.
    spawnSync('pkill', ['-f', root])
    command(root, 'stop')
    if (config_before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = config_before
    fs.rmSync(root, { recursive: true, force: true })
  }
})
