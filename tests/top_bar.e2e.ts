// The pen's top left, on the iPad and a phone. A board opens with the row folded into one stone,
// Menu. Pressed, it opens sideways into a strip: Boards, Home, the project's name, which opens
// the project's page, the board's name, and the drawing's pages. A press on the canvas, Escape,
// or going anywhere folds it; the list of boards or the pages opened from it do not. A board in
// no project shows Home then its name. On a phone with the chat open, long names give way, the
// board's first, and nothing in the row runs into anything. The stage keeps its row as it was.
//
// Run: bun run build && bunx playwright test tests/top_bar.e2e.ts

import { expect, test, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { child_start, child_stop } from './board_child'
import { layout_faults, shot_checked } from './layout_faults'
import { strip_menu, strip_open } from './top_strip'
import { chat_open } from './whiteboard_board'

const repo_root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const cli_entry = path.join(repo_root, 'src', 'cli', 'main.ts')
const bun = process.env.BUN ?? 'bun'
const ipad = { width: 1180, height: 820 }
const phone = { width: 390, height: 844 }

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
  data_directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-top-bar-e2e-')))
  ;({ child: server, port } = await child_start(serve, '/api/status'))
})

test.afterEach(async () => {
  try {
    if (server !== null) await child_stop(server)
  } finally {
    fs.rmSync(data_directory, { recursive: true, force: true })
  }
})

async function post(page: Page, pathname: string, data: object): Promise<any> {
  const response = await page.request.post(`http://127.0.0.1:${port}${pathname}`, {
    headers: { 'content-type': 'application/json' },
    data,
  })
  expect(response.ok()).toBe(true)
  return response.json()
}

const made = async (page: Page, name: string): Promise<string> =>
  (await post(page, '/api/projects', { name, parent: null })).project.id
const board = async (page: Page, name: string, project: string | null): Promise<string> =>
  (await post(page, '/api/sessions', { name, project })).session.id

const boards = (page: Page) => page.getByRole('button', { name: 'Boards', exact: true })
const home = (page: Page) => page.locator('.headline').getByRole('link', { name: 'Home' })
const pages = (page: Page) => page.getByRole('button', { name: /^Pages/ })
const canvas = (page: Page) => page.getByRole('region', { name: 'Canvas' })
const box = async (page: Page, selector: string) => (await page.locator(selector).boundingBox())!

async function folded(page: Page) {
  await expect(strip_menu(page)).toBeVisible()
  await expect(boards(page)).toHaveCount(0)
  await expect(home(page)).toHaveCount(0)
  await expect(pages(page)).toHaveCount(0)
}

// A press on the canvas where nothing else stands.
async function canvas_press(page: Page) {
  const at = (await canvas(page).boundingBox())!
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
}

test('the pen folds its top left into Menu, and opens it into a strip', async ({ page }) => {
  await page.setViewportSize(ipad)
  const coffee = await made(page, 'Coffee app')
  const signup = await board(page, 'Sign-up', coffee)
  const loose = await board(page, 'Kitchen', null)

  // Folded on arrival: one stone, and the board's name still the page's heading.
  await page.goto(`http://127.0.0.1:${port}/s/${signup}/draw`)
  await expect(canvas(page)).toBeVisible()
  await folded(page)
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Coffee appSign-up')
  // Round, and the size of the other stones: Chat's beside it.
  const stone = await box(page, '.title')
  expect(stone.width).toBe(stone.height)
  expect(stone.height).toBe((await box(page, '.chat-toggle')).height)
  await shot_checked(page, 'ipad-folded.png')

  // Menu opens the strip, which takes the focus to its first button.
  await strip_menu(page).click()
  await expect(boards(page)).toBeFocused()
  await expect(home(page)).toBeVisible()
  const project = page.getByRole('link', { name: 'Coffee app' })
  await expect(project).toBeVisible()
  await expect(pages(page)).toBeVisible()
  const [b, h, p, s] = [boards(page), home(page), project, pages(page)]
  const xs = await Promise.all([b, h, p, s].map(async (one) => (await one.boundingBox())!.x))
  expect([...xs].sort((one, two) => one - two)).toEqual(xs)
  expect(await layout_faults(page, '.headline')).toEqual([])
  await shot_checked(page, 'ipad-open.png')

  // A press on the canvas folds it.
  await canvas_press(page)
  await folded(page)

  // The pages opened from it, and the list of boards, leave it open; Escape folds it.
  await strip_open(page)
  await pages(page).click()
  await expect(page.getByRole('dialog', { name: 'Pages' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: 'Pages' })).toHaveCount(0)
  await expect(boards(page)).toBeVisible()
  await boards(page).click()
  const list = page.getByRole('complementary', { name: 'Boards' })
  await expect(list).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(list).toBeHidden()
  await expect(boards(page)).toBeFocused()
  await page.keyboard.press('Escape')
  await folded(page)
  await expect(strip_menu(page)).toBeFocused()

  // The project's name opens its page; back on the board, the row is folded again.
  await strip_open(page)
  await project.click()
  await expect(page).toHaveURL(new RegExp(`/draw\\?at=project-${coffee}$`))
  await expect(page.getByRole('heading', { level: 1, name: 'Coffee app' })).toBeVisible()
  await page.goBack()
  await expect(canvas(page)).toBeVisible()
  await folded(page)

  // Home goes Home.
  await strip_open(page)
  await home(page).click()
  await expect(page).toHaveURL(/\/draw$/)
  await expect(page.getByRole('main', { name: 'Home' })).toBeVisible()

  // A board in no project: Home, then its name.
  await page.goto(`http://127.0.0.1:${port}/s/${loose}/draw`)
  await strip_open(page)
  await expect(page.locator('.title__project')).toHaveCount(0)
  await expect(page.locator('.title__name')).toHaveText('Kitchen')
  expect((await box(page, '.title__home')).x).toBeLessThan((await box(page, '.title__name')).x)
})

test('on a phone with the chat open, long names give way and nothing runs into anything', async ({
  browser,
}) => {
  const context = await browser.newContext({ viewport: phone, hasTouch: true })
  const page = await context.newPage()
  const name = 'Onboarding sketches for the second launch of the coffee app'
  const vision = await made(page, 'Product vision and strategy for the quarter')
  const long = await board(page, name, vision)
  await page.goto(`http://127.0.0.1:${port}/s/${long}/draw`)
  await expect(canvas(page)).toBeVisible()
  await folded(page)
  const menu = await box(page, '.title')
  const chat = await box(page, '.chat-toggle__button')
  expect([menu.width, menu.height]).toEqual([chat.width, chat.height])
  await shot_checked(page, 'phone-folded.png')
  await chat_open(page)
  await strip_open(page)

  // The board's name gives way first; the project's stays as far as it fits.
  const shown = await page.locator('.title__project').evaluate((one) => one.clientWidth)
  expect(shown).toBeGreaterThan(80)
  const cut = await page
    .locator('.title__board')
    .evaluate((one) => one.scrollWidth > one.clientWidth)
  expect(cut).toBe(true)

  // The row stays clear of Chat, and nothing in it overlaps or runs out of it.
  const row = await box(page, '.title')
  const slot = await box(page, '.headline__slot')
  const corner = await box(page, '.corner')
  expect(row.x).toBeGreaterThanOrEqual(0)
  expect(row.x + row.width).toBeLessThanOrEqual(slot.x)
  expect(slot.x + slot.width).toBeLessThanOrEqual(corner.x)
  expect(await layout_faults(page, '.headline')).toEqual([])
  await shot_checked(page, 'phone-open-chat.png')
  await context.close()
})

test('the stage keeps its row: the list of boards, and no Menu or Home', async ({ page }) => {
  await page.setViewportSize(ipad)
  const coffee = await made(page, 'Coffee app')
  const signup = await board(page, 'Sign-up', coffee)
  await page.goto(`http://127.0.0.1:${port}/s/${signup}`)
  await expect(boards(page)).toBeVisible()
  await expect(strip_menu(page)).toHaveCount(0)
  await expect(home(page)).toHaveCount(0)
})
