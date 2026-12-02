// New Pencil ink belongs to the view where the pen touched down. Exercise the real room and
// two independently chosen views; neither a sync push nor a redo is a new pen stroke.
import { devices, expect, test, type Locator, type Page } from '@playwright/test'
import { record_plain } from '../src/shared/ink_points'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Editor } from 'tldraw'
import { native_ink_scope_install } from '../src/client/native_ink_scope'
import { canvas_editor } from './canvas_editor'
import { handwriting_history } from './handwriting'
import { looped_ink_history } from './looped_ink'
import { board_menu } from './one_canvas'
import {
  action_ms,
  command,
  ipad_portrait,
  navigation_ms,
  start_disposable,
  stroke,
} from './whiteboard_board'

type Shape = { id: string; meta: Record<string, unknown>; props: { isComplete?: boolean } }

const painted = (page: Page, id: string) =>
  page.locator(`.surface .tl-shape[data-shape-id="${id}"]`)
const radio = (page: Page, name: string) => page.getByRole('radio', { name, exact: true })

// The switch rests on the drawing when it fits there and folds into the menu when it does not,
// and which one can change as a view settles: a control seen on the drawing may fold before
// it is pressed. So look again until the press lands.
async function choose(page: Page, control: Locator) {
  await expect(async () => {
    if (!(await control.isVisible())) await board_menu(page, 'Drawing views…')

    await control.click({ timeout: 1000 })
  }).toPass({ timeout: 10_000 })
  const done = page.getByRole('button', { name: 'Done' })

  if (await done.isVisible()) await done.click()
}

async function records(url: string): Promise<Shape[]> {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) })
  expect(response.ok).toBe(true)
  return (await response.json()) as Shape[]
}

// A hidden stroke isn't necessarily gone from the store.
async function stored(page: Page, id: string) {
  const editor = await canvas_editor(page)

  try {
    // As an agent reads it: a stroke's samples as a list of points.
    const kept = await editor.evaluate((e, id) => e.store.get(id as `shape:${string}`) ?? null, id)
    return record_plain(kept)
  } finally {
    await editor.dispose()
  }
}

async function draw_one(page: Page, url: string, y: number, previous: Shape[]) {
  await stroke(page, { x: 320, y }, { x: 24, y: 16 })
  return created(page, url, previous)
}

async function created(page: Page, url: string, previous: Shape[]) {
  const added = async () => (await records(url)).filter((s) => !previous.some((p) => p.id === s.id))
  await expect.poll(async () => (await added()).map((s) => s.props.isComplete)).toEqual([true])
  const shape = (await added())[0]!
  await expect(painted(page, shape.id)).toBeVisible()
  return shape
}

const conditions = (season: string) => [
  { control: 'season', values: [season] },
  { control: 'stage', values: ['plan'] },
  { control: 'labels', values: ['off'] },
]

// Exercise the storage boundary without special-casing production controls or the room fixture.
test('the creation hook keeps every active condition', () => {
  const input = { type: 'draw', meta: { origin: 'test' } } as const
  type NewShape = Parameters<Editor['createShape']>[0]
  const created: NewShape[] = []
  const editor = {
    isIn: (state: string) => state === 'draw.drawing',
    createShape(shape: NewShape) {
      created.push(shape)
      return this
    },
  } as unknown as Editor
  const controls = Array.from({ length: 64 }, (_, n) => ({
    id: `control-${n}`,
    kind: 'toggle' as const,
    label: 'Control',
    options: [
      { value: 'off', label: 'Off' },
      { value: 'on', label: 'On' },
    ],
  }))
  const choice = {
    effect: () => ({ controls, state: Object.fromEntries(controls.map(({ id }) => [id, 'off'])) }),
  }
  const uninstall = native_ink_scope_install(editor, choice)
  editor.createShape(input)
  const visible_when = controls.map(({ id }) => ({ control: id, values: ['off'] }))
  expect(created).toEqual([{ ...input, meta: { ...input.meta, view: { visible_when } } }])
  uninstall()
})

async function board_start(root: string, sheet = 'seasons') {
  const made = spawnSync(
    process.env.BUN ?? 'bun',
    ['tests/fixtures/native_views.ts', root, sheet],
    {
      encoding: 'utf8',
      timeout: 10_000,
    },
  )
  expect(made.status, made.stderr).toBe(0)
  const { session } = JSON.parse(made.stdout)
  await start_disposable(root)
  const { origin } = new URL(command(root, 'status', '--session', session).stage_url)
  return {
    scene: `${origin}/api/drawing.json?session=${session}`,
    draw: `${origin}/s/${session}/draw`,
  }
}

async function open_drawing(page: Page, url: string) {
  page.setDefaultTimeout(action_ms)
  page.setDefaultNavigationTimeout(navigation_ms)
  await page.goto(url)
  await board_menu(page, 'Fit drawing')
  await expect(painted(page, 'shape:scene-house')).toBeVisible()
  // A pen put down while the canvas is still gliding into place stops it there, short of the
  // drawing. A person waits the moment it takes; so does this.
  const editor = await canvas_editor(page)

  try {
    await expect.poll(() => editor.evaluate((e) => e.getCameraState())).toBe('idle')
  } finally {
    await editor.dispose()
  }
}

test.use({ viewport: ipad_portrait, hasTouch: true })

for (const mode of ['active tab', 'no tabs', 'missed pen-up', 'looped ink pixels'] as const) {
  test(`finger Undo walks uninterrupted handwriting: ${mode}`, async ({ browser, page: peer }) => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'handwriting-'))
    const root = path.join(parent, 'board')

    // Also exercise the pinned SDK's iOS branch, which does not unpack coalesced pen moves.
    const page = await browser.newPage({ ...devices['iPad (gen 7)'], viewport: ipad_portrait })

    try {
      const { scene, draw } = await board_start(root, mode === 'no tabs' ? 'ink-plain' : 'seasons')

      for (const client of [page, peer]) {
        await client.goto(draw)
        await expect(client.getByRole('button', { name: 'Pen', exact: true })).toHaveAttribute(
          'aria-pressed',
          'true',
        )
      }

      if (mode === 'looped ink pixels') await looped_ink_history(page, peer, scene)
      else await handwriting_history(page, peer, scene, mode)
    } finally {
      await page.close()

      if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

      fs.rmSync(parent, { recursive: true, force: true })
    }
  })
}

test('one finger tap removes one stroke, not the selection or the view', async ({
  browser,
  page,
}) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'stroke-undo-'))
  const root = path.join(parent, 'board')
  const peer = await browser.newPage({ viewport: ipad_portrait, hasTouch: true })
  const button = (name: string) => page.getByRole('button', { name, exact: true })

  try {
    const { scene, draw } = await board_start(root)
    await Promise.all([open_drawing(page, draw), open_drawing(peer, draw)])
    const before = await records(scene)
    const box = (await button('Undo').boundingBox())!
    const tap = () => page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2)
    await stroke(page, { x: 320, y: 500 }, { x: 24, y: 16 })
    await tap()
    await expect(page.locator('.tl-shape[data-shape-type="draw"]')).toHaveCount(0)
    await button('Redo').tap()
    const first = await created(page, scene, before)
    const previous = [...before, first]
    await stroke(page, { x: 320, y: 640 }, { x: 24, y: 16 })

    // No auto-wait for enablement, sync, or animation frames between pen-up and finger-down.
    await tap()
    const sorted = (list: Shape[]) => list.slice().sort((a, b) => a.id.localeCompare(b.id))
    await expect.poll(async () => sorted(await records(scene))).toEqual(sorted(previous))
    await button('Redo').tap()
    const second = await created(page, scene, previous)
    const outline = (p: Page) => painted(p, second.id).locator('path').first()
    const geometry = await outline(page).getAttribute('d')
    expect(geometry).toBeTruthy()
    await expect(outline(peer)).toHaveAttribute('d', geometry!)

    // Select the second stroke, hide it (releases the selection), then return to its tab.
    await button('Pen').tap()
    await stroke(page, { x: 344, y: 656 }, { x: 0, y: 0 })
    await choose(page, radio(page, 'WINTER'))
    await expect(painted(page, second.id)).toHaveCount(0)
    await choose(page, radio(page, 'SUMMER'))
    await tap()
    await expect(painted(page, second.id)).toHaveCount(0)
    await expect(painted(peer, second.id)).toHaveCount(0)

    for (const client of [page, peer]) {
      expect(await stored(client, second.id)).toBeNull()
      expect(await stored(client, first.id)).toEqual(first)
    }

    await expect.poll(async () => sorted(await records(scene))).toEqual(sorted(previous))
    await choose(page, radio(page, 'WINTER'))
    await button('Redo').tap()
    await expect(outline(peer)).toHaveAttribute('d', geometry!)

    for (const client of [page, peer]) expect(await stored(client, second.id)).toEqual(second)

    await expect(painted(page, second.id)).toHaveCount(0)
    await choose(page, radio(page, 'SUMMER'))
    await expect(outline(page)).toHaveAttribute('d', geometry!)
    await expect
      .poll(async () => sorted(await records(scene)))
      .toEqual(sorted([...previous, second]))
  } finally {
    await peer.close()

    if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

    fs.rmSync(parent, { recursive: true, force: true })
  }
})

test('Pencil ink stays in its creation view through switches, sync, redo and reload', async ({
  browser,
  page: ipad,
}) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'native-tab-ink-'))
  const root = path.join(parent, 'board')
  const context = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
  const peer = await context.newPage()

  try {
    const { scene: url, draw } = await board_start(root)
    const initial = await records(url)
    await Promise.all([open_drawing(ipad, draw), open_drawing(peer, draw)])

    const summer = await draw_one(ipad, url, 500, initial)
    await expect(painted(peer, summer.id)).toBeVisible()
    await choose(ipad, radio(ipad, 'WINTER'))
    await expect(painted(ipad, 'shape:scene-snow')).toBeVisible()
    await expect(painted(ipad, summer.id)).toHaveCount(0)
    expect(summer.meta.view).toEqual({ visible_when: conditions('summer') })

    const winter = await draw_one(ipad, url, 680, [...initial, summer])
    expect(winter.meta.view).toEqual({ visible_when: conditions('winter') })
    await expect(painted(peer, winter.id)).toHaveCount(0)
    await choose(peer, radio(peer, 'WINTER'))
    await expect(painted(peer, winter.id)).toBeVisible()
    await expect(painted(peer, summer.id)).toHaveCount(0)

    // One other control changing is enough to hide winter ink, not the shared house.
    const labels = ipad.getByRole('switch', { name: 'Labels' })
    await choose(ipad, labels)
    await expect(painted(ipad, 'shape:scene-note')).toBeVisible()
    await expect(painted(ipad, winter.id)).toHaveCount(0)
    await expect(painted(ipad, 'shape:scene-house')).toBeVisible()
    await choose(ipad, labels)
    await expect(painted(ipad, winter.id)).toBeVisible()

    await ipad.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(painted(peer, winter.id)).toHaveCount(0)
    await choose(ipad, radio(ipad, 'SUMMER'))
    await ipad.getByRole('button', { name: 'Redo', exact: true }).click()
    await expect(painted(peer, winter.id)).toBeVisible()
    await expect(painted(ipad, winter.id)).toHaveCount(0)
    await expect(painted(ipad, summer.id)).toBeVisible()

    await choose(ipad, radio(ipad, 'WINTER'))
    await ipad.reload()
    await board_menu(ipad, 'Fit drawing')
    await expect(painted(ipad, summer.id)).toBeVisible()
    await expect(painted(ipad, winter.id)).toHaveCount(0)
    await choose(ipad, radio(ipad, 'WINTER'))
    await expect(painted(ipad, winter.id)).toBeVisible()
    await expect(painted(ipad, summer.id)).toHaveCount(0)
    const by_id = (a: Shape, b: Shape) => a.id.localeCompare(b.id)
    expect((await records(url)).sort(by_id)).toEqual([...initial, summer, winter].sort(by_id))
  } finally {
    await context.close()

    if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

    fs.rmSync(parent, { recursive: true, force: true })
  }
})
