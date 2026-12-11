// To-dos on Home and project pages, at iPad wide, iPad upright, and phone sizes:
// - Off by default: no tabs on Home or Project, /api/todos returns 404, CLI commands refuse.
// - On: agent suggests items (capped at 2 per board), person keeps/skips, adds personal item,
//   checks Home (amalgamated) vs Project (scoped), opens detail side panel / phone sheet,
//   views empty project, and passes layout_faults on every screen.
//
// Run: bun run build && bunx playwright test tests/todos.e2e.ts

import { expect, test, type Page } from '@playwright/test'
import os from 'node:os'
import path from 'node:path'
import { layout_faults } from './layout_faults'
import { board_linked, ipad_landscape, scan } from './whiteboard_board'

test.use({ trace: 'off' })

const ipad_upright = { width: 820, height: 1180 }
const phone = { width: 390, height: 844 }

function network_origin(scanned: URL): string {
  const address = Object.values(os.networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .find((entry) => entry.family === 'IPv4' && !entry.internal)

  if (address === undefined) throw Error('This computer has no address but loopback.')

  return `${scanned.protocol}//${address.address}:${scanned.port}`
}

async function check_shot(page: Page, name: string) {
  await page.evaluate(() =>
    Promise.all(document.getAnimations().map((moving) => moving.finished)),
  )
  const faults = await layout_faults(page)
  expect(faults, name).toEqual([])
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) })
}

test('todos flag off shows nothing; flag on runs full Home, Project, detail, empty, and phone flow', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, stage, cli, session, root }) => {
    const scanned = await scan(stage)
    const origin = network_origin(scanned)

    // Create two projects and move boards cleanly.
    const proj_main = cli('project-create', '--name', 'tldraw-sync')
    const proj_empty = cli('project-create', '--name', 'Rowing')
    const proj_main_id = (proj_main.project as { id: string }).id
    const proj_empty_id = (proj_empty.project as { id: string }).id
    cli('session-rename', '--session', session, '--name', 'Mechanics')
    cli('session-move', '--session', session, '--project', proj_main_id)
    const b_empty = cli('session-create', '--name', 'Erg Coaching', '--project', proj_empty_id)
    expect(b_empty.status).toBe('success')

    // Join an agent so we can test bound CLI todo-suggest.
    const binding = path.join(root, 'flint.binding')
    expect(
      cli('whiteboard-join', '--session', session, '--label', 'Flint', '--out', binding).code,
    ).toBe('joined')

    await ipad.setViewportSize(ipad_landscape)
      await ipad.goto(`${origin}/s/${session}/draw${scanned.search}`)
      await ipad.goto(`${origin}/draw`)

      // 1. Flag OFF (default): zero tabs, 404 route, refused CLI commands.
      await expect(ipad.getByRole('tablist')).toHaveCount(0)
      const status_off = await ipad.evaluate(async () => (await fetch('/api/todos')).status)
      expect(status_off).toBe(404)
      expect(cli('todo-list')).toMatchObject({ status: 'failure', code: 'feature_off' })
      expect(
        cli('todo-suggest', '--binding', binding, '--title', 'Flag off'),
      ).toMatchObject({ status: 'failure', code: 'feature_off' })

      // 2. Switch todos flag ON and refresh visibility.
      expect(cli('feature-on', '--name', 'todos')).toMatchObject({ code: 'feature_on' })
      await ipad.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      const tablist = ipad.getByRole('tablist', { name: 'View' })
      await expect(tablist).toBeVisible()

      // Agent suggests 2 items; 3rd hits the per-board cap.
      const today = new Date()
      const tomorrow = new Date(today.getTime() + 24 * 60 * 60_000).toISOString().slice(0, 10)
      const yesterday = new Date(today.getTime() - 24 * 60 * 60_000).toISOString().slice(0, 10)

      expect(
        cli(
          'todo-suggest',
          '--binding',
          binding,
          '--title',
          'Decide on the follow flag',
          '--note',
          'Live follow passed the Mac and iPad journeys on main. Keep it on or drop it.',
          '--due',
          tomorrow,
          '--key',
          'flag:follow',
        ),
      ).toMatchObject({ status: 'success' })

      expect(
        cli(
          'todo-suggest',
          '--binding',
          binding,
          '--title',
          'Choose user data folder for issue 5',
          '--key',
          'issue:5',
        ),
      ).toMatchObject({ status: 'success' })

      expect(
        cli('todo-suggest', '--binding', binding, '--title', 'Third item refused'),
      ).toMatchObject({ status: 'failure', code: 'board_slots_full' })

      // Open To do tab on Home: sees Suggested 2, zero open count on tab yet.
      const todo_tab = tablist.getByRole('tab', { name: /To do/ })
      await todo_tab.click()
      const suggested = ipad.getByRole('region', { name: 'Suggested' })
      await expect(suggested).toBeVisible()
      await expect(suggested.getByText('Decide on the follow flag')).toBeVisible()
      await expect(suggested.getByText('Choose user data folder for issue 5')).toBeVisible()

      // Keep the first suggestion -> moves to confirmed list and tab count becomes 1.
      await suggested.getByRole('button', { name: 'Keep' }).first().click()
      await expect(todo_tab).toHaveText('To do1')

      // Add a personal to-do via + New sheet.
      await tablist.getByRole('button', { name: 'New' }).click()
      const new_sheet = ipad.getByRole('group', { name: 'Add a to do' })
      await expect(new_sheet).toBeVisible()
      await new_sheet.getByLabel('What needs doing').fill('Order birthday cake for Saturday dinner')
      await new_sheet.getByLabel('Due date').fill(yesterday)
      await new_sheet.getByRole('button', { name: 'Add' }).click()
      await expect(todo_tab).toHaveText('To do2')

      // Visual + layout check: Home To do at iPad wide.
      await check_shot(ipad, '1-home-todo-ipad-wide')

      // Open Detail side panel on iPad wide.
      await ipad.getByRole('button', { name: /Decide on the follow flag/ }).click()
      const detail = ipad.getByRole('group', { name: 'Decide on the follow flag' })
      await expect(detail).toBeVisible()
      await expect(detail.getByText(/Live follow passed/)).toBeVisible()
      await check_shot(ipad, '2-detail-ipad-wide')
      await detail.getByRole('button', { name: 'Close' }).click()

      // Visual + layout check: Home To do at iPad upright.
      await ipad.setViewportSize(ipad_upright)
      await check_shot(ipad, '3-home-todo-ipad-upright')

      // Visual + layout check: Home To do at phone size + phone detail sheet.
      await ipad.setViewportSize(phone)
      await expect(ipad.locator('.shell')).toHaveAttribute('data-rail', 'inline')
      await check_shot(ipad, '4-home-todo-phone')
      await ipad.getByRole('button', { name: /Decide on the follow flag/ }).click()
      await expect(detail).toBeVisible()
      await check_shot(ipad, '5-detail-phone')
      await detail.getByRole('button', { name: 'Close' }).click()
      await tablist.getByRole('button', { name: 'New' }).click()
      await expect(new_sheet).toBeVisible()
      await check_shot(ipad, '5b-new-phone')
      await new_sheet.getByRole('button', { name: 'Cancel' }).click()

      // Project page (tldraw-sync): scoped to 1 open item (personal cake is not in tldraw-sync).
      await ipad.setViewportSize(ipad_landscape)
      await expect(ipad.locator('.shell')).toHaveAttribute('data-rail', 'docked')
      await ipad.goto(`${origin}/draw?at=project-${proj_main_id}`)
      const proj_tab = ipad.getByRole('tablist').getByRole('tab', { name: /To do/ })
      await expect(proj_tab).toHaveText('To do1')
      await proj_tab.click()
      await expect(ipad.getByText('Decide on the follow flag')).toBeVisible()
      await expect(ipad.getByText('Order birthday cake for Saturday dinner')).toHaveCount(0)
      await check_shot(ipad, '6-project-todo-ipad-wide')
      await ipad.setViewportSize(phone)
      await expect(ipad.locator('.shell')).toHaveAttribute('data-rail', 'inline')
      await check_shot(ipad, '6b-project-todo-phone')
      await ipad.setViewportSize(ipad_landscape)
      await expect(ipad.locator('.shell')).toHaveAttribute('data-rail', 'docked')

      // Empty project (Rowing): no badge at 0, calm empty state.
      await ipad.goto(`${origin}/draw?at=project-${proj_empty_id}`)
      const empty_tab = ipad.getByRole('tablist').getByRole('tab', { name: 'To do' })
      await empty_tab.click()
      await expect(ipad.getByText('Nothing to do')).toBeVisible()
      await check_shot(ipad, '7-empty-project-ipad-wide')

      // Switch off again -> tabs vanish cleanly on next visibility event.
      expect(cli('feature-off', '--name', 'todos')).toMatchObject({ code: 'feature_off' })
      await ipad.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
      await expect(ipad.getByRole('tablist')).toHaveCount(0)
  })
})
