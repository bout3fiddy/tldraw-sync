import { expect, test, type Page } from '@playwright/test'
import type { Editor, TLDrawShape } from 'tldraw'
import { canvas_editor } from './canvas_editor'
import { record_plain, segment_points_count } from '../src/shared/ink_points'
import { write_word } from './handwriting'
import { read_scene } from './ink_contact_oracle'
import { pixels_read, type Pixels } from './screen_pixels'
import { chat_open, sketch_open } from './whiteboard_board'

type Point = readonly [number, number]
type Canvas = Awaited<ReturnType<typeof canvas_editor>>

// Start at the bottom right: the pinned SDK positions a draw wrapper at its first sample.
// Run the tip back across both axes of that wrapper and across the 600-point record split.
const loops = Array.from({ length: 705 }, (_, i): Point => [
  230 + Math.round(134 * Math.cos(i / 12)),
  690 + Math.round(118 * (Math.abs((i % 82) - 41) / 20.5 - 1)),
])
const line: Point[] = [
  [630, 790],
  [612, 717],
  [594, 644],
  [576, 571],
]
const region = { x: 74, y: 542, width: 588, height: 286 }
const take = (page: Page) => pixels_read(page, 5000, region)

// Allow 8/255 of antialiasing variance on a surviving outline, and let its edge move: when
// a stroke over it is removed, Chromium paints the part beneath again and can set an edge a
// pixel over. So a differing pixel beside the expected ink is the outline's own. One away
// from it is ink that should not be there. Compare vacated regions, including grid dots,
// byte for byte. No allowance for a percentage of missing pixels.
const inked = (pixels: Pixels, x: number, y: number) => {
  const offset = (y * region.width + x - region.x) * 4
  return pixels.data[offset]! < 128
}

function beside_ink(expected: Pixels, x: number, y: number) {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const [nx, ny] = [x + dx, y + dy]

      if (ny < 0 || ny >= region.height || nx < region.x || nx >= region.x + region.width) continue

      if (inked(expected, nx, ny)) return true
    }
  }

  return false
}

function difference(a: Pixels, b: Pixels, left: number, right: number, tolerance = 0) {
  let count = 0

  for (let y = 0; y < region.height; y++) {
    for (let x = left; x < right; x++) {
      const offset = (y * region.width + x - region.x) * 4

      for (let c = 0; c < 3; c++) {
        const i = offset + c

        if (Math.abs(a.data[i]! - b.data[i]!) <= tolerance) continue

        if (tolerance > 0 && beside_ink(a, x, y)) continue

        count++
        break
      }
    }
  }

  return count
}

async function match(expected: Pixels, actual: Pixels, label: string, records = 0) {
  const changed =
    difference(expected, actual, 74, 430, records >= 2 ? 8 : 0) +
    difference(expected, actual, 548, 662, records === 3 ? 8 : 0)

  if (changed) {
    for (const [name, png] of [
      ['before', expected.png],
      ['after', actual.png],
    ] as const) {
      await test.info().attach(`${label}-${name}`, { body: png, contentType: 'image/png' })
    }
  }

  // Still run the post-repaint check if a stale tile was visible before moving the camera.
  expect.soft(changed, `${label}: differing ink-region pixels`).toBe(0)
}

function ink(e: Editor) {
  return e.getCurrentPageShapesSorted().filter((s): s is TLDrawShape => s.type === 'draw')
}

async function check_records(expected: TLDrawShape[], editors: Canvas[], scene: string) {
  await expect
    .poll(async () =>
      (await read_scene(scene))
        .filter((s) => s.type === 'draw')
        .sort((a, b) => (a.index < b.index ? -1 : 1)),
    )
    .toEqual(expected.map(record_plain))

  for (const editor of editors) {
    await expect.poll(() => editor.evaluate(ink)).toEqual(expected)
    const visible = () =>
      editor.evaluate((e) => {
        const slots = e
          .getRenderingShapes()
          .filter((s) => s.shape.type === 'draw' && !e.getCulledShapes().has(s.id))
          .map((s) => s.id)
          .sort()
        const nodes = [...e.getContainer().querySelectorAll('.tl-shape[data-shape-type="draw"]')]
        const dom = nodes.map((node) => node.getAttribute('data-shape-id')).sort()
        const promoted = nodes.filter((node) => {
          const svg = node.querySelector('.tl-svg-container')!
          return getComputedStyle(svg).willChange !== 'auto'
        }).length
        return { slots, dom, promoted }
      })
    const ids = expected.map((s) => s.id).sort()
    await expect.poll(visible).toEqual({ slots: ids, dom: ids, promoted: 0 })
  }
}

async function repaint_cycle(page: Page, editor: Canvas) {
  const camera = await editor.evaluate((e) => e.getCamera())
  await editor.evaluate((e, c) => {
    e.setCamera({ x: c.x + 24, y: c.y - 64, z: c.z * 1.1 }, { immediate: true })
  }, camera)
  const moved = await take(page)
  await editor.evaluate((e, c) => {
    e.setCamera(c, { immediate: true })
  }, camera)
  await chat_open(page)
  const edge = page.getByRole('separator', { name: 'Chat width' })
  await edge.press('End')
  await edge.press('Home')
  await expect(edge).toHaveAttribute('aria-valuenow', '320')
  const narrowed = await take(page)
  await sketch_open(page)
  return { moved, narrowed }
}

async function draw_reference(page: Page, peer: Page, scene: string, editors: [Canvas, Canvas]) {
  const cdp = await page.context().newCDPSession(page)
  const capture = async (records: TLDrawShape[]) => {
    await check_records(records, editors, scene)
    return { records, local: await take(page), remote: await take(peer) }
  }

  try {
    const blank = await capture([])
    await write_word(cdp, [loops], false)
    const split = await editors[0].evaluate(ink)
    expect(split).toHaveLength(2)
    expect(segment_points_count(split[0]!.props.segments[0]!)).toBeGreaterThan(600)
    const scribble = await capture(split)
    await write_word(cdp, [line], false)
    const shapes = await editors[0].evaluate(ink)
    expect(shapes).toHaveLength(3)

    for (const shape of shapes) {
      expect(shape.props.isComplete && shape.props.isPen).toBe(true)
      expect(shape.meta.view).toEqual({
        visible_when: [
          { control: 'season', values: ['summer'] },
          { control: 'stage', values: ['plan'] },
          { control: 'labels', values: ['off'] },
        ],
      })
    }

    const full = await capture(shapes)

    for (const side of ['local', 'remote'] as const) {
      expect(difference(scribble[side], blank[side], 74, 430)).toBeGreaterThan(1000)
      expect(difference(full[side], scribble[side], 548, 662)).toBeGreaterThan(200)
    }

    return { blank, scribble, full }
  } finally {
    await cdp.detach()
  }
}

export async function looped_ink_history(page: Page, peer: Page, scene: string) {
  const editors = await Promise.all([canvas_editor(page), canvas_editor(peer)])
  const [local, remote] = editors
  const button = (name: string) => page.getByRole('button', { name, exact: true })

  try {
    const clean = await repaint_cycle(page, local)
    const { blank, scribble, full } = await draw_reference(page, peer, scene, editors)
    const step = async (direction: 'Undo' | 'Redo', state: typeof blank) => {
      await button(direction).tap()
      const actual = await take(page)
      await check_records(state.records, editors, scene)
      const label = `${direction}-${state.records.length}`
      await match(state.local, actual, `local-${label}`, state.records.length)
      await match(state.remote, await take(peer), `peer-${label}`, state.records.length)
    }
    await step('Undo', scribble)
    await expect(button('Undo')).toBeEnabled()
    await step('Undo', blank)
    await expect(button('Undo')).toBeDisabled()
    await expect(button('Redo')).toBeEnabled()
    await step('Redo', scribble)
    await step('Redo', full)
    await step('Undo', scribble)

    // Add an overlapping flourish as a separate physical contact, not another SDK segment.
    const cdp = await page.context().newCDPSession(page)

    try {
      await write_word(cdp, [loops.slice(0, 56).map(([x, y]) => [x + 16, y])], false)
    } finally {
      await cdp.detach()
    }

    expect(await local.evaluate(ink)).toHaveLength(3)
    expect(difference(scribble.local, await take(page), 74, 430)).toBeGreaterThan(200)
    await step('Undo', scribble)
    await step('Undo', blank)
    const repainted = await repaint_cycle(page, local)
    await match(clean.moved, repainted.moved, 'zoom-and-pan')

    // Only the left region is still canvas when the drawer is open.
    expect(difference(clean.narrowed, repainted.narrowed, 74, 430)).toBe(0)
    await match(blank.local, await take(page), 'camera-and-drawer-restored')
  } finally {
    await local.dispose()
    await remote.dispose()
  }
}
