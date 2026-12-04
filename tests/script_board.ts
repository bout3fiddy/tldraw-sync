// A board with a script on it, as an agent writes one, and the handles a person has on it: the
// shapes and the paper to tap, the script's stop and the words it puts beside shapes.

import { expect, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { canvas_editor } from './canvas_editor'
import { marker_write } from './native_marker'
import { board_menu } from './one_canvas'
import type { Linked } from './whiteboard_board'

export type Json = Record<string, any>

const worded = (text: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
})
export const by_text = (scene: Json, text: string): Json =>
  scene.records.find((record: Json) => record.meta?.fixture === text)

export function host(board: Linked) {
  const file = path.join(board.root, 'script-edit.json')
  const read = (): Json => {
    const result = board.bound('scene')
    expect(result.code).toBe('scene_read')
    return JSON.parse(fs.readFileSync(result.scene_path, 'utf8'))
  }
  const edit = (scene: Json, parts: Json) => {
    const body = {
      base_sequence: scene.base_sequence,
      adds: [],
      updates: [],
      deletes: [],
      ...parts,
    }
    fs.writeFileSync(file, JSON.stringify(body))
    return board.bound('edit', '--file', file)
  }
  return { read, edit }
}

// A button, a target, an extra card and the shape that carries the script.
export function seed(board: Linked, source: string) {
  const cli = host(board)
  marker_write(board.root, board.bound, 'Button', 0)
  const scene = cli.read()
  const button = by_text(scene, 'Button')
  const made = (name: string, x: number, index: string, meta: Json = {}) => ({
    ...button,
    id: `shape:new-${name.toLowerCase()}`,
    index,
    x,
    props: { ...button.props, richText: worded(name) },
    meta: { fixture: name, ...meta },
  })
  const script = made('Script', 600, 'a5', { script: { source } })
  const written = cli.edit(scene, {
    adds: [made('Target', 200, 'a3'), made('Extra', 400, 'a4'), script],
  })
  expect(written.code, written.message).toBe('edit_written')
  return cli
}

export const painted = (page: Page, scene: Json, name: string) =>
  page.locator(`.surface .tl-shape[data-shape-id="${by_text(scene, name).id}"]`)
export const run = (page: Page) => page.getByRole('button', { name: 'Run script' })

// There while a script runs, whether or not it is to be seen.
export const stop = (page: Page) => page.getByRole('button', { name: 'Stop script' })
export const label = (page: Page, text: string) => page.locator('.scripts__label', { hasText: text })

export const box_of = async (of: Locator) => {
  const { x, y, width, height } = (await of.boundingBox())!
  return [x, y, width, height].map(Math.round)
}

// Fitting the drawing moves the view for a moment. A place is read, and tapped, once it rests.
export async function fit(page: Page, scene: Json) {
  await board_menu(page, 'Fit drawing')
  await expect(painted(page, scene, 'Script')).toBeVisible()
  let was: number[] = []
  const rests = async () => {
    const before = was
    was = await box_of(painted(page, scene, 'Script'))
    return was.join() === before.join()
  }
  await expect.poll(rests).toBe(true)
}

export async function tap_shape(page: Page, scene: Json, name: string, touch = true) {
  const box = (await painted(page, scene, name).boundingBox())!
  const at = [box.x + box.width / 2, box.y + box.height / 2] as const

  if (touch) await page.touchscreen.tap(...at)
  else await page.mouse.click(...at)
}

// A place on the paper well clear of every shape, shown where it is or moved by a script, and of
// all that lies over the canvas.
export async function paper(page: Page): Promise<{ x: number; y: number }> {
  const at = await (await canvas_editor(page)).evaluate((editor) => {
    const clear_px = 40
    const pane = editor.getViewportScreenBounds()
    const shapes = [...document.querySelectorAll('.surface .tl-shape')]
    const boxes = shapes.map((shape) => shape.getBoundingClientRect())
    const near = (x: number, y: number) =>
      boxes.some(
        (box) =>
          x > box.left - clear_px &&
          x < box.right + clear_px &&
          y > box.top - clear_px &&
          y < box.bottom + clear_px,
      )

    for (let y = pane.maxY - 40; y > pane.minY; y -= 20) {
      for (let x = pane.minX + 40; x < pane.maxX; x += 20) {
        const bare = document.elementFromPoint(x, y)?.closest('.tl-canvas') != null

        if (bare && !near(x, y)) return { x, y }
      }
    }

    return null
  })
  expect(at, 'some paper is bare').not.toBeNull()
  return at!
}

export async function tap_paper(page: Page, touch = true) {
  const { x, y } = await paper(page)

  if (touch) await page.touchscreen.tap(x, y)
  else await page.mouse.click(x, y)
}
