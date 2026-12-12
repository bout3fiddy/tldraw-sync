// Multiplayer, from the iPad and a phone: off by default (leaving nothing of it in Settings,
// board menus, or routes), and when switched on: owner display name in Settings, 1-time invite
// QR/link, Knock-to-Admit from an unpaired guest browser, stripped Guest board with distinct
// badge, people-only chat, frozen Draft & Approve reaching the linked agent only on Accept, and
// immediate End room revocation.
//
// Run: bun run build && bunx playwright test tests/multiplayer.e2e.ts

import { expect, test, type Page } from '@playwright/test'
import os from 'node:os'
import { board_linked, chat_open, ipad_landscape, scan } from './whiteboard_board'

test.use({ trace: 'off' })

const phone = { width: 390, height: 844 }

function network_origin(scanned: URL): string {
  const address = Object.values(os.networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .find((entry) => entry.family === 'IPv4' && !entry.internal)

  if (address === undefined) throw Error('This computer has no address but loopback.')

  return `${scanned.protocol}//${address.address}:${scanned.port}`
}

async function fits_page(page: Page) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(wide).toBeLessThanOrEqual(0)
}

async function fits_dialog(page: Page) {
  const wide = await page.getByRole('dialog').evaluate((dialog) => {
    const inside = [...dialog.querySelectorAll('*')] as HTMLElement[]
    const edge = dialog.getBoundingClientRect().right
    return inside.filter((element) => element.getBoundingClientRect().right > edge + 0.5).length
  })
  expect(wide).toBe(0)
}

async function open_boards_drawer(page: Page) {
  const menu = page.getByRole('button', { name: 'Menu', exact: true })
  if (await menu.isVisible()) await menu.click()
  const boards = page.getByRole('button', { name: 'Boards', exact: true })
  if (await boards.isVisible()) await boards.click()
  const rail = page.getByRole('complementary', { name: 'Boards' })
  await expect(rail).toBeVisible()
  return rail
}

test('multiplayer switched off leaves nothing of it on iPad or phone', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, cli, session }) => {
    expect(cli('feature-off', '--name', 'multiplayer')).toMatchObject({ code: 'feature_off' })
    const scanned = await scan(stage)
    const origin = network_origin(scanned)
    await ipad.setViewportSize(ipad_landscape)
    await ipad.goto(`${origin}/s/${session}/draw${scanned.search}`)

    // Feature is switched off in feature-list and returns 404 on multiplayer routes.
    expect(cli('feature-list').features).toContainEqual(
      expect.objectContaining({ name: 'multiplayer', on: false }),
    )
    const status = await ipad.evaluate(async () => (await fetch('/api/multiplayer/name')).status)
    expect(status).toBe(404)

    // Board menu has no Invite guest item.
    const rail = await open_boards_drawer(ipad)
    await rail.getByRole('link', { name: /Untitled board|Board/ }).first().click({ button: 'right' })
    await expect(ipad.getByRole('menuitem', { name: 'Invite guest' })).toHaveCount(0)
    await ipad.keyboard.press('Escape')

    // Settings has no Your name section on iPad or Phone.
    await ipad.goto(`${origin}/draw?at=settings`)
    await expect(ipad.getByRole('heading', { name: 'Settings' })).toBeVisible()
    await expect(ipad.getByRole('heading', { name: 'Your name' })).toHaveCount(0)
    await ipad.setViewportSize(phone)
    await expect(ipad.getByRole('heading', { name: 'Your name' })).toHaveCount(0)
    await fits_page(ipad)
  })
})

test('multiplayer switched on: name, invite, knock, admit, Draft & Approve, and End room', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, stage, cli, bound, session }) => {
    expect(cli('feature-on', '--name', 'multiplayer')).toMatchObject({ code: 'feature_on' })
    const scanned = await scan(stage)
    const origin = network_origin(scanned)

    await ipad.setViewportSize(ipad_landscape)
    await ipad.goto(`${origin}/s/${session}/draw${scanned.search}`)

    // Owner sets display name in Settings.
    await ipad.goto(`${origin}/draw?at=settings`)
    const name_field = ipad.getByRole('textbox', { name: 'Your name' })
    await expect(name_field).toBeVisible()
    await name_field.fill('Maya')
    await name_field.blur()
    await expect(ipad.getByText('Saved').first()).toBeVisible()

    // Owner opens board and opens Invite guest sheet from the board menu.
    await ipad.goto(`${origin}/s/${session}/draw`)
    const rail = await open_boards_drawer(ipad)
    await rail.getByRole('link', { name: /Untitled board|Board/ }).first().click({ button: 'right' })
    await ipad.getByRole('menuitem', { name: 'Invite guest' }).click()

    const dialog = ipad.getByRole('dialog')
    await expect(dialog.getByRole('heading', { name: /^Invite to/ })).toBeVisible()
    const qr_row = dialog.locator('[data-invite-url]')
    await expect(qr_row).toBeVisible()
    await fits_dialog(ipad)
    const raw_invite = await qr_row.getAttribute('data-invite-url')
    expect(raw_invite).toContain('?guest=')
    const parsed_invite = new URL(raw_invite!)
    const guest_url = `${origin}${parsed_invite.pathname}${parsed_invite.search}`

    // Fresh unpaired browser context opens the invite link at Phone width.
    const guest_ctx = await browser.newContext({ viewport: phone })
    const guest = await guest_ctx.newPage()
    try {
      await guest.goto(guest_url)
      await expect(guest.getByText(/Hosted by Maya/)).toBeVisible()
      await fits_page(guest)
      await guest.getByRole('textbox', { name: 'Your name' }).fill('Sam')
      await guest.getByRole('button', { name: 'Ask to join' }).click()
      await expect(guest.getByText(/Waiting for Maya to admit you/)).toBeVisible()

      // Owner admits Sam from the open Invite sheet.
      await expect(dialog.getByText('Sam wants to join')).toBeVisible()
      await dialog.getByRole('button', { name: 'Admit Sam' }).click()
      await expect(dialog.getByText('In this room')).toBeVisible()
      await dialog.getByRole('button', { name: 'Done' }).click()

      // Guest lands on the stripped Guest board with distinct guest badge.
      await expect(guest.getByText('Guest · Sam')).toBeVisible()
      await fits_page(guest)

      // Guest sends a people-only message; owner sees it in chat and agent stays unbothered.
      await guest.getByRole('textbox', { name: 'Message host' }).fill('Hi Maya!')
      await guest.getByRole('button', { name: 'Send', exact: true }).click()
      await expect(guest.getByText('Hi Maya!')).toBeVisible()

      // Guest switches to Draft for agent and submits a draft.
      await guest.getByRole('button', { name: 'Draft for agent' }).click()
      await guest.getByRole('textbox', { name: 'Draft prompt for agent' }).fill('Add a retry box')
      await guest.getByRole('button', { name: 'Send draft' }).click()
      await expect(guest.getByText(/Waiting for Maya/)).toBeVisible()

      // Owner opens chat at Phone width too, verifies Draft & Approve fits, and clicks Accept.
      await ipad.setViewportSize(phone)
      await chat_open(ipad)
      await expect(ipad.getByText('Hi Maya!')).toBeVisible()
      await expect(ipad.getByText(/Sam wants to send/)).toBeVisible()
      await expect(ipad.getByText('Add a retry box')).toBeVisible()
      await fits_page(ipad)
      await ipad.getByRole('button', { name: 'Accept & send' }).click()

      // Accepted draft reaches the guest UI as Accepted & sent and queues on the linked agent.
      await expect(guest.getByText('Accepted & sent')).toBeVisible()
      const polled = bound('poll')
      expect(JSON.stringify(polled)).toContain('Add a retry box')

      // Owner closes the room; guest immediately sees Session ended.
      await ipad.getByRole('button', { name: 'Manage' }).click()
      await ipad.getByRole('dialog').getByRole('button', { name: 'End room' }).click()
      await expect(guest.getByRole('heading', { name: 'Session ended' })).toBeVisible()
    } finally {
      await guest_ctx.close()
    }
  })
})
