// Live follow across paired devices behind the `follow` flag: off by default (nothing leaks and
// devices stay independent); switched on, board, page, chat open/close, read receipts and unsent
// drafts stay synced live across iPad and desktop stage, and a fresh tab or the Home Screen icon
// picks up where you left.
//
// Run: bun run build && bunx playwright test tests/follow.e2e.ts

import { expect, test, type Page } from '@playwright/test'
import path from 'node:path'
import { strip_open } from './top_strip'
import {
  action_ms,
  board_linked,
  chat_button,
  chat_open,
  field,
  field_holds,
  ipad_landscape,
  navigation_ms,
  protocol,
  send_button,
  sketch_open,
} from './whiteboard_board'

test.use({ trace: 'off', actionTimeout: action_ms, navigationTimeout: navigation_ms })

const unread = (page: Page) => page.getByTestId('chat-unread')
const wake = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))

test('follow is off by default and syncs board, page, chat, reads and drafts when on', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, ipad, stage, cli, bound, session, origin }) => {
    await ipad.setViewportSize(ipad_landscape)
    const second = cli(
      'whiteboard-link',
      '--protocol',
      protocol,
      '--owner',
      'second',
      '--out',
      path.join(root, 'second.binding'),
    )
    expect(second.status).toBe('success')
    const second_id = String(second.session)
    expect(cli('session-rename', '--session', second_id, '--name', 'Second').status).toBe('success')

    // Switched off: /api/follow is refused and opening chat on iPad leaves stage closed.
    expect(cli('feature-off', '--name', 'follow')).toMatchObject({ code: 'feature_off' })
    await wake(ipad)
    await wake(stage)
    const status_off = await ipad.evaluate(async () => (await fetch('/api/follow')).status)
    expect(status_off).toBe(404)
    expect(cli('feature-list').features).toContainEqual(
      expect.objectContaining({ name: 'follow', on: false }),
    )
    await sketch_open(stage)
    await chat_open(ipad)
    await expect(chat_button(stage)).toHaveAttribute('aria-expanded', 'false')
    await sketch_open(ipad)

    // Pre-existing read divergence before follow turns on: iPad reads an answer, stage does not.
    const prior_key = '00000000-0000-7000-8000-000000000098'
    expect(bound('say', '--idempotency-key', prior_key, '--message', 'Before follow').code).toBe(
      'message_sent',
    )
    await expect(unread(ipad)).toHaveText('1')
    await expect(unread(stage)).toHaveText('1')
    await chat_open(ipad)
    await expect(unread(ipad)).toHaveCount(0)
    await expect(unread(stage)).toHaveText('1')
    await sketch_open(ipad)

    // Switch follow on and wake both tabs: iPad's existing higher read mark seeds to the host
    // and clears stage's stale unread badge automatically without reopening chat.
    expect(cli('feature-on', '--name', 'follow')).toMatchObject({ code: 'feature_on' })
    await wake(ipad)
    await wake(stage)
    await expect
      .poll(() => ipad.evaluate(async () => (await fetch('/api/follow')).status))
      .toBe(200)
    await expect(unread(stage)).toHaveCount(0)

    // Agent sends an answer while both chats are closed -> both show unread 1.
    const key = '00000000-0000-7000-8000-000000000099'
    expect(bound('say', '--idempotency-key', key, '--message', 'Hello both!').code).toBe(
      'message_sent',
    )
    await expect(unread(ipad)).toHaveText('1')
    await expect(unread(stage)).toHaveText('1')

    // Opening chat on iPad clears unread on both devices AND opens chat on stage live.
    await chat_open(ipad)
    await expect(unread(ipad)).toHaveCount(0)
    await expect(chat_button(stage)).toHaveAttribute('aria-expanded', 'true')
    await expect(unread(stage)).toHaveCount(0)

    // Typing an unsent draft on iPad appears live in stage's input field.
    await field(ipad).fill('Pick up right here')
    await field_holds(field(stage), 'Pick up right here')

    // Sending on iPad clears stage's input field too.
    await send_button(ipad).click()
    await field_holds(field(ipad), '')
    await field_holds(field(stage), '')

    // Switch to the second board on iPad -> stage follows immediately to that board.
    await sketch_open(ipad)
    await expect(chat_button(stage)).toHaveAttribute('aria-expanded', 'false')
    await ipad.getByRole('button', { name: 'Menu' }).click()
    await ipad.getByRole('button', { name: 'Boards' }).click()
    await ipad.getByRole('link', { name: /Second/ }).click()
    await expect(ipad).toHaveURL(new RegExp(`/s/${second_id}/draw`))
    await expect(stage).toHaveURL(new RegExp(`/s/${second_id}$`))

    // Open chat on Second and type a draft; stage receives it live.
    await chat_open(ipad)
    await expect(chat_button(stage)).toHaveAttribute('aria-expanded', 'true')
    await field(ipad).fill('Fresh tab handoff')
    await field_holds(field(stage), 'Fresh tab handoff')

    // Add a second page on Second from iPad, then turn back to Page 1 -> stage follows both!
    await sketch_open(ipad)
    await ipad.getByRole('button', { name: 'Menu' }).click()
    await ipad.getByRole('button', { name: /^Pages/ }).click()
    const pages = ipad.getByRole('dialog', { name: 'Pages' })
    await pages.getByRole('button', { name: 'New page' }).click()
    await expect(stage.getByRole('button', { name: /^Pages/ })).toHaveAccessibleName(
      'Pages, page 2 of 2',
    )
    await ipad.getByRole('button', { name: /^Pages/ }).click()
    await pages.getByRole('button', { name: /^Page 1/ }).click()
    await expect(stage.getByRole('button', { name: /^Pages/ })).toHaveAccessibleName(
      'Pages, page 1 of 2',
    )

    // Reopen chat on iPad so a brand-new desktop tab opens on Second, Page 1, chat open + draft.
    await chat_open(ipad)
    await expect(chat_button(stage)).toHaveAttribute('aria-expanded', 'true')

    const fresh = await browser.newPage({ viewport: ipad_landscape })
    try {
      await fresh.goto(`${origin}/`)
      await expect(fresh).toHaveURL(new RegExp(`/s/${second_id}$`))
      await expect(fresh.getByRole('button', { name: /^Pages/ })).toHaveAccessibleName(
        'Pages, page 1 of 2',
      )
      await expect(chat_button(fresh)).toHaveAttribute('aria-expanded', 'true')
      await field_holds(field(fresh), 'Fresh tab handoff')
    } finally {
      await fresh.close()
    }

    // A Home Screen icon opens the page it was saved from. One saved on the first board picks
    // up where the person left off, on Second; the same address in a browser tab stays put.
    const tab = await browser.newPage({ viewport: ipad_landscape })
    const icon = await browser.newPage({ viewport: ipad_landscape })
    try {
      await tab.goto(`${origin}/s/${session}/draw`)
      await icon.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true })
      })
      await icon.goto(`${origin}/s/${session}/draw`)
      await expect(icon).toHaveURL(new RegExp(`/s/${second_id}/draw$`))
      await expect(tab).toHaveURL(new RegExp(`/s/${session}/draw$`))
    } finally {
      await tab.close()
      await icon.close()
    }

    // Switch back to the original board, then switch follow off and confirm /api/follow is gone.
    await sketch_open(ipad)
    await strip_open(ipad)
    await ipad.getByRole('button', { name: 'Boards' }).click()
    await ipad.getByRole('link', { name: /Untitled|Board/ }).first().click()
    await expect(stage).toHaveURL(new RegExp(`/s/${session}$`))

    expect(cli('feature-off', '--name', 'follow')).toMatchObject({ code: 'feature_off' })
    expect(await ipad.evaluate(async () => (await fetch('/api/follow')).status)).toBe(404)
  })
})
