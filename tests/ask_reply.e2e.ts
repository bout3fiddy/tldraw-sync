// The person answers an agent from the ask's sheet on Home, as they asked on 2026-12-11: they
// looked at a task and wanted to reply to it, and could only by opening the board's chat first.
// Behind the `ask_reply` flag, on for everyone since the person tried it on 2026-12-11, the
// chat's own composer stands at the sheet's foot: its draft is the board chat's own, what is
// sent reaches the ask's agent as the chat sends it, and the sheet turns to the new ask.
// Switched off, the sheet shows nothing of it.
//
// Run: bun run build && npx playwright test tests/ask_reply.e2e.ts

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
} from './whiteboard_board'
import { layout_faults } from './layout_faults'

test.use({ trace: 'off' })

const phone = { width: 390, height: 844 }

// An agent's staying listener, there until it is stopped: Home tells only of agents that are.
// What it hears is kept, a line of JSON for each request.
function listener(root: string, binding: string) {
  const args = ['src/cli/main.ts', 'whiteboard-listen', '--binding', binding, '--jsonl']
  const child = spawn(process.env.BUN ?? 'bun', args, {
    env: { ...process.env, BOARD_DATA_DIR: root },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  let heard = ''
  child.stdout.on('data', (chunk: Buffer) => (heard += chunk.toString()))
  const closed = once(child, 'close')
  const leave = async () => {
    child.kill('SIGTERM')
    await closed
  }
  return { leave, heard: () => heard }
}

async function shot(page: Page, name: string) {
  await page.waitForTimeout(400)
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

test('an ask is answered from its sheet, with the chat’s own composer', async ({ browser }) => {
  await board_linked(browser, async ({ root, file, ipad, bound, cli, session, origin }) => {
    await ipad.setViewportSize(ipad_landscape)
    await chat_send(ipad, 'Draw the tide table for the coast.')
    const [event] = bound('poll').events
    const told = (id: string, ...rest: string[]) => bound('ack', '--event', id, ...rest).status
    expect(told(event.id, '--state', 'received')).toBe('success')
    expect(told(event.id, '--state', 'working', '--message', 'Running `bun tides.ts`')).toBe(
      'success',
    )
    const { leave, heard } = listener(root, file)
    const there = () => cli('whiteboard-members', '--session', session).listening?.length ?? 0
    await expect.poll(there, { timeout: navigation_ms }).toBe(1)

    // Switched off, the sheet is as it was: Open in chat, and no composer.
    expect(cli('feature-off', '--name', 'ask_reply')).toMatchObject({ code: 'feature_off' })
    await ipad.goto(`${origin}/draw`)
    const home = ipad.getByRole('main', { name: 'Home' })
    const now = home.getByRole('region', { name: 'Now' })
    const card = now.getByRole('button', { name: /^Agent/ })
    await expect(card).toContainText('bun tides.ts', { timeout: navigation_ms })
    await card.click()
    const sheet = ipad.getByRole('group', { name: 'Draw the tide table for the coast.' })
    await expect(sheet.getByRole('button', { name: 'Open in chat' })).toBeVisible()
    await expect(field(ipad)).toHaveCount(0)
    await sheet.getByRole('button', { name: 'Close' }).click()

    // Switched on, the chat's composer stands under Open in chat, a word now, not a pill.
    expect(cli('feature-on', '--name', 'ask_reply')).toMatchObject({ code: 'feature_on' })
    await ipad.reload()
    await card.click()
    await expect(field(ipad)).toBeVisible({ timeout: navigation_ms })
    await expect(sheet.getByRole('button', { name: 'Open in chat' })).toHaveAttribute(
      'data-kind',
      'quiet',
    )
    await expect(field(ipad)).toHaveAttribute('aria-placeholder', 'Message')
    expect(await layout_faults(ipad)).toEqual([])
    await shot(ipad, '1-sheet-reply-ipad')

    // What is typed is the board chat's own draft: it is there again when the sheet is.
    await field(ipad).fill('Skip the legend.')
    await sheet.getByRole('button', { name: 'Close' }).click()
    await expect(sheet).toHaveCount(0)
    await card.click()
    await field_holds(field(ipad), 'Skip the legend.')

    // Sent while the agent works, it reaches the agent as a message of its board's chat, and
    // the sheet turns to it once Home lists it.
    await send_button(ipad).click()
    const steer = () =>
      heard()
        .split('\n')
        .filter((line) => line.includes('Skip the legend.'))
        .map((line) => JSON.parse(line) as { id?: string; event?: { id: string } })
        .map((one) => one.event?.id ?? one.id)
        .find((id) => id !== undefined)
    await expect.poll(steer, { timeout: navigation_ms }).toBeTruthy()
    expect(told(steer()!, '--state', 'received')).toBe('success')
    const turned = ipad.getByRole('group', { name: 'Skip the legend.' })
    await expect(turned).toBeVisible({ timeout: navigation_ms })
    await expect(field(ipad)).toBeVisible()
    await field_holds(field(ipad), '')
    await shot(ipad, '2-sheet-turned-ipad')

    // Nothing overlaps or runs past its place, on an iPad held upright and on a phone.
    for (const [size, name] of [
      [ipad_portrait, '3-sheet-reply-upright'],
      [phone, '4-sheet-reply-phone'],
    ] as const) {
      await ipad.setViewportSize(size)
      await expect(field(ipad)).toBeInViewport()
      expect(await layout_faults(ipad)).toEqual([])
      await shot(ipad, name)
    }

    // Switched off again, nothing of it is left.
    expect(cli('feature-off', '--name', 'ask_reply')).toMatchObject({ code: 'feature_off' })
    await ipad.setViewportSize(ipad_landscape)
    await ipad.reload()
    await expect(card).toBeVisible({ timeout: navigation_ms })
    await card.click()
    const foot = ipad.locator('.ask-sheet')
    await expect(foot.getByRole('button', { name: 'Open in chat' })).toBeVisible()
    await expect(field(ipad)).toHaveCount(0)
    await leave()
  })
})
