// The floating tools and the chat's room, in real browsers on a disposable linked board. The
// strip holds the pen, the eraser, Undo and Redo, and nothing else: no inks, no Delete. The pen and eraser are one choice, and pressing the one held puts it down,
// leaving the pointer,
// with a mouse and with the Pencil. New ink is black; a shape in another colour keeps it.
// Undo and Redo are offered only when there is a step to take, and choosing the print leaves
// no step and no dot. The chat lies beside the canvas, and takes the screen only when a
// keyboard leaves too little room. A short, wide window, as a phone held sideways, still has
// room beside it.
//
// Run: bun run build && npx playwright test tests/tools.e2e.ts

import { expect, test, type Page } from '@playwright/test'
import { at_rest, fit_drawing } from './one_canvas'
import { marker_write } from './native_marker'
import {
  action_ms,
  board_linked,
  chat_open,
  navigation_ms,
  sketch_open,
  soon,
  step,
  stroke,
  surface,
  type Linked,
} from './whiteboard_board'

test.use({ trace: 'off' })

type Json = Record<string, any>
type Point = { x: number; y: number }

// The design's iPad Pro 11 in landscape; a Mac window of the same size draws the same layout.
const design_screen = { width: 1194, height: 834 }
const drawer_width_px = 440

// Long enough for a press that should have written nothing to have reached the Mac.
const settle_ms = 500

const strip = (page: Page) => page.getByRole('navigation', { name: 'Drawing tools' })
const tool = (page: Page, name: string) => strip(page).getByRole('button', { name, exact: true })

async function held(page: Page, pen: boolean, eraser: boolean) {
  await expect(tool(page, 'Pen')).toHaveAttribute('aria-pressed', String(pen))
  await expect(tool(page, 'Eraser')).toHaveAttribute('aria-pressed', String(eraser))
}

async function offered(page: Page, undo: boolean, redo: boolean) {
  await expect(tool(page, 'Undo')).toBeEnabled({ enabled: undo })
  await expect(tool(page, 'Redo')).toBeEnabled({ enabled: redo })
}

test('the floating tools: one pen in black, a pointer by pressing again, honest undo', async ({
  browser,
}) => {
  await board_linked(browser, async (board) => {
    const mac = await browser.newPage({ viewport: design_screen })
    mac.setDefaultTimeout(action_ms)
    mac.setDefaultNavigationTimeout(navigation_ms)

    try {
      await mac.goto(`${board.origin}/s/${board.session}/draw`)
      await expect(surface(mac)).toBeVisible()
      await step('the strip floats with its four tools, Fit and Paste', () => strip_only(mac))
      await step('the agent adds a coloured native shape', async () => {
        marker_write(board.root, board.bound, 'Keep', 360)
        await mac.reload()
      })
      await step('undo and redo are offered only with a step to take', () => history(board, mac))
      await step('pen and eraser toggle; the pointer writes nothing', () => toggles(board, mac))
      await step('a coloured shape keeps its colour; new ink is black', () => colours(board, mac))
      await step('the chat lies beside the canvas until there is no room', () => room(mac))
      await step('the Pencil writes, then points and chooses', () => pencil(board))
    } finally {
      await mac.close()
    }
  })
})

// Four tools in a frame at the left, over the canvas, which keeps the whole screen: no band
// across the top, no ink wells and no Delete beside them. Under them stand Fit, which the
// person asked for on the canvas itself, idle while there is nothing drawn to fit, and Paste,
// which they asked for at the foot of the tools, always there.
async function strip_only(mac: Page) {
  const labels = await strip(mac)
    .getByRole('button')
    .evaluateAll((buttons) => buttons.map((button) => button.getAttribute('aria-label')))
  expect(labels).toEqual([
    'Pen',
    'Eraser',
    'Comment',
    'Undo',
    'Redo',
    'Fit drawing',
    'Paste picture',
  ])
  await expect(tool(mac, 'Fit drawing')).toBeDisabled()
  await expect(tool(mac, 'Paste picture')).toBeEnabled()
  await expect(mac.getByRole('group', { name: 'Inks' })).toHaveCount(0)
  await expect(mac.getByRole('button', { name: / ink$/ })).toHaveCount(0)
  await expect(mac.getByRole('button', { name: /^Delete/ })).toHaveCount(0)
  await expect(mac.locator('header, footer')).toHaveCount(0)

  const frame = (await strip(mac).boundingBox())!
  const canvas = (await surface(mac).boundingBox())!
  expect(frame.x).toBeLessThan(32)
  expect(frame.width).toBeLessThan(80)
  expect(canvas).toEqual({ x: 0, y: 0, ...design_screen })

  // Nothing is held when a board opens: on the person's phone, a finger meant to move the board
  // drew with the pen held from the start.
  await held(mac, false, false)
  await expect(strip(mac)).toHaveAttribute('data-tool', 'select')
  await offered(mac, false, false)
}

// A mouse stroke from `from`, eight steps to the right.
async function mouse_stroke(page: Page, from: Point) {
  await soon(page.mouse.move(from.x, from.y))
  await soon(page.mouse.down())

  for (let n = 1; n <= 8; n += 1) {
    await soon(page.mouse.move(from.x + n * 12, from.y + (n % 2) * 6))
  }

  await soon(page.mouse.up())
}

// A point under the rectangle, clear of the drawing and tools.
async function beside_print(page: Page): Promise<Point> {
  const box = (await page.locator('.surface .tl-shape[data-shape-type="geo"]').boundingBox())!
  return { x: box.x + 20, y: box.y + box.height + 120 }
}

async function drawing(page: Page, { origin, session }: Linked): Promise<Json[]> {
  const response = await page.request.get(`${origin}/api/drawing.json?session=${session}`)
  expect(response.ok()).toBe(true)
  return (await response.json()) as Json[]
}

// Each stroke is one step. Undo is offered while there is one; once the last is taken back it
// is not, and Redo is. A click that chooses the print is no step at all. When every mouse
// press of the pen was marked, Undo stayed offered with nothing left to undo.
async function history(board: Linked, mac: Page) {
  const status = () => board.cli('status', '--session', board.session)
  const before = status()
  await fit_drawing(mac)
  await at_rest(mac, '.surface .tl-shape')
  await held(mac, false, false)
  await tool(mac, 'Pen').click()
  await held(mac, true, false)
  await mouse_stroke(mac, await beside_print(mac))
  await expect.poll(() => status().shapes_count).toBe(before.shapes_count + 1)
  await offered(mac, true, false)

  await tool(mac, 'Undo').click()
  await expect.poll(() => status().document_hash).toBe(before.document_hash)
  await offered(mac, false, true)
  await tool(mac, 'Redo').click()
  await expect.poll(() => status().shapes_count).toBe(before.shapes_count + 1)
  await offered(mac, true, false)
  await tool(mac, 'Undo').click()
  await expect.poll(() => status().document_hash).toBe(before.document_hash)
  await offered(mac, false, true)

  // A stroke that begins on the print is ink, and one step, like any other.
  const box = (await mac.locator('.surface .tl-shape[data-shape-type="geo"]').boundingBox())!
  await mouse_stroke(mac, { x: box.x + 30, y: box.y + box.height / 2 })
  await expect.poll(() => status().shapes_count).toBe(before.shapes_count + 1)
  await offered(mac, true, false)
  await tool(mac, 'Undo').click()
  await expect.poll(() => status().document_hash).toBe(before.document_hash)
  await offered(mac, false, true)

  await expect(mac.getByRole('dialog', { name: 'Agent shape' })).toHaveCount(0)

  await held(mac, true, false)
}

// The held tool, pressed again, is put down: the pointer writes and erases nothing, and still
// chooses the print. Pressing the other tool swaps them.
async function toggles(board: Linked, mac: Page) {
  const status = () => board.cli('status', '--session', board.session)
  const before = status()
  await held(mac, true, false)
  await tool(mac, 'Pen').click()
  await held(mac, false, false)
  await expect(strip(mac)).toHaveAttribute('data-tool', 'select')

  await mouse_stroke(mac, await beside_print(mac))
  await mac.locator('.tl-shape').getByText('Keep', { exact: true }).click({ force: true })
  await expect(mac.getByRole('dialog', { name: 'Agent shape' })).toHaveCount(0)
  await mac.waitForTimeout(settle_ms)
  expect(status().document_hash).toBe(before.document_hash)

  await tool(mac, 'Eraser').click()
  await held(mac, false, true)
  await tool(mac, 'Pen').click()
  await held(mac, true, false)
  await tool(mac, 'Eraser').click()
  await held(mac, false, true)
  await tool(mac, 'Eraser').click()
  await held(mac, false, false)
  await tool(mac, 'Pen').click()
  await held(mac, true, false)
}

// The native box keeps the agent's green; ink written after selecting it is black.
async function colours(board: Linked, mac: Page) {
  const status = () => board.cli('status', '--session', board.session)
  const before = status()
  const could_undo = await tool(mac, 'Undo').isEnabled()

  await mouse_stroke(mac, await beside_print(mac))
  await expect.poll(() => status().shapes_count).toBe(before.shapes_count + 1)
  const shapes = await drawing(mac, board)
  const boxes = shapes.filter((shape) => shape.type === 'geo')
  const ink = shapes.filter((shape) => shape.type === 'draw')
  expect(boxes.map((shape) => shape.props.color)).toEqual(['green'])
  expect(ink.map((shape) => shape.props.color)).toEqual(['black'])

  await tool(mac, 'Undo').click()
  await expect.poll(() => status().shapes_count).toBe(before.shapes_count)

  expect(status().document_hash).toBe(before.document_hash)
  await offered(mac, could_undo, true)
}

const drawer_width = async (page: Page) => {
  const box = await page.getByRole('complementary', { name: 'Chat' }).boundingBox()
  return Math.round(box!.width)
}

// Beside the canvas at the design's size, the canvas giving up only the chat's width and its
// print where it was. A keyboard that leaves too little height gives the chat the screen; the
// canvas keeps its camera underneath. A window short but wide still shares.
async function room(mac: Page) {
  const print = '.surface .tl-shape[data-shape-type="geo"]'
  const rested = await at_rest(mac, print)
  await chat_open(mac)
  expect(await drawer_width(mac)).toBe(drawer_width_px)
  expect(Math.round((await surface(mac).boundingBox())!.width)).toBe(
    design_screen.width - drawer_width_px,
  )
  expect(await at_rest(mac, print)).toBe(rested)

  await soon(
    mac.evaluate(() => {
      Object.defineProperty(visualViewport, 'height', {
        configurable: true,
        value: innerHeight - 500,
      })
      visualViewport!.dispatchEvent(new Event('resize'))
    }),
  )
  await expect.poll(() => drawer_width(mac)).toBe(design_screen.width)
  await expect(mac.getByRole('separator', { name: 'Chat width' })).toHaveCount(0)
  await expect(mac.locator('.surface')).toBeHidden()
  await soon(
    mac.evaluate(() => {
      Reflect.deleteProperty(visualViewport!, 'height')
      visualViewport!.dispatchEvent(new Event('resize'))
    }),
  )
  await expect.poll(() => drawer_width(mac)).toBe(drawer_width_px)
  await sketch_open(mac)
  expect(await at_rest(mac, print)).toBe(rested)

  const short = { width: design_screen.width, height: 460 }
  await soon(mac.setViewportSize(short))
  const short_rested = await at_rest(mac, print)
  await chat_open(mac)
  expect(await drawer_width(mac)).toBe(drawer_width_px)
  await expect(mac.getByRole('separator', { name: 'Chat width' })).toHaveCount(1)
  await expect(mac.locator('.surface')).toBeVisible()
  expect(await at_rest(mac, print)).toBe(short_rested)
  await sketch_open(mac)
  expect(await at_rest(mac, print)).toBe(short_rested)
  await soon(mac.setViewportSize(design_screen))
}

// On the iPad, where only the Pencil draws: it writes in black; with the pen put down it points,
// writing nothing and choosing the print as a finger does.
async function pencil(board: Linked) {
  const { ipad } = board
  const status = () => board.cli('status', '--session', board.session)
  const before = status()
  await held(ipad, true, false)
  await fit_drawing(ipad)
  await at_rest(ipad, '.surface .tl-shape')
  const from = await beside_print(ipad)
  await stroke(ipad, from, { x: 20, y: 10 })
  await expect.poll(() => status().shapes_count).toBe(before.shapes_count + 1)
  const ink = (await drawing(ipad, board)).filter((shape) => shape.type === 'draw')
  expect(ink.map((shape) => shape.props.color)).toEqual(['black'])
  const written = status().document_hash

  await tool(ipad, 'Undo').tap()
  await expect.poll(() => status().document_hash).toBe(before.document_hash)
  await tool(ipad, 'Redo').tap()
  await expect.poll(() => status().document_hash).toBe(written)

  await tool(ipad, 'Pen').tap()
  await held(ipad, false, false)
  await stroke(ipad, { x: from.x, y: from.y + 60 }, { x: 20, y: 10 })
  const box = (await ipad.locator('.surface .tl-shape[data-shape-type="geo"]').boundingBox())!
  await stroke(ipad, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, { x: 0, y: 0 })
  const card = ipad.getByRole('dialog', { name: 'Agent shape' })
  await expect(card).toHaveCount(0)
  await ipad.waitForTimeout(settle_ms)
  expect(status().document_hash).toBe(written)

  await tool(ipad, 'Pen').tap()
  await held(ipad, true, false)
}
