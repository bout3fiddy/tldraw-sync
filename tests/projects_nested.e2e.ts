// Projects inside projects, on the iPad: work and the rowing club at the top, each with its own
// projects, and the list standing in one of them. Touching a project's name stands the list in
// it, showing only what it holds; the arrow goes up; the device remembers where it stood; and a
// project's own link opens the list standing there. A project is moved into another by hand and
// never into itself, and deleting one hands what it held up a level and deletes no board.
//
// Run: bun run build && npx playwright test tests/projects_nested.e2e.ts

import { expect, test, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { child_start, child_stop } from './board_child'
import { rail_hold, rail_slide } from './rail_slide'
import { rail_new, rail_rest } from './whiteboard_board'
import { shot_checked } from './layout_faults'
import { strip_open } from './top_strip'

const repo_root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const cli_entry = path.join(repo_root, 'src', 'cli', 'main.ts')
const bun = process.env.BUN ?? 'bun'
const ipad = { width: 1194, height: 834 }

let data_directory: string
let port = 0
let server: ReturnType<typeof spawn> | null = null

const serve = (at: number) =>
  spawn(bun, [cli_entry, 'serve', '--port', String(at)], {
    cwd: repo_root,
    env: { ...process.env, BOARD_DATA_DIR: data_directory },
    stdio: ['ignore', 'ignore', 'inherit'],
  })

test.beforeEach(async () => {
  data_directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-nested-e2e-')))
  ;({ child: server, port } = await child_start(serve, '/api/status'))
})

test.afterEach(async () => {
  try {
    if (server !== null) await child_stop(server)
  } finally {
    fs.rmSync(data_directory, { recursive: true, force: true })
  }
})

type Json = Record<string, any>

async function post(page: Page, pathname: string, data: Json): Promise<Json> {
  const response = await page.request.post(`http://127.0.0.1:${port}${pathname}`, {
    headers: { 'content-type': 'application/json' },
    data,
  })
  expect(response.ok()).toBe(true)
  return (await response.json()) as Json
}

const listed = async (page: Page): Promise<Json> =>
  (await page.request.get(`http://127.0.0.1:${port}/api/sessions`)).json()

const rail = (page: Page) => page.getByRole('complementary', { name: 'Boards' })
const heading = (page: Page) => rail(page).getByRole('heading', { level: 2 })

test('projects hold projects, and the list stands in one, remembered and linked', async ({
  page,
  browser,
}) => {
  await page.setViewportSize(ipad)
  const made = async (name: string, parent: string | null = null) =>
    (await post(page, '/api/projects', { name, parent })).project.id as string
  const board = async (name: string, project: string) =>
    (await post(page, '/api/sessions', { name, project })).session.id as string
  const work = await made('Work')
  const rowing = await made('Rowing club')
  const tempo = await made('Tempo', work)
  const crew = await made('Crew lineups', rowing)
  const bridge = await board('FastBridge', tempo)
  const four = await board('Senior four', crew)

  // At the top, a project's projects sit under its heading, and one folded counts its boards.
  await page.goto(`http://127.0.0.1:${port}/s/${bridge}/draw`)
  await strip_open(page)
  await page.getByRole('button', { name: 'Boards', exact: true }).click()
  const list = rail(page)
  const work_region = list.getByRole('region', { name: 'Work' })
  const tempo_region = work_region.getByRole('region', { name: 'Tempo' })
  await expect(tempo_region.getByRole('link', { name: 'FastBridge' })).toBeVisible()
  const rowing_region = list.getByRole('region', { name: 'Rowing club' })
  await expect(rowing_region.getByRole('button', { name: 'Fold Rowing club' })).toHaveAttribute(
    'aria-expanded',
    'false',
  )
  await expect(rowing_region.getByRole('link', { name: /^Rowing club/ })).toContainText('1 board')
  await shot_checked(page, 'nested.png')

  // Touching the name stands the list in the project: only what it holds, named for it.
  await rowing_region.getByRole('link', { name: /^Rowing club/ }).click()
  await expect(heading(page)).toHaveText('Rowing club')
  await expect(list.getByRole('navigation', { name: 'In Rowing club' })).toBeVisible()
  await expect(list.getByRole('region', { name: 'Work' })).toHaveCount(0)
  await expect(list.getByRole('link', { name: 'Senior four' })).toBeVisible()
  await shot_checked(page, 'standing.png')

  // The plus's menu opens between the header and the rows, which stay in the list under it:
  // it once took the list's whole height and pushed every board out.
  await list.getByRole('button', { name: 'New', exact: true }).click()
  await expect(list.getByRole('menu', { name: 'New' })).toBeVisible()
  await rail_rest(list)
  await expect(list.getByRole('link', { name: 'Senior four' })).toBeInViewport({ ratio: 1 })
  await shot_checked(page, 'new-menu.png')
  await page.keyboard.press('Escape')
  await expect(list.getByRole('menu')).toHaveCount(0)

  // A new board and a new project are made where the list stands.
  await rail_new(list, 'New board')
  await expect(page).toHaveTitle('Untitled board · Rowing club · Board')
  const fresh = /\/s\/([0-9a-f]{16})/.exec(page.url())![1]!
  await strip_open(page)
  await page.getByRole('button', { name: 'Boards', exact: true }).click()
  await rail_new(list, 'New project')
  await list.getByRole('textbox', { name: 'Project name' }).fill('Regatta 2027')
  await list.getByRole('textbox', { name: 'Project name' }).press('Enter')
  await expect(list.getByRole('region', { name: 'Regatta 2027' })).toBeVisible()
  const after = await listed(page)
  const regatta = after.projects.find((one: Json) => one.name === 'Regatta 2027')
  expect(regatta.parent).toBe(rowing)
  expect(after.projects.find((one: Json) => one.id === rowing).boards).toEqual([fresh])

  // The device remembers where its list stood: the pen's own address is Home, with the list
  // beside it standing there still, and a board opens from it.
  await page.goto(`http://127.0.0.1:${port}/draw`)
  await expect(page).toHaveTitle('Home · Board')
  await expect(page.getByRole('main', { name: 'Home' })).toBeVisible()
  await expect(heading(page)).toHaveText('Rowing club')
  await list.getByRole('link', { name: 'Untitled board' }).click()
  await expect(page).toHaveTitle('Untitled board · Rowing club · Board')
  await strip_open(page)
  await page.getByRole('button', { name: 'Boards', exact: true }).click()
  await list.getByRole('button', { name: 'Up to all boards' }).click()
  await expect(heading(page)).toHaveText('Boards')
  await expect(list.getByRole('region', { name: 'Work' })).toBeVisible()

  // A project's name is its own link: opened anywhere, the list stands in the project.
  const crew_link = list.getByRole('region', { name: 'Crew lineups' }).getByRole('link').first()
  expect(await crew_link.getAttribute('href')).toBe(`/draw?in=${crew}`)
  const elsewhere = await browser.newContext({ viewport: ipad })
  const linked = await elsewhere.newPage()
  await linked.goto(`http://127.0.0.1:${port}/draw?in=${crew}`)
  await expect(linked).toHaveTitle('Home · Board')
  await expect(heading(linked)).toHaveText('Crew lineups')
  await expect(rail(linked).getByRole('link', { name: 'Senior four' })).toBeVisible()
  await rail(linked).getByRole('button', { name: 'Up to Rowing club' }).click()
  await expect(heading(linked)).toHaveText('Rowing club')

  // The stage shows a board always: at its own address, the first where its list stands.
  await linked.goto(`http://127.0.0.1:${port}/?in=${crew}`)
  await expect(linked).toHaveTitle('Senior four · Crew lineups · Board')
  await elsewhere.close()
  expect(four).toMatch(/^[0-9a-f]{16}$/)

  await move_and_delete(page, { work, rowing, tempo, crew, bridge })
})

// A project is moved by hand, never into itself; deleting one hands up what it held.
async function move_and_delete(page: Page, ids: Record<string, string>) {
  const list = rail(page)
  const head = (id: string) => list.locator(`[data-project="${id}"]`)

  // Work holds no board on screen, so it is folded; unfolded, Tempo is under it. Held by its
  // name and let go where it lifted, it brings its menu, which moves nothing.
  await list.getByRole('button', { name: 'Fold Work' }).click()
  const tempo_name = head(ids.tempo!).locator('.rail__project-open')
  await rail_hold(page, tempo_name)
  await expect(list.getByRole('menuitem')).toHaveText(['Rename', 'Delete project'])
  await page.keyboard.press('Escape')
  await expect(tempo_name).toBeFocused()

  // Held by its name and slid up onto Rowing club's, newer and so above Work, it goes in at the
  // top, with its board, and brings no menu.
  await rail_slide(page, tempo_name, -1, head(ids.rowing!).and(list.locator('[data-target]')))
  await expect(list.getByRole('menu')).toHaveCount(0)
  await shot_checked(page, 'move.png')
  await expect
    .poll(async () => (await listed(page)).projects.find((one: Json) => one.id === ids.tempo).parent)
    .toBe(ids.rowing)
  const rowing = (await listed(page)).projects.filter((one: Json) => one.parent === ids.rowing)
  expect(rowing[0].id).toBe(ids.tempo)

  // Rowing club now holds Crew lineups, Regatta and Tempo; deleting it sets them at the top.
  await head(ids.rowing!).locator('.rail__project-open').press('Shift+F10')
  await list.getByRole('menuitem', { name: 'Delete project' }).click()
  const dialog = page.getByRole('dialog', { name: 'Delete the project “Rowing club”?' })
  await expect(dialog).toContainText('its projects go to the top')
  await dialog.getByRole('button', { name: 'Delete project' }).click()
  await expect(list.getByRole('region', { name: 'Rowing club' })).toHaveCount(0)
  const after = await listed(page)
  expect(after.projects.every((one: Json) => one.parent === undefined)).toBe(true)
  expect(after.projects.find((one: Json) => one.id === ids.tempo).boards).toEqual([ids.bridge])
  expect(after.sessions).toHaveLength(4)
}

// The name of the project the list stands in is one line beside the arrow, as the person asked
// when "Interview Study" broke onto two: it takes the arrow's spare room, and a longer name ends
// in an ellipsis rather than growing the header.
test('the list stands under one line of name, whole or cut short', async ({ page }) => {
  await page.setViewportSize({ width: 834, height: 1194 })
  const named = async (name: string) =>
    (await post(page, '/api/projects', { name })).project.id as string

  for (const [name, whole] of [
    ['Interview Study', true],
    ['The rowing club’s winter training camp in Portugal', false],
  ] as const) {
    await page.goto(`http://127.0.0.1:${port}/s/default/draw?in=${await named(name)}`)
    await strip_open(page)
    await page.getByRole('button', { name: 'Boards', exact: true }).click()
    await expect(heading(page)).toHaveText(name)
    const box = await heading(page).evaluate((h) => ({
      lines: h.getBoundingClientRect().height / parseFloat(getComputedStyle(h).lineHeight || '0'),
      height: h.getBoundingClientRect().height,
      size: parseFloat(getComputedStyle(h).fontSize),
      cut: h.scrollWidth > h.clientWidth + 1,
    }))
    expect(box.height).toBeLessThan(box.size * 1.6)
    expect(box.cut).toBe(!whole)
    await page.screenshot({
      path: test.info().outputPath(`${whole ? 'whole' : 'cut'}.png`),
      clip: { x: 0, y: 0, width: 300, height: 140 },
    })
  }
})

// On 2026-12-10 the person opened the project at the foot of a long list, and its boards opened
// below the edge: they scrolled for them, and now and then folded it again by mistake.
test('a project opened at the foot of the list brings its boards into sight', async ({ page }) => {
  await page.setViewportSize(ipad)
  const made = async (name: string) =>
    (await post(page, '/api/projects', { name, parent: null })).project.id as string
  const board = async (name: string, project: string) =>
    (await post(page, '/api/sessions', { name, project })).session.id as string
  // A project made later is listed higher: Branding goes in first to stand lowest.
  const branding = await made('Branding')

  for (const name of ['Logo', 'Promo', 'Landing page']) await board(name, branding)

  // Bounded: enough folded projects above it to fill the list on an iPad and more.
  for (let n = 2; n <= 16; n++) await board(`Board ${n}`, await made(`Project ${n}`))

  const first = await board('Sketches', await made('Project 1'))
  await page.goto(`http://127.0.0.1:${port}/s/${first}/draw`)
  await strip_open(page)
  await page.getByRole('button', { name: 'Boards', exact: true }).click()
  const list = rail(page)
  await rail_rest(list)
  const region = list.getByRole('region', { name: 'Branding' })
  const fold = region.getByRole('button', { name: 'Fold Branding' })
  await expect(fold).toHaveAttribute('aria-expanded', 'false')

  // Scrolled down to it, its name lies on the list's foot, as on the person's iPad.
  await region.evaluate((section) => section.scrollIntoView({ block: 'end' }))
  await expect(fold).toBeInViewport({ ratio: 1 })

  await fold.click()
  await rail_rest(list)
  await expect(region.getByRole('link', { name: 'Landing page' })).toBeInViewport({ ratio: 1 })
  await expect(fold).toBeInViewport({ ratio: 1 })
  await expect(fold).toHaveAttribute('aria-expanded', 'true')
  await shot_checked(page, 'foot-opened.png')
})
