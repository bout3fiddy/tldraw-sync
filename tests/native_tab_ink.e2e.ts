// New Pencil ink belongs to the view where the pen touched down. Exercise the real room and
// two independently chosen views; neither a sync push nor a redo is a new pen stroke.
import { expect, test, type Locator, type Page } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Editor } from 'tldraw'
import { native_ink_scope_install } from '../src/client/native_ink_scope'
import { scene_conditions_count_max } from '../src/shared/constants'
import { board_menu } from './one_canvas'
import { action_ms, command, ipad_portrait, navigation_ms, stroke } from './whiteboard_board'

type Shape = { id: string; meta: Record<string, unknown>; props: { isComplete?: boolean } }

const painted = (page: Page, id: string) =>
  page.locator(`.surface .tl-shape[data-shape-id="${id}"]`)
const radio = (page: Page, name: string) => page.getByRole('radio', { name, exact: true })

async function choose(page: Page, control: Locator) {
  if (!(await control.isVisible())) await board_menu(page, 'Drawing views…')

  await control.click()
  const done = page.getByRole('button', { name: 'Done' })

  if (await done.isVisible()) await done.click()
}

async function records(url: string): Promise<Shape[]> {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) })
  expect(response.ok).toBe(true)
  return (await response.json()) as Shape[]
}

async function draw_one(page: Page, url: string, y: number, previous: Shape[]) {
  await stroke(page, { x: 320, y }, { x: 24, y: 16 })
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
test('the creation hook refuses ink if any condition would be lost', () => {
  const input = { type: 'draw', meta: { origin: 'test' } } as const
  type NewShape = Parameters<Editor['createShape']>[0]
  const created: NewShape[] = []
  const notices: string[] = []
  const editor = {
    isIn: (state: string) => state === 'draw.drawing',
    createShape(shape: NewShape) {
      created.push(shape)
      return this
    },
  } as unknown as Editor
  const controls = Array.from({ length: scene_conditions_count_max + 1 }, (_, n) => ({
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
  const uninstall = native_ink_scope_install(editor, choice, (message) => notices.push(message))
  editor.createShape(input)
  expect(created).toHaveLength(0)
  expect(notices).toHaveLength(1)

  controls.pop()
  editor.createShape(input)
  const visible_when = controls.map(({ id }) => ({ control: id, values: ['off'] }))
  expect(created).toEqual([{ ...input, meta: { ...input.meta, view: { visible_when } } }])
  uninstall()
})

function board_start(root: string) {
  const made = spawnSync(process.env.BUN ?? 'bun', ['tests/fixtures/native_views.ts', root], {
    encoding: 'utf8',
    timeout: 10_000,
  })
  expect(made.status, made.stderr).toBe(0)
  const { session } = JSON.parse(made.stdout)
  const started = command(root, 'start', '--no-open')
  expect(started.status, `${started.code}: ${started.message ?? ''}`).toBe('success')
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
}

test.use({ viewport: ipad_portrait, hasTouch: true })

test('Pencil ink stays in its creation view through switches, sync, redo and reload', async ({
  browser,
  page: ipad,
}) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'native-tab-ink-'))
  const root = path.join(parent, 'board')
  const context = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
  const peer = await context.newPage()

  try {
    const { scene: url, draw } = board_start(root)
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
