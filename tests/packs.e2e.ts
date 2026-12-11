// Packs, from the iPad and a phone: Packs is a place of its own in the list of boards, where a
// pack the computer does not keep says Get, a newer release is taken with one tap, and a pack
// is removed; a board's menu holds Packs, a sheet with a switch for each pack kept and Get
// for each that is not. The list and the pack
// are real git repositories in a temporary folder, released as a pack on GitHub is: by a tag.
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

// A list of three packs: one released, one released that gives itself a title, and one,
// long-named, that has no release yet.
function packs_own() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'packs-e2e-')))
  const design = repo_make(root, 'pack-design')
  const unreleased = repo_make(root, 'pack-unreleased')
  const ship = repo_make(root, 'pack-ship')
  const ship_json = { name: 'ship', title: 'Ship it', about: 'Releases, gated', version: '1.0.0' }
  const list = repo_make(root, 'list')
  const release = (version: string, page: string) => {
    const pack_json = JSON.stringify({ name: 'design', about, version })
    commit(design, { 'pack.json': pack_json, 'PACK.md': page }, `v${version}`)
  }
  const packs = [
    { name: 'design', about, repo: design },
    { name: 'ship', title: 'Ship it', about: 'Releases, gated', repo: ship },
    { name: 'a-pack-with-a-very-long-name-ok', about: about.repeat(2), repo: unreleased },
  ]
  commit(unreleased, { 'README.md': 'Nothing yet.' }, null)
  commit(ship, { 'pack.json': JSON.stringify(ship_json), 'PACK.md': 'Gate first.' }, 'v1.0.0')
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

// Nothing on the page runs past the screen's edge.
async function fits_page(page: Page) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(wide).toBeLessThanOrEqual(0)
}

test('a pack is got, switched on for a board, updated, switched off and removed', async ({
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
      const page = ipad.getByRole('main', { name: 'Packs' })
      const open = async () => {
        await rail.getByRole('link', { name: /Posters/ }).click({ button: 'right' })
        await ipad.getByRole('menuitem', { name: 'Packs' }).click()
        await expect(sheet.getByRole('heading', { name: 'Posters' })).toBeVisible()
      }

      // Packs is a row of the list of boards, above Settings, with an address of its own. The
      // list is read when the page opens: three packs, none kept here yet.
      await rail.getByRole('link', { name: 'Packs' }).click()
      await expect(ipad).toHaveURL(`${origin}/draw?at=packs`)
      await expect(ipad).toHaveTitle('Packs · Board')
      const kept = page.getByRole('region', { name: 'On this computer' })
      const more = page.getByRole('region', { name: 'More packs' })
      await expect(kept).toContainText('None yet.')
      await expect(more.getByRole('listitem')).toHaveCount(3)
      await expect(more.getByRole('button', { name: 'Get Design' })).toContainText(about)
      await expect(more.getByRole('button', { name: 'Get Ship it' })).toBeVisible()
      await shot(ipad, '1-packs-page')

      // Get fetches the pack: it is on this computer now, with its version, given to no board.
      await more.getByRole('button', { name: 'Get Design' }).click()
      await expect(kept.getByRole('listitem')).toContainText(['Design'])
      await expect(kept.getByRole('listitem')).toContainText(['0.1.0'])
      await expect(kept.getByRole('listitem')).toContainText(['No board'])
      await expect(more.getByRole('listitem')).toHaveCount(2)

      // A pack with no release says so at its own line, and nothing is kept of it.
      await more.getByRole('button', { name: /^Get A pack/ }).click()
      await expect(more.getByRole('alert')).toContainText('No release')
      await expect(kept.getByRole('listitem')).toHaveCount(1)
      await fits_page(ipad)
      await shot(ipad, '2-pack-kept')

      // The board's menu holds its packs: a switch for each pack the computer keeps, off
      // until the person turns it on. A pack not kept yet says Get: it is fetched and
      // switched on for this board in the one tap.
      await open()
      await expect(ipad.locator('.rail__menu')).toHaveCount(0)
      const design = sheet.getByRole('switch', { name: 'Design' })
      await expect(sheet.getByRole('switch')).toHaveCount(1)
      await expect(design).not.toBeChecked()
      await design.click()
      await expect(design).toBeChecked()
      await sheet.getByRole('button', { name: 'Get Ship it' }).click()
      await expect(sheet.getByRole('switch', { name: 'Ship it' })).toBeChecked()
      await fits(ipad)
      await shot(ipad, '3-board-packs')
      await sheet.getByRole('button', { name: 'Done' }).click()
      await expect(sheet).toHaveCount(0)

      // A touch outside the sheet puts it away too.
      await open()
      await ipad.mouse.click(8, 8)
      await expect(sheet).toHaveCount(0)
      await expect(kept.getByRole('listitem')).toHaveCount(1)

      // A release is a tag in the pack's own repository; the page offers it when next opened.
      own.release('0.2.0', 'Look at the real screen first, then draw the phone.')
      await ipad.reload()
      await expect(kept.getByRole('listitem')).toContainText(['1 board', '1 board'])
      const update = kept.getByRole('button', { name: 'Update to 0.2.0' })
      await update.click()
      await expect(kept.getByRole('listitem')).toContainText(['0.2.0', '1.0.0'])
      await expect(update).toHaveCount(0)

      // On a phone Home has Packs at its head, beside Settings; the board's sheet rises from
      // the foot of the screen, as wide as it, and leads to Packs for more.
      await ipad.setViewportSize(phone)
      await ipad.goto(`${origin}/draw`)
      await ipad.getByRole('button', { name: 'Packs' }).click()
      await expect(page.getByRole('heading', { name: 'Packs', exact: true })).toBeVisible()
      await expect(kept.getByRole('listitem')).toContainText(['0.2.0', '1.0.0'])
      await expect(more.getByRole('listitem')).toHaveCount(1)
      await fits_page(ipad)
      await shot(ipad, '4-packs-page-phone')
      const row_packs = async () => {
        await page.getByRole('button', { name: 'Home' }).click()
        const row = ipad.locator('.rail__row').getByRole('link', { name: /Posters/ })
        await row.click({ button: 'right' })
        await ipad.getByRole('menuitem', { name: 'Packs' }).click()
      }
      await row_packs()
      await expect(design).toBeChecked()
      await fits(ipad)
      const box = (await sheet.boundingBox())!
      expect(box.x).toBe(0)
      expect(box.width).toBe(phone.width)
      expect(Math.round(box.y + box.height)).toBe(phone.height)
      await shot(ipad, '5-board-packs-phone')

      // The switch takes the pack back from this board; the computer still keeps it.
      await design.click()
      await expect(design).not.toBeChecked()
      await sheet.getByRole('link', { name: 'All packs' }).click()
      await expect(sheet).toHaveCount(0)
      await expect(ipad).toHaveURL(`${origin}/draw?at=packs`)
      await expect(kept.getByRole('listitem')).toContainText(['No board', '1 board'])

      // Remove asks once more, at the pack's own line, then takes it off this computer and
      // from the board that had it: it is among the packs to get again.
      await kept.getByRole('button', { name: 'Remove Ship it' }).click()
      await expect(kept).toContainText('Remove Ship it?')
      await fits_page(ipad)
      await shot(ipad, '6-remove-phone')
      await kept.getByRole('button', { name: 'Remove Ship it from this computer' }).click()
      await expect(kept.getByRole('listitem')).toHaveCount(1)
      await expect(more.getByRole('button', { name: 'Get Ship it' })).toBeVisible()
      await row_packs()
      await expect(sheet.getByRole('switch')).toHaveCount(1)
      await expect(sheet.getByRole('button', { name: 'Get Ship it' })).toBeVisible()
    })
  } finally {
    own.restore()
  }
})

// Packs are behind a flag (src/shared/features.ts). Switched off on the computer, nothing of
// them is left on the iPad or a phone, and nothing else moves; switched on, they are back whole.
test('packs switched off on the computer are nowhere, and switched on are back', async ({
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
      const row = rail.getByRole('link', { name: 'Packs' })
      const looked = () =>
        ipad.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      const answered = (pathname: string) =>
        ipad.evaluate(async (address) => (await fetch(address)).status, pathname)
      await expect(row).toBeVisible()
      expect(await answered('/api/packs')).toBe(200)

      // Off: the page lying open drops the row when it is next looked at, with no reload.
      expect(cli('feature-off', '--name', 'packs')).toMatchObject({ code: 'feature_off' })
      await looked()
      await expect(row).toHaveCount(0)
      await expect(rail.getByRole('link', { name: 'Settings' })).toBeVisible()
      await expect(rail.getByRole('link', { name: 'Home' })).toBeVisible()
      await shot(ipad, '1-off-ipad')

      // A board's menu has its other lines and no Packs; the routes and commands are not there.
      await rail.getByRole('link', { name: /Posters/ }).click({ button: 'right' })
      const lines = ipad.locator('.rail__menu').getByRole('menuitem')
      await expect(lines.first()).toHaveText(/Rename/)
      await expect(ipad.getByRole('menuitem', { name: 'Prompt' })).toBeVisible()
      await expect(ipad.getByRole('menuitem', { name: 'Packs' })).toHaveCount(0)
      await ipad.evaluate(() =>
        Promise.all(document.getAnimations().map((moving) => moving.finished)),
      )
      await shot(ipad, '2-off-menu')
      await ipad.keyboard.press('Escape')
      expect(await answered('/api/packs')).toBe(404)
      expect(cli('pack-list')).toMatchObject({ status: 'failure', code: 'feature_off' })
      expect(cli('feature-list').features).toContainEqual(
        expect.objectContaining({ name: 'packs', on: false }),
      )

      // The address of the Packs page is Home's now, opened afresh or from a saved link.
      await ipad.goto(`${origin}/draw?at=packs`)
      await expect(ipad).toHaveURL(`${origin}/draw`)
      await expect(ipad).toHaveTitle('Home · Board')
      await expect(ipad.getByRole('main', { name: 'Packs' })).toHaveCount(0)

      // On a phone Home keeps Settings at its head and has no Packs beside it.
      await ipad.setViewportSize(phone)
      await ipad.goto(`${origin}/draw`)
      await expect(ipad.getByRole('button', { name: /^Settings/ })).toBeVisible()
      await expect(ipad.getByRole('button', { name: 'Packs' })).toHaveCount(0)
      await fits_page(ipad)
      await shot(ipad, '3-off-phone')

      // On again: the button is back at the next look, and the page behind it answers.
      expect(cli('feature-on', '--name', 'packs')).toMatchObject({ code: 'feature_on' })
      await looked()
      await ipad.getByRole('button', { name: 'Packs' }).click()
      await expect(ipad).toHaveURL(`${origin}/draw?at=packs`)
      const packs = ipad.getByRole('main', { name: 'Packs' })
      const more = packs.getByRole('region', { name: 'More packs' })
      await expect(more.getByRole('listitem')).toHaveCount(3)
      expect(cli('pack-list')).toMatchObject({ status: 'success' })
    })
  } finally {
    own.restore()
  }
})
