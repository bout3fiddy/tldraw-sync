// Home tracks what the person asked, as they asked for it on 2026-12-10: the Latest list was
// too busy and too wordy, and they wanted to see what is going on and what needs them. Now
// holds each ask at work and each to check, named by the agent's title; ticked, an answer is
// done, for every device. Each project has a row, a square for each ask of the week, and a page
// of its own with its boards in lanes. Any ask opens to how it went.
//
// Run: bun run build && npx playwright test tests/home_work.e2e.ts

import { expect, test, type Page } from '@playwright/test'
import {
  board_linked,
  chat_send,
  ipad_landscape,
  navigation_ms,
} from './whiteboard_board'

test.use({ trace: 'off' })

// Taken once whatever moves has come to rest: a sheet slides in.
async function shot(page: Page, name: string) {
  await expect
    .poll(() =>
      page.evaluate(() =>
        document.getAnimations().some((animation) => animation.playState === 'running'),
      ),
    )
    .toBe(false)
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

test('an ask is tracked from Working to To check, ticked Done, in its project too', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, bound, cli, session, origin }) => {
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

    // At work, the ask is a card under Working, named by the person's words until the agent
    // names it.
    await ipad.goto(`${origin}/draw`)
    const home = ipad.getByRole('main', { name: 'Home' })
    const now = home.getByRole('region', { name: 'Now' })
    const card = now.getByRole('button', { name: /Draw the tide table for the coast\./ })
    await expect(card).toBeVisible({ timeout: navigation_ms })
    await expect(now.getByText('Nothing to check')).toBeVisible()
    await expect(home.getByRole('region', { name: 'Latest' })).toHaveCount(0)
    await expect(home.getByRole('tab')).toHaveCount(0)
    const projects = home.getByRole('region', { name: 'Projects' })
    const row = projects.getByRole('link', { name: /Coast/ })
    await expect(row.getByRole('img')).toHaveAccessibleName('1 Working')
    await shot(ipad, '1-now-working')

    // Opened, it tells how it went, step by step.
    await card.click()
    const sheet = ipad.getByRole('group', { name: 'Draw the tide table for the coast.' })
    await expect(sheet).toContainText('Reading the tides')
    await expect(sheet).toContainText('Working')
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
    await expect(now.getByText('Nothing at work')).toBeVisible()
    await expect(row.getByRole('img')).toHaveAccessibleName('1 To check')
    await shot(ipad, '3-now-to-check')
    await titled.click()
    const answered = ipad.getByRole('group', { name: 'Tide table' })
    await expect(answered).toContainText('Drawn the table.')
    await expect(answered).not.toContainText('Title:')
    await expect(answered).toContainText('Answered')
    await shot(ipad, '4-ask-to-check')

    // Ticked checked, it is done for every device: Home read again says so.
    await answered.getByRole('button', { name: 'Checked' }).click()
    await expect(answered.getByRole('button', { name: 'Checked' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await answered.getByRole('button', { name: 'Close' }).click()
    await expect(now.getByText('Nothing to check')).toBeVisible()
    await expect(row).toContainText('1 done this week')
    await ipad.reload()
    await expect(row.getByRole('img')).toHaveAccessibleName('1 Done', { timeout: navigation_ms })
    await shot(ipad, '5-done')

    // The project opens its page: its board in a lane, the ask a square of the week and on
    // today's bar of two weeks.
    await row.click()
    await expect(ipad).toHaveURL(`${origin}/draw?at=project-${project}`)
    const page = ipad.getByRole('main', { name: 'Coast' })
    const lane = page.getByRole('row').filter({ has: ipad.getByRole('img') })
    await expect(lane.getByRole('img', { name: '1 Done' })).toBeVisible()
    await expect(lane.getByRole('img', { name: '1 ask in two weeks, 1 today' })).toBeVisible()
    await expect(ipad).toHaveTitle('Coast · Board')
    await shot(ipad, '6-project')
    await page.getByRole('button', { name: 'Home' }).click()
    await expect(home).toBeVisible()

    // On a phone the columns stand one under the other.
    await ipad.setViewportSize({ width: 393, height: 852 })
    await expect(now).toBeVisible()
    await shot(ipad, '7-phone')
  })
})
