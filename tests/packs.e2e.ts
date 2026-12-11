// Packs, from the iPad: a board's menu holds Packs, a sheet of the packs there are. One the
// computer does not keep says Get, which fetches it and gives it to the board; a newer release
// is taken with one tap; the tick takes the pack back. The list and the pack are real git
// repositories in a temporary folder, released as a pack on GitHub is: by a tag.
//
// Run: bun run build && npx playwright test tests/packs.e2e.ts

import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { board_linked, ipad_landscape, scan } from './whiteboard_board'

test.use({ trace: 'off' })

const about = 'Interface designs true to the app, at iPad and phone sizes, checked before shown'
const phone = { width: 390, height: 844 }

async function shot(page: Page, name: string) {
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

const sh = (cwd: string, ...argv: string[]) =>
  execFileSync('git', argv, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })

function repo_make(root: string, name: string): string {
  const repo = path.join(root, name)
  fs.mkdirSync(repo, { recursive: true })
  sh(repo, 'init', '--quiet', '--initial-branch', 'main')
  sh(repo, 'config', 'user.email', 'test@example.invalid')
  sh(repo, 'config', 'user.name', 'Test')
  return repo
}

function commit(repo: string, files: Record<string, string>, tag: string | null): void {
  for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(repo, file), text)

  sh(repo, 'add', '--all')
  sh(repo, 'commit', '--quiet', '--message', tag ?? 'work')

  if (tag !== null) sh(repo, 'tag', tag)
}

// A list of two packs: one released, and one, long-named, that has no release yet.
function packs_own() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'packs-e2e-')))
  const design = repo_make(root, 'pack-design')
  const unreleased = repo_make(root, 'pack-unreleased')
  const list = repo_make(root, 'list')
  const release = (version: string, page: string) => {
    const pack_json = JSON.stringify({ name: 'design', about, version })
    commit(design, { 'pack.json': pack_json, 'PACK.md': page }, `v${version}`)
  }
  const packs = [
    { name: 'design', about, repo: design },
    { name: 'a-pack-with-a-very-long-name-ok', about: about.repeat(2), repo: unreleased },
  ]
  commit(unreleased, { 'README.md': 'Nothing yet.' }, null)
  commit(list, { 'packs.json': JSON.stringify({ packs }) }, null)
  release('0.1.0', 'Look at the real screen first.')
  const before = process.env.TLDRAW_SYNC_PACKS
  process.env.TLDRAW_SYNC_PACKS = list
  const restore = () => {
    if (before === undefined) delete process.env.TLDRAW_SYNC_PACKS
    else process.env.TLDRAW_SYNC_PACKS = before

    fs.rmSync(root, { recursive: true, force: true })
  }
  return { release, restore }
}

function network_origin(scanned: URL): string {
  const address = Object.values(os.networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .find((entry) => entry.family === 'IPv4' && !entry.internal)

  if (address === undefined) throw Error('This computer has no address but loopback.')

  return `${scanned.protocol}//${address.address}:${scanned.port}`
}

// Nothing in the sheet runs past its edge: a long name or line wraps inside it.
async function fits(page: Page) {
  const wide = await page.getByRole('dialog').evaluate((dialog) => {
    const inside = [...dialog.querySelectorAll('*')] as HTMLElement[]
    const edge = dialog.getBoundingClientRect().right
    return inside.filter((element) => element.getBoundingClientRect().right > edge + 0.5).length
  })
  expect(wide).toBe(0)
}

test('a board is given a pack from its menu, takes its new release, and gives it back', async ({
  browser,
}) => {
  const own = packs_own()

  try {
    await board_linked(browser, async ({ ipad, stage, cli, session }) => {
      const scanned = await scan(stage)
      const origin = network_origin(scanned)
      cli('session-create', '--name', 'Posters')
      await ipad.setViewportSize(ipad_landscape)
      await ipad.goto(`${origin}/s/${session}/draw${scanned.search}`)
      await ipad.goto(`${origin}/draw`)
      const rail = ipad.getByRole('complementary', { name: 'Boards' })
      const sheet = ipad.getByRole('dialog')
      const open = async () => {
        await rail.getByRole('link', { name: /Posters/ }).click({ button: 'right' })
        await ipad.getByRole('menuitem', { name: 'Packs' }).click()
        await expect(sheet.getByRole('heading', { name: 'Posters' })).toBeVisible()
      }

      // The list is read when the sheet opens: both packs, neither kept here yet.
      await open()
      const get = sheet.getByRole('button', { name: 'Get design' })
      await expect(get).toContainText(about)
      await expect(sheet.getByRole('listitem')).toHaveCount(2)
      await expect(sheet.getByRole('checkbox')).toHaveCount(0)
      await fits(ipad)
      await shot(ipad, '1-packs-listed')

      // Get fetches the pack and gives it to this board: its line now has the tick.
      await get.click()
      const design = sheet.getByRole('checkbox', { name: /^design/ })
      await expect(design).toBeChecked()
      await expect(design).toContainText('0.1.0')
      await expect(sheet.locator('[role=status]')).toBeEmpty()
      await shot(ipad, '2-pack-given')

      // A pack with no release says so, and nothing is kept of it.
      await sheet.getByRole('button', { name: /^Get a-pack/ }).click()
      await expect(sheet.getByRole('status')).toContainText('No release')
      await expect(sheet.getByRole('checkbox')).toHaveCount(1)
      await sheet.getByRole('button', { name: 'Done' }).click()
      await expect(sheet).toHaveCount(0)

      // A release is a tag in the pack's own repository; the sheet offers it when next opened.
      own.release('0.2.0', 'Look at the real screen first, then draw the phone.')
      await open()
      const update = sheet.getByRole('button', { name: 'Update to 0.2.0' })
      await expect(update).toBeVisible()
      await expect(ipad.locator('.rail__menu')).toHaveCount(0)
      await shot(ipad, '3-pack-newer')
      await update.click()
      await expect(design).toContainText('0.2.0')
      await expect(update).toHaveCount(0)
      await expect(design).toBeChecked()


      // The tick takes the pack back from this board; the computer still keeps it.
      await design.click()
      await expect(design).not.toBeChecked()
      await expect(design).toContainText('0.2.0')
      await design.click()
      await expect(design).toBeChecked()
      await sheet.getByRole('button', { name: 'Done' }).click()

      // On a phone the list of boards is part of Home, and the sheet is the same lines,
      // within the screen.
      await ipad.setViewportSize(phone)
      const row = ipad.locator('.rail__row').getByRole('link', { name: /Posters/ })
      await row.click({ button: 'right' })
      await ipad.getByRole('menuitem', { name: 'Packs' }).click()
      await expect(design).toBeChecked()
      await expect(sheet.getByRole('listitem')).toHaveCount(2)
      await fits(ipad)
      await shot(ipad, '4-packs-phone')
    })
  } finally {
    own.restore()
  }
})
