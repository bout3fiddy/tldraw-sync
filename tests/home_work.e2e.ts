// Home tracks what the person asked, as they asked for it on 2026-12-10: the Latest list was
// too busy and too wordy, and they wanted to see what is going on and what needs them. Now
// holds each ask at work and each to check, named by the agent's title; ticked, an answer is
// done, for every device. Each project has a row, a square for each ask of the week, and a page
// of its own with its boards in lanes. Any ask opens to how it went.
//
// Run: bun run build && npx playwright test tests/home_work.e2e.ts

import { expect, test, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  board_linked,
  chat_send,
  field,
  field_holds,
  ipad_landscape,
  ipad_portrait,
  navigation_ms,
  send_button,
  sketch_open,
} from './whiteboard_board'
import { layout_faults } from './layout_faults'

test.use({ trace: 'off' })

// An agent's staying listener, there until it is stopped: Home tells only of agents that are.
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

// Taken once whatever moves has come to rest, as a sheet sliding in; what moves for as long as
// an agent works never rests.
async function shot(page: Page, name: string) {
  await expect
    .poll(() =>
      page.evaluate(() =>
        document
          .getAnimations()
          .some(
            (animation) =>
              animation.playState === 'running' &&
              animation.effect?.getTiming().iterations !== Infinity,
          ),
      ),
    )
    .toBe(false)
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

test('an ask is tracked from Working to To check, ticked Done, in its project too', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, file, ipad, bound, cli, session, origin }) => {
    const made = cli('project-create', '--name', 'Coast')
    expect(made.status).toBe('success')
    const project = String(made.project.id)
    expect(cli('session-move', '--session', session, '--project', project).status).toBe('success')
    await ipad.setViewportSize(ipad_landscape)
    await chat_send(ipad, 'Draw the tide table for the coast.')
    const [event] = bound('poll').events
    const told = (...rest: string[]) => bound('ack', '--event', event.id, ...rest).status
    expect(told('--state', 'received')).toBe('success')
    expect(told('--state', 'working', '--message', 'Reading the tides')).toBe('success')
    expect(told('--state', 'working', '--message', 'Running `bun tides.ts`')).toBe('success')

    // Working tells which agents are at work and on what, as the person asked: an agent that
    // is not there is not at work, whatever it said last.
    await ipad.goto(`${origin}/draw`)
    const home = ipad.getByRole('main', { name: 'Home' })
    const now = home.getByRole('region', { name: 'Now' })
    await expect(now.getByText('Nobody at work')).toBeVisible({ timeout: navigation_ms })
    const leave = listener(root, file)
    const there = () => cli('whiteboard-members', '--session', session).listening?.length ?? 0
    await expect.poll(there, { timeout: navigation_ms }).toBe(1)
    const card = now.getByRole('button', { name: /^Agent/ })
    await expect(card).toContainText('bun tides.ts', { timeout: navigation_ms })
    await expect(card.locator('code')).toHaveText('bun tides.ts')
    await expect(now.getByText('Nothing to check')).toBeVisible()
    await expect(home.getByRole('region', { name: 'Latest' })).toHaveCount(0)
    await expect(home.getByRole('tab')).toHaveCount(2)
    const projects = home.getByRole('region', { name: 'Projects' })
    const row = projects.getByRole('link', { name: /Coast/ })
    await expect(row.getByRole('img')).toHaveAccessibleName('1 Working')
    await shot(ipad, '1-now-working')

    // Now comes first, above Carry on, as the design has it.
    const top = async (name: string) => (await home.getByRole('region', { name }).boundingBox())!.y
    expect(await top('Now')).toBeLessThan(await top('Carry on'))

    // Opened, the agent's card shows its ask, then the work as the chat's tray shows it, the
    // same row the chat runs: what it is doing, its steps behind the caret, and Stop.
    await card.click()
    const sheet = ipad.getByRole('group', { name: 'Draw the tide table for the coast.' })
    const tray = sheet.getByRole('region', { name: 'At work' })
    await expect(tray.getByRole('status')).toHaveAccessibleName(/bun tides\.ts/)
    await expect(tray.getByRole('button', { name: 'Stop' })).toBeVisible()
    await expect(sheet).not.toContainText('Then you asked')
    await shot(ipad, '2-ask-working-line')
    // The row opens downwards here, so its caret points down while shut and up once open: the
    // chat's tray opens up from the composer and points the other way.
    const caret = tray.getByRole('button', { name: /1 message/ }).locator('svg')
    const turn = () => caret.evaluate((svg) => getComputedStyle(svg).transform)
    expect(await turn()).toBe('none')
    await tray.getByRole('button', { name: 'Show 1 message' }).click()
    expect(await turn()).not.toBe('none')
    // What opens stays in sight: on a short screen the steps opened under the panel's edge and
    // the person scrolled for them. The panel follows them into view, as the list of boards does.
    await ipad.setViewportSize({ width: ipad_landscape.width, height: 460 })
    await tray.getByRole('button', { name: 'Show 2 steps' }).click()
    await expect(tray).toContainText('Reading the tides')
    await expect(tray.locator('.chat__task-steps li').last()).toBeInViewport({ ratio: 1 })
    await shot(ipad, '2-steps-short')
    await ipad.setViewportSize(ipad_landscape)
    await expect(sheet.getByRole('button', { name: 'Checked' })).toHaveCount(0)
    await shot(ipad, '2-ask-working')
    await sheet.getByRole('button', { name: 'Close' }).click()
    await expect(sheet).toHaveCount(0)

    // Answered, it waits to be checked, by the title the agent gave it; the answer is read
    // without its title line.
    expect(told('--state', 'updated', '--message', 'Title: Tide table\n\nDrawn the table.')).toBe(
      'success',
    )
    const titled = now.getByRole('button', { name: /^Tide table/ })
    await expect(titled).toBeVisible({ timeout: navigation_ms })
    await expect(now.getByText('Nobody at work')).toBeVisible()
    await expect(row.getByRole('img')).toHaveAccessibleName('1 To check')
    await shot(ipad, '3-now-to-check')
    await titled.click()
    const answered = ipad.getByRole('group', { name: 'Tide table' })
    await expect(answered).toContainText('Drawn the table.')
    await expect(answered).not.toContainText('Title:')
    await expect(answered.getByRole('button', { name: /^Show 2 steps/ })).toBeVisible()
    await shot(ipad, '4-ask-to-check')

    // Ticked checked, the sheet goes down, as the person asked, and it is done for every
    // device: Home read again says so.
    await answered.getByRole('button', { name: 'Checked' }).click()
    await expect(answered).toHaveCount(0)
    await expect(now.getByText('Nothing to check')).toBeVisible()
    await expect(row).toContainText('1 done this week')
    await ipad.reload()
    await expect(row.getByRole('img')).toHaveAccessibleName('1 Done', { timeout: navigation_ms })
    await shot(ipad, '5-done')

    // The project opens its page, laid out as Home is: nothing to check, nobody at work, then
    // its board a line, with its latest ask, today's bar of two weeks and one done.
    await row.click()
    await expect(ipad).toHaveURL(`${origin}/draw?at=project-${project}`)
    const page = ipad.getByRole('main', { name: 'Coast' })
    await expect(page.getByRole('region', { name: 'To check' })).toContainText('Nothing to check')
    await expect(page.getByRole('region', { name: 'Working' })).toContainText('Nobody at work')
    const line = page.getByRole('region', { name: 'Boards' }).getByRole('link')
    await expect(line).toContainText('Tide table')
    await expect(line.getByRole('img', { name: '1 ask in two weeks, 1 today' })).toBeVisible()
    await expect(line).toContainText('1 done this week')
    await expect(ipad).toHaveTitle('Coast · Board')
    await shot(ipad, '6-project')
    await page.getByRole('button', { name: 'Home' }).click()
    await expect(home).toBeVisible()

    // The project's name in the list of boards opens its page too; its caret only folds it.
    const boards = ipad.getByRole('complementary', { name: 'Boards' })
    await boards.getByRole('link', { name: /^Coast/ }).click()
    await expect(ipad).toHaveURL(`${origin}/draw?at=project-${project}`)
    await page.getByRole('button', { name: 'Home' }).click()
    await expect(home).toBeVisible()

    // On a phone the columns stand one under the other.
    await ipad.setViewportSize({ width: 393, height: 852 })
    await expect(now).toBeVisible()
    await shot(ipad, '7-phone')
    await leave()
  })
})

// Reading on Home clears the board's mark even when the person replies instead of ticking.
test('reading and replying on Home keeps the board list and chat in sync', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, bound, origin }) => {
    await ipad.setViewportSize(ipad_landscape)
    await chat_send(ipad, '@Agent Draw the tide table.')
    const [event] = bound('poll').events
    const told = (...args: string[]) => bound('ack', '--event', event.id, ...args).status
    expect(told('--state', 'received')).toBe('success')
    await sketch_open(ipad)
    await ipad.goto(`${origin}/draw`)
    const now = ipad.getByRole('region', { name: 'Now' })
    await expect(now).toBeVisible()
    expect(told('--state', 'updated', '--message', 'Title: Tides\n\nHere are the tides.')).toBe(
      'success',
    )
    const rail = ipad.getByTestId('rail-unread')
    const chat = stage.getByTestId('chat-unread')
    await expect(rail).toHaveText('1')
    await expect(chat).toHaveText('1')
    await now.getByRole('button', { name: /^Tides/ }).click()
    const sheet = ipad.getByRole('group', { name: 'Tides' })
    await expect(sheet).toContainText('Here are the tides.')
    await expect(rail).toHaveCount(0)
    await expect(chat).toHaveCount(0)
    await expect(sheet.getByRole('button', { name: 'Checked' })).toBeVisible()

    await shot(ipad, 'answer-read')
    await field(ipad).fill('Add tomorrow.')
    await send_button(ipad).click()
    await field_holds(field(ipad), '')
    const [next] = bound('poll').events
    expect(bound('ack', '--event', next.id, '--state', 'received').status).toBe('success')
    await expect(now.getByText('Nothing to check')).toBeVisible()
    await ipad.reload()
    await expect(now.getByText('Nothing to check')).toBeVisible()
    await expect(rail).toHaveCount(0)

    // The next answer still waits, on both screens.
    expect(bound('ack', '--event', next.id, '--state', 'updated', '--message', 'Added.').status)
      .toBe('success')
    await expect(rail).toHaveText('1')
    await expect(chat).toHaveText('1')
  })
})

// Nothing is wider than its place, as the person found on the iPad on 2026-12-10: cards wider
// than their column ran over the next and off the screen, and the page panned sideways; the
// sheet's body scrolled sideways; the panel lay over the page. Long titles, more to check than
// are shown, the rest opened, an ask opened at the side: on an iPad either way and a phone.
async function overflows(page: Page): Promise<string[]> {
  const wide = await page.evaluate(() => {
    const wide: string[] = []
    const main = document.querySelector('main.home')

    if (main !== null && main.scrollWidth > main.clientWidth) wide.push('the page pans sideways')

    for (const card of document.querySelectorAll('.work__card')) {
      const cell = card.closest('.work__column, [role="cell"], .bottom-sheet__body')!
      const [inner, outer] = [card.getBoundingClientRect(), cell.getBoundingClientRect()]

      if (inner.right > outer.right + 0.5) wide.push(`a card runs past: ${card.textContent}`)
    }

    const body = document.querySelector('.ask-sheet .bottom-sheet__body')

    if (body !== null && body.scrollWidth > body.clientWidth) wide.push('the sheet pans sideways')

    const panel = document.querySelector('.ask-sheet .bottom-sheet')

    const tint = document.querySelector('.ask-sheet .bottom-sheet__tint')
    const dims = tint !== null && getComputedStyle(tint).display !== 'none'

    if (main !== null && panel !== null && innerWidth >= 760 && !dims) {
      const beside = main.getBoundingClientRect().right <= panel.getBoundingClientRect().left + 0.5

      if (!beside) wide.push('the panel lies over the page')
    }

    return wide
  })
  return [...wide, ...(await layout_faults(page))]
}

test('long asks fit their columns, and an ask opened at the side leaves the page in view', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, bound, cli, session, origin }) => {
    const made = cli('project-create', '--name', 'Harbour')
    expect(cli('session-move', '--session', session, '--project', made.project.id).status).toBe(
      'success',
    )
    await ipad.setViewportSize(ipad_landscape)
    const count = 7

    for (let n = 0; n < count; n++) await chat_send(ipad, `Measure the harbour wall, part ${n}`)

    const events = bound('poll').events as { id: string }[]
    expect(events).toHaveLength(count)

    // One still at work, the rest answered under titles as long as a title may be.
    for (const [n, event] of events.entries()) {
      const told = (...rest: string[]) => bound('ack', '--event', event.id, ...rest).status
      expect(told('--state', 'received')).toBe('success')

      if (n === 0) continue

      const title = `Title: The harbour wall measured end to end, part ${n} of it`
      expect(told('--state', 'updated', '--message', `${title}\n\nMeasured.`)).toBe('success')
    }

    await ipad.goto(`${origin}/draw`)
    const now = ipad.getByRole('region', { name: 'Now' })
    await expect(now.getByRole('button', { name: '1 more' })).toBeVisible({
      timeout: navigation_ms,
    })
    // Its caret points the way the list goes: down for more, up for fewer.
    const caret = (name: string) =>
      now
        .getByRole('button', { name })
        .locator('.home__fold')
        .evaluate((node) => getComputedStyle(node).rotate)
    expect(await caret('1 more')).toBe('90deg')
    await now.getByRole('button', { name: '1 more' }).click()
    await expect.poll(() => caret('Fewer')).toBe('-90deg')

    for (const size of [ipad_landscape, ipad_portrait, { width: 393, height: 852 }]) {
      await ipad.setViewportSize(size)
      await expect.poll(() => overflows(ipad)).toEqual([])
    }

    // Opened at the side, the page narrows beside it; nothing scrolls sideways.
    await ipad.setViewportSize(ipad_landscape)
    await now.getByRole('button', { name: /^The harbour wall measured end to end, part 6/ }).click()
    const sheet = ipad.getByRole('group', { name: /part 6 of it/ })
    await expect(sheet).toContainText('Measured.')
    await expect.poll(() => overflows(ipad)).toEqual([])
    await shot(ipad, 'beside')

    // Upright, beside the list of boards, there is no room beside it: it lies over the page.
    await ipad.setViewportSize(ipad_portrait)
    await expect.poll(() => overflows(ipad)).toEqual([])
    await shot(ipad, 'over')
    await sheet.getByRole('button', { name: 'Close' }).click()
    await ipad.setViewportSize(ipad_landscape)

    // A project's page, as Home is: To check and Working side by side, then its board a line,
    // at every size.
    await ipad.goto(`${origin}/draw?at=project-${made.project.id}`)
    const harbour = ipad.getByRole('main', { name: 'Harbour' })
    const to_check = harbour.getByRole('region', { name: 'To check' })
    const lines = harbour.getByRole('region', { name: 'Boards' }).getByRole('link')
    await expect(lines).toHaveCount(1, { timeout: navigation_ms })
    const working = (await harbour.getByRole('region', { name: 'Working' }).boundingBox())!
    expect((await to_check.boundingBox())!).toMatchObject({ y: working.y })
    await expect(lines.locator('.work__line-latest')).toBeVisible()

    for (const size of [ipad_landscape, ipad_portrait, { width: 393, height: 852 }]) {
      await ipad.setViewportSize(size)
      await expect.poll(() => overflows(ipad)).toEqual([])
      await shot(ipad, `project-${size.width}`)
    }

    // On a phone what waits on the person comes first, a tick each, then a line for the board
    // without its latest ask (design E, 2026-12-10).
    await expect(to_check.getByRole('button', { name: /^Checked: / }).first()).toBeVisible()
    await expect(lines).toHaveCount(1)
    await expect(lines.locator('.work__line-latest')).toBeHidden()

    // On a phone it rises as the chat does: square, the page above it not dimmed. Its X stands
    // where it stays while the answer comes: on the iPhone the sheet rose short and grew when
    // the chat came, and the X went up from under the finger (2026-12-10).
    await ipad.goto(`${origin}/draw`)
    const chat_read = '**/api/whiteboard/chat?**'
    await ipad.route(chat_read, async (route) => {
      await new Promise((done) => setTimeout(done, 1000))
      await route.continue().catch(() => {})
    })
    await now.getByRole('button', { name: /^The harbour wall measured end to end, part 6/ }).click()
    await sheet.evaluate((node) => Promise.all(node.getAnimations().map((one) => one.finished)))
    const close = sheet.getByRole('button', { name: 'Close' })
    const coming = await close.boundingBox()
    await expect(sheet).toContainText('Measured.')
    expect(await close.boundingBox()).toEqual(coming)
    await ipad.unroute(chat_read)
    const looks = await ipad.evaluate(() => ({
      corner: getComputedStyle(document.querySelector('.ask-sheet .bottom-sheet')!)
        .borderTopLeftRadius,
      tint: getComputedStyle(document.querySelector('.ask-sheet .bottom-sheet__tint')!).display,
    }))
    expect(looks).toEqual({ corner: '0px', tint: 'none' })
    await shot(ipad, 'phone-sheet')

    // Opened in chat, the board opens on its chat, the answer in it, though the chat was shut.
    await ipad.evaluate(() => localStorage.setItem('tldraw-sync.view.draw', 'sketch'))
    await sheet.getByRole('button', { name: 'Open in chat' }).click()
    await expect(ipad).toHaveURL(`${origin}/s/${session}/draw`)
    const chat = ipad.getByRole('complementary', { name: 'Chat' })
    await expect(chat).toContainText('Measured.', { timeout: navigation_ms })
    await shot(ipad, 'phone-chat')
  })
})
