// Several boards in real browsers against the real board: the default board drawn as before,
// new boards made and switched from the side rail on the iPad, two boards presented at once in
// two Mac tabs and fetched with --session, two more linked as an agent's host links them, a
// scene published to each with its own credentials and refused with the other's, a rename
// that beats the agent's title, a restart, and the default board at its old addresses
// afterwards.
//
// Run: bun run build && npx playwright test tests/sessions.e2e.ts

import { expect, test, type Page } from '@playwright/test'
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { whiteboard_protocol } from '../src/shared/whiteboard'
import { child_ready, child_start, child_stop, contexts_close } from './board_child'
import { pen_take, rail_new, scan } from './whiteboard_board'
import { marker_write } from './native_marker'
import { rail_hold, rail_slide } from './rail_slide'
import { shot_checked } from './layout_faults'
import { strip_open } from './top_strip'

const repo_root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const cli_entry = path.join(repo_root, 'src', 'cli', 'main.ts')
const bun = process.env.BUN ?? 'bun'
const protocol = String(whiteboard_protocol)

// Every journey owns its daemon, output paths and browser opener, never a live board.
let data_directory: string
let out_directory: string
let tools_directory: string
let private_directory: string
const headers = { 'content-type': 'application/json' }

let port = 0
let server: ChildProcess | null = null

type CliResult = { exit_code: number; json: Record<string, unknown> }

function cli(...args: string[]): CliResult {
  const result = spawnSync(bun, [cli_entry, ...args, '--json'], {
    cwd: repo_root,
    env: {
      ...process.env,
      BOARD_DATA_DIR: data_directory,
      TMPDIR: out_directory,
      PATH: `${tools_directory}:${process.env.PATH}`,
    },
    encoding: 'utf8',
    timeout: 60_000,
  })
  const json = JSON.parse(result.stdout) as Record<string, unknown>
  return { exit_code: result.status ?? -1, json }
}

const serve = (at: number) =>
  spawn(bun, [cli_entry, 'serve', '--port', String(at)], {
    cwd: repo_root,
    env: { ...process.env, BOARD_DATA_DIR: data_directory },
    stdio: ['ignore', 'ignore', 'inherit'],
  })

// Pages are open on the board's port, so it comes back on the one it had.
async function server_restart(): Promise<void> {
  await server_stop()
  server = serve(port)
  expect(await child_ready(server, `http://127.0.0.1:${port}/api/status`)).toBe(true)
}

async function server_stop(): Promise<void> {
  const child = server
  server = null

  if (child === null) return

  const stop = await child_stop(child)
  console.log(`board stop: ${stop.outcome} after ${stop.elapsed_ms}ms`)
}

async function status(session = 'default'): Promise<Record<string, unknown>> {
  const response = await fetch(`http://127.0.0.1:${port}/api/status?session=${session}`)
  return (await response.json()) as Record<string, unknown>
}

// A stroke drawn with the mouse, which tldraw treats as a pen when the page has no touch.
async function stroke(page: Page, offset_px: number): Promise<void> {
  await expect(page.getByRole('region', { name: 'Canvas' })).toBeVisible()
  const box = await page.locator('section[aria-label="Canvas"]').boundingBox()
  expect(box).not.toBeNull()
  const x = box!.x + box!.width * 0.45 + offset_px
  const y = box!.y + box!.height * 0.5
  await page.mouse.move(x, y)
  await page.mouse.down()

  for (let step = 1; step <= 12; step += 1) {
    await page.mouse.move(x + step * 8, y + Math.sin(step) * 20, { steps: 2 })
  }

  await page.mouse.up()
}

const rail = (page: Page) => page.getByRole('complementary', { name: 'Boards' })
const rail_open = async (page: Page) => {
  await strip_open(page)
  await page.getByRole('button', { name: 'Boards', exact: true }).click()
  await expect(rail(page)).toBeVisible()
}
const board_link = (page: Page, name: RegExp) => rail(page).getByRole('link', { name })
const board_id_of = (page: Page) => /\/s\/([0-9a-f]{16})/.exec(page.url())?.[1] ?? ''

// Words in the agent's print on a linked board: in the picture the canvas shows, never the
// hidden editor the print is drawn from.
const shape_text = (page: Page, text: string) =>
  page.getByRole('region', { name: 'Canvas' }).locator('.tl-shape').getByText(text, { exact: true })

type Host = {
  session: string
  binding: string
  bound: (action: string, ...args: string[]) => CliResult
}

// A board linked as an agent's host links it: one board for each owner, and a private file
// with its credentials. Only a linked board has an Agent canvas an agent can publish to.
function host_link(owner: string): Host {
  const binding = path.join(private_directory, `${owner}.json`)
  const link = () =>
    cli('whiteboard-link', '--protocol', protocol, '--owner', owner, '--out', binding)
  const linked = link()
  expect(linked.json).toMatchObject({ status: 'success', code: 'linked' })
  const session = String(linked.json.session)

  // Linking again with the same owner and file is the same board, not another.
  expect(link().json).toMatchObject({ code: 'linked', session })
  expect(fs.statSync(binding).mode & 0o777).toBe(0o600)
  const bound = (action: string, ...args: string[]) =>
    cli(`whiteboard-${action}`, '--binding', binding, ...args)
  return { session, binding, bound }
}

test.beforeEach(async () => {
  data_directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'board-sessions-e2e-')))
  out_directory = path.join(data_directory, 'out')
  tools_directory = path.join(data_directory, 'tools')
  private_directory = path.join(data_directory, 'private')
  fs.mkdirSync(out_directory)
  fs.mkdirSync(tools_directory)

  for (const opener of ['open', 'xdg-open']) {
    fs.writeFileSync(path.join(tools_directory, opener), '#!/bin/sh\nexit 0\n', { mode: 0o700 })
  }

  ;({ child: server, port } = await child_start(serve, '/api/status'))
})

test.afterEach(async () => {
  try {
    await server_stop()
  } finally {
    fs.rmSync(data_directory, { recursive: true, force: true })
  }
})

test('boards: make, switch, present two at once, publish to each, rename, restart', async ({
  browser,
}) => {
  const contexts = [
    await browser.newContext({ viewport: { width: 1280, height: 800 } }),
    await browser.newContext({ viewport: { width: 1180, height: 820 } }),
  ]

  try {
    const ipad = await contexts[1]!.newPage()
    const [one, two] = await boards_make_and_switch(ipad)
    const stages = [await contexts[0]!.newPage(), await contexts[0]!.newPage()] as const
    await boards_present_and_fetch(stages, one, two)
    const hosts = [host_link('sessions-payments'), host_link('sessions-mine')] as const
    expect(new Set(['default', one, two, hosts[0].session, hosts[1].session]).size).toBe(5)

    for (const [index, host] of hosts.entries()) {
      await stages[index]!.goto(`http://127.0.0.1:${port}/s/${host.session}`)
    }

    const [first, second] = hosts
    const auth = JSON.parse(fs.readFileSync(second.binding, 'utf8'))
    const edit_url = `http://127.0.0.1:${port}/api/whiteboard/native/edit?session=${first.session}`
    const refused = await fetch(edit_url, {
      method: 'POST',
      headers: {
        ...headers,
        'x-board-owner': 'sessions-payments',
        authorization: `Bearer ${auth.token}`,
      },
      body: '{}',
    })
    expect(refused.status).toBe(403)
    expect((await status(first.session)).shapes_count).toBe(0)
    const marker = marker_write(
      private_directory,
      (action, ...args) => first.bound(action, ...args).json,
      'Payments client',
      100,
    )
    await expect(shape_text(stages[0], 'Payments client')).toBeVisible()
    await expect(shape_text(stages[1], 'Payments client')).toHaveCount(0)
    expect(await status(second.session)).toMatchObject({ shapes_count: 0 })
    const other = second.bound('scene')
    const scene = JSON.parse(fs.readFileSync(String(other.json.scene_path), 'utf8'))
    expect(scene.hashes[marker]).toBeUndefined()
    expect(cli('session-rename', '--session', first.session, '--name', 'Payments').exit_code).toBe(
      0,
    )
    await rename_beats_title(ipad, hosts[1])
    await restart_and_default(ipad, stages, [one, two], hosts)
  } finally {
    console.log(`contexts closed after ${await contexts_close(contexts)}ms`)
  }
})

test('row actions preserve native links, confirm the exact target and isolate other pages', async ({
  page,
  context,
}) => {
  const origin = `http://127.0.0.1:${port}`
  const create = async (name: string) => {
    const response = await page.request.post(`${origin}/api/sessions`, { headers, data: { name } })
    expect(response.ok()).toBe(true)
    return String((await response.json()).session.id)
  }
  const first = await create('Current sketch')
  const second = await create('Review sketch')
  const peer = await context.newPage()
  await peer.goto(`${origin}/s/${second}`)
  await expect(peer).toHaveTitle('Review sketch · Board')
  await page.goto(`${origin}/s/${first}/draw`)
  await rail_open(page)
  const list = rail(page)
  await rename_inactive(page, peer)
  const row = (name: string) => list.getByRole('link', { name })
  await expect(page).toHaveURL(`${origin}/s/${first}/draw`)
  await row('Revised sketch').click({ button: 'right' })
  await list.getByRole('menuitem', { name: 'Delete' }).click()
  const confirm = page.getByRole('dialog', { name: 'Delete “Revised sketch”?' })
  await expect(confirm.getByText(/cannot be undone/)).toBeVisible()
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await confirm.getByRole('button', { name: 'Cancel' }).click()
  await expect(row('Revised sketch')).toBeFocused()
  expect(await status(second)).toMatchObject({ session_name: 'Revised sketch' })
  expect(await status(first)).toMatchObject({ session_name: 'Current sketch' })

  await row('Revised sketch').click({ button: 'right' })
  await list.getByRole('menuitem', { name: 'Delete' }).click()
  const rename = await peer.request.post(`${origin}/api/sessions/rename`, {
    headers,
    data: { session: second, name: 'Final review' },
  })
  expect(rename.ok()).toBe(true)
  await confirm.getByRole('button', { name: 'Delete board' }).click()
  await expect(list.getByText(/Not deleted/)).toBeVisible()
  await page.screenshot({ path: test.info().outputPath('rail-not-deleted.png') })
  expect(await status(second)).toMatchObject({ session_name: 'Final review' })
  await row('Final review').click({ button: 'right' })
  await list.getByRole('menuitem', { name: 'Delete' }).click()
  await page
    .getByRole('dialog', { name: 'Delete “Final review”?' })
    .getByRole('button', { name: 'Delete board' })
    .click()
  await expect(row('Final review')).toHaveCount(0)
  await expect(list.getByRole('link', { name: 'Current sketch' })).toHaveAttribute(
    'aria-current',
    'page',
  )
  await peer.bringToFront()
  await expect(peer).toHaveURL(`${origin}/`)
  await page.bringToFront()
  await delete_current(page, origin)

  for (const id of [first, second]) {
    expect((await page.request.get(`${origin}/api/status?session=${id}`)).status()).toBe(404)
    expect(fs.existsSync(path.join(data_directory, 'sessions', id))).toBe(false)
  }
})

test('a project heads its boards in the rail, files and frees them, and deletes none', async ({
  page,
}) => {
  const origin = `http://127.0.0.1:${port}`
  const made = await page.request.post(`${origin}/api/sessions`, {
    headers,
    data: { name: 'Loose sketch' },
  })
  const loose = String((await made.json()).session.id)
  await page.goto(`${origin}/s/${loose}/draw`)
  await rail_open(page)
  const list = rail(page)
  await rail_new(list, 'New project')
  const field = list.getByRole('textbox', { name: 'Project name' })
  await field.fill('Tempo')
  await field.press('Enter')
  const tempo = list.getByRole('region', { name: 'Tempo' })
  const fold = tempo.getByRole('button', { name: 'Fold Tempo' })
  const boards_in = (region: typeof tempo) => region.getByRole('list').getByRole('link')
  await expect(fold).toHaveAttribute('aria-expanded', 'true')

  // A board made under the heading is filed there, and its title says so.
  await tempo.getByRole('button', { name: 'New board in Tempo' }).click()
  await expect(page).toHaveTitle('Untitled board · Tempo · Board')
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Tempo')
  const inside = board_id_of(page)
  await rail_open(page)
  await expect(boards_in(tempo)).toHaveCount(1)

  // Filing a board changes where it is listed and nothing else; the list stays open. Held and
  // slid onto a project's name, the name takes the moss, and let go there, the board goes in.
  const head = (name: string) => list.getByRole('region', { name }).locator('[data-project]')
  const sketch = list.getByRole('link', { name: 'Loose sketch' })
  const tempo_target = head('Tempo').and(list.locator('[data-target]'))
  expect(await rail_slide(page, sketch, -1, tempo_target)).toBe(true)
  await expect(tempo.getByRole('link', { name: 'Loose sketch' })).toBeVisible()
  await expect(boards_in(tempo).first()).toContainText('Loose sketch')
  await expect(list.getByRole('heading', { name: 'In no project' })).toBeVisible()
  await shot_checked(page, 'rail-project.png')
  await rearrange(page, origin, [loose, inside])

  // The caret only folds its boards away: it is not a board and opens nothing.
  await fold.click()
  await expect(fold).toHaveAttribute('aria-expanded', 'false')
  await expect(boards_in(tempo)).toHaveCount(0)
  await expect(page).toHaveURL(`${origin}/s/${inside}/draw`)
  await fold.click()

  await page.reload()
  await rail_open(page)
  await expect(boards_in(tempo)).toHaveCount(2)
  // Held and let go where it lifted, a board brings its menu, which files nothing: a board is
  // moved by hand.
  await rail_hold(page, list.getByRole('link', { name: 'Loose sketch' }))
  await shot_checked(page, 'rail-menu.png')
  await expect(list.getByRole('menuitem')).toHaveText(['Rename', 'Prompt', 'Packs', 'Delete'])
  await page.keyboard.press('Escape')

  // Slid down past its project's boards, it latches among the boards in none; the rows jump
  // rather than glide where the reader asks for stillness.
  const loose_held = list.locator('.rail__list[data-headed="true"] > [data-held]')
  await page.emulateMedia({ reducedMotion: 'reduce' })
  const sketch_loose = list.getByRole('link', { name: 'Loose sketch' })
  expect(await rail_slide(page, sketch_loose, 1, loose_held)).toBe(false)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(boards_in(tempo)).toHaveCount(1)

  // Deleting the project leaves every board in the list, at its own address.
  await head('Tempo').locator('.rail__project-open').click({ button: 'right' })
  await list.getByRole('menuitem', { name: 'Delete project' }).click()
  await page
    .getByRole('dialog', { name: 'Delete the project “Tempo”?' })
    .getByRole('button', { name: 'Delete project' })
    .click()
  await expect(tempo).toHaveCount(0)
  await expect(list.locator('.rail__link')).toHaveCount(3)
  await expect(page).toHaveURL(`${origin}/s/${inside}/draw`)
  const listed = await (await page.request.get(`${origin}/api/sessions`)).json()
  expect(listed.projects).toEqual([])
  expect(listed.sessions.map((s: { id: string }) => s.id)).toEqual(['default', loose, inside])
})

// A board held and dragged down its project's list changes places, on the page and on the
// board; a press let go at once, or dragged without holding, is a click or a scroll as before.
async function rearrange(page: Page, origin: string, [first, second]: [string, string]) {
  const tempo = rail(page).getByRole('region', { name: 'Tempo' })
  const links = tempo.getByRole('list').getByRole('link')
  const boards = async () =>
    (await (await page.request.get(`${origin}/api/sessions`)).json()).projects[0].boards
  const from = (await links.nth(0).boundingBox())!
  const to = (await links.nth(1).boundingBox())!
  const x = from.x + 40
  expect(await boards()).toEqual([first, second])

  // Dragged at once, without a hold: nothing is lifted and nothing moves.
  await page.mouse.move(x, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(x, to.y + to.height - 4, { steps: 4 })
  await expect(tempo.locator('[data-held]')).toHaveCount(0)
  await page.mouse.up()
  expect(await boards()).toEqual([first, second])

  await page.mouse.move(x, from.y + from.height / 2)
  await page.mouse.down()
  await expect(tempo.locator('[data-held]')).toHaveCount(1)
  await page.mouse.move(x, to.y + to.height - 4, { steps: 6 })
  await expect(links.nth(1)).toContainText('Loose sketch')
  await shot_checked(page, 'rail-held.png')
  await page.mouse.up()
  await expect(tempo.locator('[data-held]')).toHaveCount(0)
  await expect.poll(boards).toEqual([second, first])

  // Letting go chose no board, and the keyboard moves one the same way.
  await expect(page).toHaveURL(`${origin}/s/${second}/draw`)
  await links.nth(1).focus()
  await page.keyboard.press('Alt+ArrowUp')
  await expect(links.nth(0)).toContainText('Loose sketch')
  await expect(links.nth(0)).toBeFocused()
  await expect.poll(boards).toEqual([first, second])
}

async function rename_inactive(page: Page, peer: Page) {
  const list = rail(page)
  const link = list.getByRole('link', { name: 'Review sketch' })
  const rename = list.getByRole('menuitem', { name: 'Rename' })

  // A right-click brings the row's menu in place of the browser's, at its first item, and
  // Escape gives the focus back to the row.
  await expect(list.getByRole('menu')).toHaveCount(0)
  const opened = await link.evaluate((a) =>
    a.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 })),
  )
  expect(opened).toBe(false)
  await expect(rename).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(link).toBeFocused()
  await link.click({ button: 'right' })
  await expect(rename).toBeFocused()
  await page.keyboard.press('Escape')

  // From the keys, Shift+F10 on the row; for a screen reader, a button no one else sees.
  await link.press('Shift+F10')
  await expect(rename).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(link).toBeFocused()
  const options = list.getByRole('button', { name: 'Actions for Review sketch' })
  expect((await options.boundingBox())!.width).toBeLessThanOrEqual(1)
  await options.press('Enter')
  await rename.click()
  const field = list.getByRole('textbox', { name: 'Board name' })
  await field.fill('Revised sketch')
  await field.press('Enter')
  await peer.bringToFront()
  await expect(peer).toHaveTitle('Revised sketch · Board')
  await page.bringToFront()
}

async function delete_current(page: Page, origin: string) {
  const list = rail(page)
  await list.getByRole('link', { name: 'Current sketch' }).press('ContextMenu')
  await list.getByRole('menuitem', { name: 'Delete' }).click()
  await page
    .getByRole('dialog', { name: 'Delete “Current sketch”?' })
    .getByRole('button', { name: 'Delete board' })
    .click()

  // The pen's own address is Home, which opens no other board in the deleted one's place.
  await expect(page).toHaveURL(`${origin}/draw`)
  await expect(page.getByRole('main', { name: 'Home' })).toBeVisible()
  await expect(page.locator('.tl-canvas')).toHaveCount(0)
  await expect(list.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page')
  await expect(list.locator('a[href="/s/default/draw"]')).not.toHaveAttribute('aria-current')
}

test('an unlinked board QR retries on request and stays closed when the pen leaves', async ({
  page: stage,
  context,
}) => {
  const origin = `http://127.0.0.1:${port}`
  await stage.goto(origin)
  await expect(stage.locator('.surface .tl-canvas')).toBeVisible()
  const pair = stage.getByRole('button', { name: 'Open on a phone or tablet' })
  const qr = stage.locator('.guide__code, .guide__address')
  await expect(qr).toHaveCount(0)
  await stage.route('**/api/pairing?*', (route) => route.fulfill({ status: 503 }), { times: 1 })
  await pair.click()
  await expect(stage.getByText('Could not load the code. Close and reopen to retry.')).toBeVisible()
  await pair.click()
  await expect(pair).toHaveAttribute('aria-expanded', 'false')
  const address = await scan(stage)
  expect(address.pathname).toBe('/draw')
  expect(address.hash.length).toBe(0)
  const pen = await context.newPage()
  await pen.goto(`${origin}/s/default/draw`)
  await pen_take(pen)
  await stroke(pen, 0)
  await expect.poll(async () => (await status()).shapes_count).toBe(1)
  await expect(stage.locator('.surface .tl-shape')).toHaveCount(1)
  await pen.close()
  await expect.poll(async () => (await status()).pen_connected).toBe(false)
  await expect(pair).toHaveAttribute('aria-expanded', 'false')
  await expect(qr).toHaveCount(0)
})

test('both role homes follow deletion through an empty list and a new first board', async ({
  page: ipad,
  context,
}) => {
  const origin = `http://127.0.0.1:${port}`
  const stage = await context.newPage()
  await stage.goto(origin)
  await expect(stage).toHaveTitle('Untitled board · Board')
  await ipad.setViewportSize({ width: 1024, height: 768 })
  await ipad.goto(`${origin}/s/default/draw`)
  const creation = await ipad.request.post(`${origin}/api/sessions`, {
    headers,
    data: { name: 'Second' },
  })
  expect(creation.ok()).toBe(true)
  const second = (await creation.json()).session.id
  const remove = async (name: string) => {
    await rail(ipad).getByRole('link', { name }).click({ button: 'right' })
    await rail(ipad).getByRole('menuitem', { name: 'Delete' }).click()
    await ipad.getByRole('dialog').getByRole('button', { name: 'Delete board' }).click()
  }
  await rail_open(ipad)
  await rail(ipad).getByRole('link', { name: 'Second' }).click()
  await expect(ipad).toHaveURL(`${origin}/s/${second}/draw`)
  await ipad.goBack()
  await expect(ipad).toHaveTitle('Untitled board · Board')
  await rail_open(ipad)
  await remove('Untitled board')

  // The pen's home is Home, with the list beside it; the stage's is the first board left.
  await expect(ipad).toHaveURL(`${origin}/draw`)
  await expect(ipad).toHaveTitle('Home · Board')
  await expect(ipad.getByRole('main', { name: 'Home' })).toBeVisible()
  await stage.bringToFront()
  await expect(stage).toHaveTitle('Second · Board')
  await ipad.bringToFront()
  await remove('Second')
  const new_board = (page: Page) => rail(page).getByRole('button', { name: 'New board' })
  await expect(new_board(ipad)).toBeFocused()
  await ipad.goForward()
  await expect(ipad).toHaveURL(`${origin}/s/${second}/draw`)
  await expect(ipad.getByText(/There is no such board/)).toBeVisible()
  await ipad.goBack()
  await expect(ipad).toHaveURL(`${origin}/draw`)
  await stage.bringToFront()
  await expect(new_board(stage)).toBeVisible()
  await stage.reload()
  await expect(stage.getByText('No boards yet.')).toBeVisible()
  await ipad.bringToFront()
  await new_board(ipad).click()
  await expect(ipad).toHaveURL(/\/s\/[0-9a-f]{16}\/draw$/)
  const first = board_id_of(ipad)
  expect(first).not.toBe(second)
  await ipad.goBack()
  await expect(ipad).toHaveURL(`${origin}/draw`)
  await expect(ipad).toHaveTitle('Home · Board')
  await expect(rail(ipad).getByRole('link', { name: 'Untitled board' })).toBeVisible()
  await stage.bringToFront()
  await expect(stage).toHaveTitle('Untitled board · Board')
  expect(await status(first)).toMatchObject({ shapes_count: 0, session: first })
  await ipad.goto(`${origin}/s/default/draw`)
  await expect(ipad.getByText(/There is no such board/)).toBeVisible()
})

// The default board first, at its own address; then two new boards from the rail and the CLI.
async function boards_make_and_switch(ipad: Page): Promise<[string, string]> {
  const origin = `http://127.0.0.1:${port}`
  await ipad.goto(`${origin}/s/default/draw`)
  await pen_take(ipad)
  await stroke(ipad, 0)
  await expect.poll(async () => (await status()).shapes_count).toBe(1)

  // The rail is a drawer on the iPad: it opens over the canvas, and Escape gives it back.
  await rail_open(ipad)
  await expect(board_link(ipad, /Untitled board/)).toHaveAttribute('aria-current', 'page')
  await ipad.keyboard.press('Escape')
  await expect(rail(ipad)).toBeHidden()
  await expect(ipad.getByRole('button', { name: 'Boards', exact: true })).toBeFocused()

  await rail_open(ipad)
  await rail_new(rail(ipad), 'New board')
  await expect(ipad).toHaveURL(/\/s\/[0-9a-f]{16}\/draw$/)
  await expect(rail(ipad)).toBeHidden()
  const one = board_id_of(ipad)
  await pen_take(ipad)
  await stroke(ipad, 0)
  await expect.poll(async () => (await status(one)).shapes_count).toBe(1)
  expect(await status()).toMatchObject({ shapes_count: 1 })

  // A board made by the agent shows up in the rail without a reload.
  const made = cli('session-create')
  expect(made.json).toMatchObject({ code: 'session_created' })
  const two = String((made.json.session as { id: string }).id)
  await rail_open(ipad)
  await expect(rail(ipad).locator('.rail__link')).toHaveCount(3)
  await rail(ipad).locator(`a[href="/s/${two}/draw"]`).click()
  await expect(ipad).toHaveURL(new RegExp(`/s/${two}/draw$`))
  await pen_take(ipad)
  await stroke(ipad, -40)
  await stroke(ipad, 40)
  await expect.poll(async () => (await status(two)).shapes_count).toBe(2)
  expect(await status(one)).toMatchObject({ shapes_count: 1 })

  // Back goes to the board before, as it would between pages.
  await ipad.goBack()
  await expect(ipad).toHaveURL(new RegExp(`/s/${one}/draw$`))
  await expect(ipad.getByRole('region', { name: 'Canvas' })).toBeVisible()
  await ipad.goForward()
  await expect(ipad).toHaveURL(new RegExp(`/s/${two}/draw$`))
  return [one, two]
}

// Two Mac tabs present two boards at once; each is fetched by its own id.
async function boards_present_and_fetch(
  stages: readonly [Page, Page],
  one: string,
  two: string,
): Promise<void> {
  const origin = `http://127.0.0.1:${port}`
  await stages[0].goto(`${origin}/s/${one}`)
  await stages[1].goto(`${origin}/s/${two}`)
  await expect.poll(async () => (await status(one)).stage_connected).toBe(true)
  await expect.poll(async () => (await status(two)).stage_connected).toBe(true)
  await expect(stages[0].locator('section[aria-label="Canvas"] .tl-shape')).toHaveCount(1)
  await expect(stages[1].locator('section[aria-label="Canvas"] .tl-shape')).toHaveCount(2)

  // Each board's image is its own, saved where the other's is not.
  const fetched_one = cli('fetch', '--session', one, '--no-open')
  const fetched_two = cli('fetch', '--session', two, '--no-open')
  const hash_one = (await status(one)).document_hash
  const hash_two = (await status(two)).document_hash
  expect(hash_one).not.toBe(hash_two)
  expect(fetched_one.json).toMatchObject({ session: one, document_hash: hash_one })
  expect(fetched_two.json).toMatchObject({ session: two, document_hash: hash_two })
  expect(fetched_one.json.path).not.toBe(fetched_two.json.path)

  expect(cli('whiteboard-scene', '--session', one).json).toMatchObject({ code: 'usage_error' })
  expect(await status(one)).toMatchObject({ agent_revision: 0 })
}

// The agent snapshots an unnamed board; the person names it before the agent publishes.
async function rename_beats_title(ipad: Page, host: Host): Promise<void> {
  const two = host.session
  const snapshot = host.bound('scene')
  expect(snapshot.json).toMatchObject({ session: two, code: 'scene_read' })

  await rail_open(ipad)
  await expect(board_link(ipad, /Payments/)).toBeVisible()
  await rail(ipad).locator(`a[href="/s/${two}/draw"]`).click()
  await expect(ipad).toHaveURL(new RegExp(`/s/${two}/draw$`))
  await expect(ipad.getByRole('region', { name: 'Canvas' })).toBeVisible()
  await expect(rail(ipad)).toBeHidden()
  await rail_open(ipad)
  const active = rail(ipad).locator('li', { has: ipad.locator('[aria-current="page"]') })
  await active.getByRole('link').click({ button: 'right' })
  await active.getByRole('menuitem', { name: 'Rename' }).click()
  const field = rail(ipad).getByRole('textbox', { name: 'Board name' })
  await field.fill('Mine')
  await field.press('Enter')
  await expect(board_link(ipad, /Mine/)).toHaveAttribute('aria-current', 'page')
  await expect.poll(async () => (await status(two)).session_name).toBe('Mine')

  marker_write(
    private_directory,
    (action, ...args) => host.bound(action, ...args).json,
    'Second board',
    300,
  )
  expect(await status(two)).toMatchObject({ session_name: 'Mine', shapes_count: 1 })
  await rail(ipad).getByRole('button', { name: 'Close the list of boards' }).click()
  await expect(rail(ipad)).toBeHidden()
}

// Everything comes back after a restart, and the default board is where it always was.
async function restart_and_default(
  ipad: Page,
  stages: readonly [Page, Page],
  drawn: readonly [string, string],
  hosts: readonly [Host, Host],
): Promise<void> {
  const [one, two] = drawn
  const [first, second] = hosts
  await server_restart()
  await ipad.reload()
  await stages[0].goto(`http://127.0.0.1:${port}/s/${first.session}`)
  await expect(ipad).toHaveURL(new RegExp(`/s/${second.session}/draw$`))
  await expect(ipad.getByRole('region', { name: 'Canvas' })).toBeVisible()
  expect(await status(one)).toMatchObject({ shapes_count: 1, agent_revision: 0 })
  expect(await status(two)).toMatchObject({ shapes_count: 2, agent_revision: 0 })
  expect(await status(first.session)).toMatchObject({
    session_name: 'Payments',
    shapes_count: 1,
  })
  expect(await status(second.session)).toMatchObject({ session_name: 'Mine', shapes_count: 1 })
  await expect(shape_text(stages[0], 'Payments client')).toBeVisible()

  // Each binding still speaks for its own board, and for no other.
  for (const host of hosts) {
    const polled = host.bound('poll', '--protocol', protocol)
    expect(polled.json).toMatchObject({ code: 'polled', session: host.session, agent_revision: 1 })
  }

  // The default board: its own ink and its old addresses. It was never linked, so it has no
  // Agent canvas to publish to, and nothing published elsewhere reached it.
  await stages[1].goto(`http://127.0.0.1:${port}/s/default`)
  await expect.poll(async () => (await status()).stage_connected).toBe(true)
  expect(await status()).toMatchObject({ shapes_count: 1, session: 'default', agent_revision: 0 })
  await rail_open(ipad)
  await rail(ipad).locator('a[href="/s/default/draw"]').click()
  await expect(ipad).toHaveURL(/\/draw$/)
  expect(new URL(ipad.url()).pathname).toBe('/s/default/draw')
  const fetched = cli('fetch', '--no-open')
  expect(fetched.json).toMatchObject({ code: 'image_saved', session: 'default' })

  // Never linked and never published to: the canvas holds only the person's ink.
  await expect(ipad.locator('.surface .tl-shape')).toHaveCount(1)
  await expect(ipad.locator('.print__shape')).toHaveCount(0)
}

test('a board held at the foot of a long list stays put, and its menu opens in sight', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1194, height: 640 })
  const origin = `http://127.0.0.1:${port}`
  let last = ''

  for (let n = 1; n <= 16; n += 1) {
    const made = await page.request.post(`${origin}/api/sessions`, {
      headers,
      data: { name: `Board ${String(n).padStart(2, '0')}` },
    })
    last = String((await made.json()).session.id)
  }

  await page.goto(`${origin}/s/${last}/draw`)
  await rail_open(page)
  const list = rail(page)
  const nav = list.locator('.rail__nav')
  const menu = list.getByRole('menu')
  const scrolled = () => nav.evaluate((element) => element.scrollTop)
  const room = (await nav.boundingBox())!

  // Held still at the list's foot, with more below, the row does not scroll away under the
  // finger: the list scrolls only for a finger that slides.
  const held = list.getByRole('link', { name: /^Board \d\d/ }).nth(8)
  await held.evaluate((link) => {
    const nav = link.closest('.rail__nav')!
    const box = link.getBoundingClientRect()
    nav.scrollTop += box.top + box.height / 2 - (nav.getBoundingClientRect().bottom - 20)
  })
  const top = await scrolled()
  expect(top).toBeLessThan(await nav.evaluate((element) => element.scrollHeight - element.clientHeight - 40))
  const box = (await held.boundingBox())!
  await page.mouse.move(box.x + 30, box.y + box.height / 2)
  await page.mouse.down()
  await expect(list.locator('.rail__nav [data-held]')).toHaveCount(1)
  await page.waitForTimeout(400)
  expect(await scrolled()).toBe(top)
  await shot_checked(page, 'rail-foot-held.png')
  await page.mouse.up()
  await expect(menu).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)

  // The last board's menu opens below the list's foot: the list follows it into sight.
  await nav.evaluate((element) => (element.scrollTop = element.scrollHeight))
  await rail_hold(page, list.getByRole('link', { name: /^Board \d\d/ }).last())
  await expect(menu).toBeVisible()
  await expect(async () => {
    const shown = (await menu.boundingBox())!
    expect(shown.y).toBeGreaterThanOrEqual(room.y)
    expect(shown.y + shown.height).toBeLessThanOrEqual(room.y + room.height)
  }).toPass({ timeout: 2000 })
  await shot_checked(page, 'rail-foot-menu.png')
  await expect(menu).toBeVisible()
})
