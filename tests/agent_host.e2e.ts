// The whole life of an agent started from the iPad: a board with no agent offers to start the
// one set up on the Mac; an iPad not yet paired is told to pair, and pairs from the address
// `tldraw-sync pair` prints; the agent joins under the name it chose; a message is worked in
// steps and answered; a long step is stopped from its line; a command is allowed from the
// question it asks first, its parts coloured; and the agent is ended by holding its name,
// after asking, leaving the board as it was. Claude here is a stand-in that speaks its
// stream-json (fake_claude.ts), so the journey is the same every time.
//
// Run: bun run build && npx playwright test tests/agent_host.e2e.ts

import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import {
  action_ms,
  answers,
  chat_open,
  command,
  field,
  ipad_portrait,
  mine,
  navigation_ms,
  send_button,
  start_disposable,
} from './whiteboard_board'

test.use({ trace: 'off', actionTimeout: action_ms, navigationTimeout: navigation_ms })

const joined_ms = 20_000

// An address of this Mac that is not loopback, as the iPad reaches it over the network.
function lan_address(): string | null {
  const all = Object.values(os.networkInterfaces()).flat()
  return all.find((item) => item?.family === 'IPv4' && !item.internal)?.address ?? null
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

test('an agent is started, worked, stopped, asked, allowed and ended from the iPad', async ({
  browser,
}) => {
  const address = lan_address()
  test.skip(address === null, 'the iPad needs a network address of this Mac')
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-host-e2e-')))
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
  const context = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
  const ipad = await context.newPage()

  try {
    await start_disposable(root)
    const created = command(root, 'session-create', '--name', 'Agents')
    const session = String(created.session.id)
    const port = new URL(String(created.stage_url)).port
    const origin = `http://${address}:${port}`
    await ipad.goto(`${origin}/s/${session}/draw`)
    await chat_open(ipad)

    // No agent yet: the chat offers the one set up on the Mac.
    const start = ipad.getByRole('button', { name: 'Start Claude' })
    await expect(ipad.getByText('No agent here yet.')).toBeVisible()
    await expect(start).toBeVisible()
    await shot(ipad, '1-no-agent')

    // An iPad not paired with the Mac is told how to pair, and nothing starts.
    await start.click()
    await expect(ipad.getByText(/Pair this iPad first/)).toBeVisible()
    await shot(ipad, '2-pair-first')
    const paired = spawnSync(process.env.BUN ?? 'bun', ['src/cli/main.ts', 'pair'], {
      env: { ...process.env, BOARD_DATA_DIR: root },
      encoding: 'utf8',
    })
    expect(paired.status).toBe(0)
    const code = /#device=([0-9a-f]{32})/.exec(paired.stdout)?.[1]
    expect(code).toBeDefined()
    await ipad.goto(`${origin}/s/${session}/draw#device=${code}`)
    await expect(ipad.locator('html')).toHaveAttribute('data-device', 'paired')
    expect(new URL(ipad.url()).hash).toBe('')
    const told = (words: string) => ipad.getByRole('status').filter({ hasText: words })
    await expect(told('This device is paired with the Mac.')).toBeVisible()

    // A link already used says so, and the device stays paired.
    await ipad.goto(`${origin}/s/${session}/draw#device=${code}`)
    await expect(told('That pairing link is used or too old.')).toBeVisible()
    await chat_open(ipad)

    // Paired, Start starts it: it joins under the name it chose.
    await ipad.getByRole('button', { name: 'Start Claude' }).click()
    const agent = ipad.getByRole('button', { name: 'Pip connected' })
    await expect(agent).toBeVisible({ timeout: joined_ms })
    await expect(ipad.getByRole('button', { name: /^End/ })).toHaveCount(0)
    await expect(ipad.locator('.chat__standing')).toHaveText('Pip connected', {
      timeout: joined_ms,
    })
    await shot(ipad, '3-joined')

    // A message is worked in steps and answered.
    await field(ipad).fill('hello there')
    await send_button(ipad).click()
    await expect(answers(ipad, /You said: hello there/)).toBeVisible({ timeout: joined_ms })
    await expect(ipad.getByRole('button', { name: /^Show 1 step/ })).toBeVisible()
    await shot(ipad, '4-answered')

    // Its listener stopping for anything but End leaves it on the board: a fresh listener takes
    // over and the next message is answered. Fern was lost to one that could not read a voice
    // message the board had since learnt to send.
    const listening = () =>
      spawnSync('pgrep', ['-f', `whiteboard-listen --binding ${root}`], { encoding: 'utf8' })
        .stdout.trim()
        .split('\n')
        .filter(Boolean)
    const [first_listener] = listening()
    expect(first_listener).toBeDefined()
    process.kill(Number(first_listener), 'SIGKILL')
    await expect.poll(listening, { timeout: joined_ms }).not.toContain(first_listener)
    await expect.poll(() => listening().length, { timeout: joined_ms }).toBe(1)
    await expect(agent).toBeVisible({ timeout: joined_ms })
    await field(ipad).fill('still there')
    await send_button(ipad).click()
    await expect(answers(ipad, /You said: still there/)).toBeVisible({ timeout: joined_ms })

    // A long step is stopped from its line, at once, and the request says so.
    await field(ipad).fill('slow: take your time')
    await send_button(ipad).click()
    const stop = ipad.getByRole('button', { name: 'Stop', exact: true })
    await expect(ipad.locator('.chat__task')).toContainText('Wait for the slow thing')
    await shot(ipad, '5-working')
    await stop.click()
    await expect(stop).toHaveCount(0)
    await expect(answers(ipad, 'Stopped.')).toBeVisible()
    await shot(ipad, '6-stopped')

    // Before it runs a command it asks, the command set as code in its parts.
    await field(ipad).fill('ask: run the lane tests')
    await send_button(ipad).click()
    const card = ipad.getByRole('group', { name: 'Pip wants to run' })
    await expect(card).toBeVisible({ timeout: joined_ms })
    await expect(card.locator('.chat__shell-program')).toHaveText('bun')
    await expect(card.locator('.chat__shell-name')).toHaveText('test:browser')
    await expect(card.locator('.chat__shell-flag')).toHaveText('--grep')
    await expect(card.locator('.chat__shell-string')).toHaveText('"lanes"')
    await shot(ipad, '7-asks')
    await card.getByRole('button', { name: 'Allow' }).click()
    await expect(answers(ipad, /Allowed, and the lane tests pass/)).toBeVisible({
      timeout: joined_ms,
    })
    await shot(ipad, '8-allowed')

    // The plus offers another: each agent set up on the Mac in a place of its own, with one
    // Start. Open, the plus is a cross on a red disc that puts the offer away, as Escape does.
    const plus = ipad.getByRole('button', { name: 'Start an agent' })
    const offer = ipad.getByRole('group', { name: 'Start an agent' })
    await plus.click()
    await expect(offer.getByRole('listitem')).toHaveText(['ClaudeWorks here, on your MacStart'])
    await expect(plus).toHaveCSS('background-color', 'rgb(168, 50, 74)')
    const turned = 'matrix(0.707107, 0.707107, -0.707107, 0.707107, 0, 0)'
    await expect(plus.locator('svg')).toHaveCSS('transform', turned)
    const wide = async (locator: typeof offer) => (await locator.boundingBox())!.width
    const offered = offer.getByRole('button', { name: 'Start Claude' })
    expect(await wide(offered)).toBeLessThan((await wide(offer)) / 3)
    await shot(ipad, '8b-start-offers')
    await plus.click()
    await expect(offer).toHaveCount(0)
    await expect(plus).toHaveAttribute('aria-expanded', 'false')
    await expect(plus.locator('svg')).toHaveCSS('transform', 'none')
    await plus.click()
    await offered.focus()
    await ipad.keyboard.press('Escape')
    await expect(offer).toHaveCount(0)
    await expect(plus).toBeVisible()

    // With two agents, a chip held brings up End for its agent, which asks first.
    const second = path.join(root, 'second.json')
    const join = ['--session', session, '--label', 'Second', '--out', second]
    expect(command(root, 'whiteboard-join', ...join).code).toBe('joined')
    const chip = ipad.getByRole('button', { name: /^Second/ })
    await expect(chip).toBeVisible({ timeout: joined_ms })
    await chip.hover()
    await ipad.mouse.down()
    const second_end = ipad.getByRole('group', { name: 'End Second?' })
    await expect(second_end).toBeVisible()
    await ipad.mouse.up()
    await shot(ipad, '9-end-asks')
    await second_end.getByRole('button', { name: 'End Second' }).click()
    await expect(chip).toHaveCount(0)

    // Alone again, its line is held the same way; a tap on it does nothing, Keep puts End
    // away, and from the keyboard it comes up at once.
    const sheet = ipad.getByRole('group', { name: 'End Pip?' })
    await agent.click()
    await expect(sheet).toHaveCount(0)
    await agent.hover()
    await ipad.mouse.down()
    await expect(sheet).toBeVisible()
    await ipad.mouse.up()
    await sheet.getByRole('button', { name: 'Keep' }).click()
    await expect(sheet).toHaveCount(0)
    await agent.focus()
    await ipad.keyboard.press('Shift+F10')
    await sheet.getByRole('button', { name: 'End Pip' }).click()
    await expect(ipad.getByRole('button', { name: 'Start Claude' })).toBeVisible({
      timeout: joined_ms,
    })
    await expect(mine(ipad, 'hello there')).toBeVisible()
    await shot(ipad, '10-ended')
    const members = command(root, 'whiteboard-members', '--session', session)
    expect(members.members).toEqual([])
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
