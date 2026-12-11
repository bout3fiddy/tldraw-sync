// The whole life of an agent started from the iPad: a board with no agent offers to start the
// one set up on the Mac; an iPad not yet paired is told to pair, and pairs from the address
// `tldraw-sync pair` prints; the agent joins under the name it chose; a message is worked in
// steps and answered; a long step is stopped from its line; a command is allowed from the
// question it asks first, its parts coloured; the agent is ended by holding its name, after
// asking, and its chat stays; an agent added to that chat reads it first and carries it on.
// Claude here is a stand-in that speaks its stream-json (fake_claude.ts), so the journey is the
// same every time.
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
  chat_choose,
  chat_open,
  chat_pill,
  chats_list,
  chats_open,
  command,
  field,
  ipad_portrait,
  mine,
  navigation_ms,
  pill_name,
  room_names,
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

type FoldFrame = {
  height: number
  foot: number
  clip: string
  overflow: string
  opacity: string
  moving: boolean
}

// Every frame of the fold that holds `card` after `button` is pressed, until it rests or goes:
// its height, where the card's foot stands against the fold's, what the fold cuts off and how
// faded the card is. Pressed from the page, so no frame is missed waiting on the test.
function fold_frames(page: Page, button: string, card: string): Promise<FoldFrame[]> {
  return page.evaluate(
    async ({ button, card }) => {
      const frames: FoldFrame[] = []
      document.querySelector<HTMLElement>(button)!.click()

      for (let n = 0; n < 120; n++) {
        await new Promise((frame) => requestAnimationFrame(frame))
        const held = document.querySelector(card)
        const fold = held?.closest<HTMLElement>('.fold')

        if (held === null || held === undefined || fold === null || fold === undefined) break

        const [box, inner] = [fold.getBoundingClientRect(), held.getBoundingClientRect()]
        const moving = fold
          .getAnimations({ subtree: true })
          .some((motion) => motion.playState === 'running')
        const { clipPath: clip, overflow } = getComputedStyle(fold)
        const opacity = getComputedStyle(fold.firstElementChild!).opacity
        const foot = inner.bottom - box.bottom
        frames.push({ height: box.height, foot, clip, overflow, opacity, moving })

        if (!moving && n > 2) break
      }

      return frames
    },
    { button, card },
  )
}

// A fold moves as a drawer: the card in it slides out from under the edge above it, whole and
// unfaded, its foot riding the fold's, cut off only along that edge. On 2026-12-09 the fold cut
// the card's foot, corners and shadow while it moved, faded it, and its edge and shadow came back
// with a jump a moment after it had stopped.
function drawer_moves(frames: readonly FoldFrame[]) {
  const tallest = Math.max(...frames.map((frame) => frame.height))
  const moving = frames.filter((frame) => frame.moving && frame.height < tallest - 1)
  expect(moving.length).toBeGreaterThanOrEqual(2)

  for (const frame of moving) {
    expect(Math.abs(frame.foot)).toBeLessThanOrEqual(1)
    expect(frame.overflow).toBe('visible')
    expect(frame.clip).toMatch(/^inset\(0px -/)
    expect(frame.opacity).toBe('1')
  }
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
    // An iPad not paired with the Mac is told how to pair, even at home, and sees no board.
    await ipad.goto(`${origin}/s/${session}/draw`)
    await expect(ipad.getByRole('heading', { name: 'Pair this device first' })).toBeVisible()
    await expect(ipad.locator('.tl-canvas')).toHaveCount(0)
    await shot(ipad, '1-pair-first')
    const paired = spawnSync(process.env.BUN ?? 'bun', ['src/cli/main.ts', 'pair'], {
      env: { ...process.env, BOARD_DATA_DIR: root },
      encoding: 'utf8',
    })
    expect(paired.status).toBe(0)
    // The address it prints opens Home, on no board: the person asked for that on 2026-12-09,
    // when it led to whichever board came first.
    const code = /\/draw\?device=([0-9a-f]{32})/.exec(paired.stdout)?.[1]
    expect(code).toBeDefined()
    expect(paired.stdout).not.toMatch(/\/s\/[^/]+\/draw\?device=/)
    await ipad.goto(`${origin}/s/${session}/draw?device=${code}`)
    await expect(ipad.locator('html')).toHaveAttribute('data-device', 'paired')
    // Paired, the board says nothing of it: the person pairs once, and on 2026-12-10 found the
    // notice under the board's buttons on the phone weird and unneeded.
    // Counted once, not waited on: a notice goes by itself after 4 s.
    await expect(ipad.locator('.tl-canvas')).toBeVisible()
    expect(await ipad.getByRole('status').filter({ hasText: /pair/i }).count()).toBe(0)

    // The code stays in the address, in its query, so an icon saved to the home screen from
    // here, with its own storage, pairs itself when it opens. On 2026-12-08 the person's icons
    // never did, first with no code at all, then with one after the #.
    expect(new URL(ipad.url()).searchParams.get('device')).toBe(code)
    expect(new URL(ipad.url()).hash).toBe('')
    const icon = await ipad.context().browser()!.newPage()
    await icon.goto(ipad.url())
    await expect(icon.locator('html')).toHaveAttribute('data-device', 'paired')
    await icon.close()

    // A code not good says so, and lets nothing in.
    const stranger = await ipad.context().browser()!.newPage()
    await stranger.goto(`${origin}/s/${session}/draw?device=${'f'.repeat(32)}`)
    await expect(stranger.getByText('That code was used up or is too old.')).toBeVisible()
    await expect(stranger.locator('.tl-canvas')).toHaveCount(0)
    await stranger.close()

    // Opened where it is already paired, nothing is said and the code stays for an icon: the
    // person's browser was paired before their icon was saved.
    await ipad.reload()
    await expect(ipad.locator('.tl-canvas')).toBeVisible()
    expect(new URL(ipad.url()).searchParams.get('device')).toBe(code)
    await expect(ipad.locator('html')).not.toHaveAttribute('data-device')
    await chat_open(ipad)

    // No agent yet: the chat offers the one set up on the Mac.
    await expect(ipad.getByText('No agent here yet.')).toBeVisible()
    await expect(ipad.getByRole('button', { name: 'Start Claude' })).toBeVisible()
    await shot(ipad, '2-no-agent')

    // The model it thinks with is the person's to choose, from those its program lists; the one
    // set up on the Mac is chosen until then.
    const model = ipad.getByRole('button', { name: /^Model: / })
    await expect(model).toHaveAccessibleName('Model: Opus', { timeout: joined_ms })
    await model.click()
    const thinkers = ipad.getByRole('radiogroup', { name: "Claude's model" }).getByRole('radio')
    await expect(thinkers).toHaveText(['OpusFor most', 'FableFor hard', 'SonnetQuick'])
    await expect(thinkers.first()).toHaveAttribute('aria-checked', 'true')
    await shot(ipad, '2b-models')
    await thinkers.nth(1).click()
    await expect(model).toHaveAccessibleName('Model: Fable')
    await expect(model).toHaveAttribute('aria-expanded', 'false')

    // Paired, Start starts it: it joins under the name it chose, named by the pill at the head.
    await ipad.getByRole('button', { name: 'Start Claude' }).click()
    const agent = chat_pill(ipad)
    await expect(agent).toHaveAccessibleName('Pip. Chats', { timeout: joined_ms })
    await expect(ipad.getByRole('button', { name: /^End/ })).toHaveCount(0)
    await expect(agent).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    await shot(ipad, '3-joined')

    // A message is worked in steps and answered.
    await field(ipad).fill('hello there')
    await send_button(ipad).click()
    await expect(answers(ipad, /You said: hello there/)).toBeVisible({ timeout: joined_ms })
    await expect(ipad.getByRole('button', { name: /^Show 1 step/ })).toBeVisible()
    await shot(ipad, '4-answered')

    // It was told the board with its first message, from the board's folder, which the host
    // keeps written, and knows the commands without reading any help.
    await field(ipad).fill('What were you told?')
    await send_button(ipad).click()
    await expect(answers(ipad, /Told the board: yes\. Primed: yes\./)).toBeVisible({
      timeout: joined_ms,
    })
    const folder = path.join(root, 'home', 'boards', `Agents (${session})`)
    expect(fs.readFileSync(path.join(folder, 'CLAUDE.md'), 'utf8')).toBe('@AGENTS.md\n')
    expect(fs.existsSync(path.join(folder, 'AGENTS.md'))).toBe(true)
    const brief = () => fs.readFileSync(path.join(folder, 'brief.md'), 'utf8')
    await expect.poll(brief, { timeout: joined_ms }).toContain('Pip: You said: hello there')
    expect(brief()).toContain('# Agents: the board now')

    // It works with the model chosen, which the Mac keeps for its next start.
    await field(ipad).fill('Which model?')
    await send_button(ipad).click()
    await expect(answers(ipad, /I work with fable\./)).toBeVisible({ timeout: joined_ms })
    const kept = fs.readFileSync(path.join(config, 'agents.toml'), 'utf8')
    expect(kept).toContain('model = "fable"')

    // The board's packs hold at any time, not only at its start: a pack switched on while it
    // runs is told with its next message and named with each one after, and a pack switched
    // off is taken back. Moss was asked of a pack switched on nine hours after it began, and
    // knew of none.
    const packs = async (said: RegExp) => {
      await field(ipad).fill('Which packs?')
      await send_button(ipad).click()
      await expect(answers(ipad, said).last()).toBeVisible({ timeout: joined_ms })
    }
    const pack = path.join(root, 'home', 'packs', 'design')
    const pack_json = { name: 'design', about: 'Designs true to the app', version: '0.1.0' }
    await packs(/Changed: nothing\. On now: none\./)
    fs.mkdirSync(pack, { recursive: true })
    fs.writeFileSync(path.join(pack, 'pack.json'), JSON.stringify(pack_json))
    fs.writeFileSync(path.join(pack, 'PACK.md'), 'Look first.')
    fs.writeFileSync(path.join(folder, 'packs.json'), '["design"]')
    await packs(/Changed: design on\. On now: design 0\.1\.0\./)
    await packs(/Changed: nothing\. On now: design 0\.1\.0\./)
    fs.writeFileSync(path.join(folder, 'packs.json'), '[]')
    await packs(/Changed: design off\. On now: none\./)

    // Its listener stopping for anything but End leaves it on the board: a fresh listener takes
    // over and the next message is answered. Fern was lost to one that could not read a voice
    // message the board had since learnt to send; eleven agents to listeners sent SIGTERM, which
    // a listener answers by exiting 0, as it does when it is cancelled.
    const listening = () =>
      spawnSync('pgrep', ['-f', `whiteboard-listen --binding ${root}`], { encoding: 'utf8' })
        .stdout.trim()
        .split('\n')
        .filter(Boolean)
    const [first_listener] = listening()
    expect(first_listener).toBeDefined()
    process.kill(Number(first_listener), 'SIGTERM')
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
    const plus_at = 'button[aria-label="Start an agent"]'
    const offer_at = '[role="group"][aria-label="Start an agent"]'
    drawer_moves(await fold_frames(ipad, plus_at, offer_at))
    await expect(offer.getByRole('listitem')).toHaveText(['ClaudeFable'])
    await expect(plus).toHaveCSS('background-color', 'rgb(168, 50, 74)')
    const turned = 'matrix(0.707107, 0.707107, -0.707107, 0.707107, 0, 0)'
    await expect(plus.locator('svg')).toHaveCSS('transform', turned)
    const wide = async (locator: typeof offer) => (await locator.boundingBox())!.width
    const offered = offer.getByRole('button', { name: 'Start Claude' })
    expect(await wide(offered)).toBeLessThan((await wide(offer)) / 3)
    await shot(ipad, '8b-start-offers')
    drawer_moves(await fold_frames(ipad, plus_at, offer_at))
    await expect(offer).toHaveCount(0)
    await expect(plus).toHaveAttribute('aria-expanded', 'false')
    await expect(plus.locator('svg')).toHaveCSS('transform', 'none')
    await plus.click()
    await offered.focus()
    await ipad.keyboard.press('Escape')
    await expect(offer).toHaveCount(0)
    await expect(plus).toBeVisible()

    // With two agents, the pill held brings up End for the agent of the chat open, which asks
    // first. Second's chat is opened from the list.
    const second = path.join(root, 'second.json')
    const join = ['--session', session, '--label', 'Second', '--out', second]
    expect(command(root, 'whiteboard-join', ...join).code).toBe('joined')
    await expect(agent.locator('.chat__switch-others .chat__disc')).toHaveCount(1, {
      timeout: joined_ms,
    })
    await chats_open(ipad)
    await expect(room_names(ipad)).toHaveText(['Pip', 'Second'])
    await shot(ipad, '9-chats')
    await chat_choose(ipad, 'Second')
    await agent.hover()
    await ipad.mouse.down()
    const second_end = ipad.getByRole('group', { name: 'End Second?' })
    await expect(second_end).toBeVisible()
    await ipad.mouse.up()
    await shot(ipad, '9b-end-asks')
    await second_end.getByRole('button', { name: 'End Second' }).click()
    await expect(pill_name(ipad)).toHaveText('Pip')
    await expect(agent.locator('.chat__switch-others')).toHaveCount(0)

    // Alone again, the pill is held the same way; a tap opens the list of chats instead, Keep
    // puts End away, and from the keyboard it comes up at once.
    const sheet = ipad.getByRole('group', { name: 'End Pip?' })
    await agent.click()
    await expect(sheet).toHaveCount(0)
    await expect(chats_list(ipad)).toBeVisible()
    await agent.click()
    await expect(chats_list(ipad)).toHaveCount(0)
    await agent.hover()
    await ipad.mouse.down()
    await expect(sheet).toBeVisible()
    await ipad.mouse.up()
    await sheet.getByRole('button', { name: 'Keep' }).click()
    await expect(sheet).toHaveCount(0)
    await agent.focus()
    await ipad.keyboard.press('Shift+F10')
    await sheet.getByRole('button', { name: 'End Pip' }).click()

    // Pip's chat stays, and where the field was, it offers to add an agent to carry it on.
    const carry = ipad.getByRole('group', { name: 'Carry this chat on' })
    await expect(carry).toContainText('Pip has left this chat', { timeout: joined_ms })
    await expect(field(ipad)).toHaveCount(0)
    await expect(mine(ipad, 'hello there')).toBeVisible()
    await expect(agent).toHaveAccessibleName('Pip, not connected. Chats')
    await shot(ipad, '10-ended')
    const tint = (el: Element) => getComputedStyle(el).getPropertyValue('--agent').trim()
    const pip = await answers(ipad, /You said: hello there/).evaluate(tint)
    expect(command(root, 'whiteboard-members', '--session', session).members).toEqual([])

    // Added, an agent reads the chat before it names itself, and goes on in it: the earlier
    // words stay in sight, and the next are answered there.
    await carry.getByRole('button', { name: 'Add Claude' }).click()
    await expect(pill_name(ipad)).toHaveText('Ash', { timeout: joined_ms })
    await expect(agent).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    await expect(carry).toHaveCount(0)
    await expect(mine(ipad, 'hello there')).toBeVisible()
    await field(ipad).fill('carry on')
    await send_button(ipad).click()
    await expect(answers(ipad, /You said: carry on/)).toBeVisible({ timeout: joined_ms })
    await expect(answers(ipad, /You said: hello there/)).toBeVisible()

    // Pip's lines keep their colour, and Ash has one of its own.
    expect(await answers(ipad, /You said: hello there/).evaluate(tint)).toBe(pip)
    expect(await answers(ipad, /You said: carry on/).evaluate(tint)).not.toBe(pip)
    await shot(ipad, '11-carried')
    type Member = { id: string; label: string; chat?: string }
    const members = (): Member[] =>
      command(root, 'whiteboard-members', '--session', session).members
    const [ash] = members()
    expect(ash).toMatchObject({ label: 'Ash', chat: expect.stringMatching(/^m-[0-9a-f]{16}-/) })

    // Started from the plus, an agent begins a chat of its own, even by the name of one that has
    // left: here Pip, whose chat Ash carried on. That chat stays in the list beside it.
    await agent.focus()
    await ipad.keyboard.press('Shift+F10')
    const end_ash = ipad.getByRole('group', { name: 'End Ash?' })
    await end_ash.getByRole('button', { name: 'End Ash' }).click()
    await expect(carry).toContainText('Ash has left this chat', { timeout: joined_ms })
    await plus.click()
    await offered.click()
    await expect(pill_name(ipad)).toHaveText('Pip', { timeout: joined_ms })
    await expect(agent).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    await expect(carry).toHaveCount(0)
    await expect(mine(ipad, 'hello there')).toHaveCount(0)
    await expect(answers(ipad, /You said: carry on/)).toHaveCount(0)
    await field(ipad).fill('fresh start')
    await send_button(ipad).click()
    await expect(answers(ipad, /You said: fresh start/)).toBeVisible({ timeout: joined_ms })
    await chats_open(ipad)
    await expect(room_names(ipad)).toHaveText(['Pip', 'Pip and Ash'])
    await shot(ipad, '12-own-chat')
    const [fresh, ...more] = members()
    expect(more).toEqual([])
    expect(fresh).toEqual({ id: fresh!.id, label: 'Pip' })
    expect(fresh!.id).not.toBe(ash!.chat)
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
