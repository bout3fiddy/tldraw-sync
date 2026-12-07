// A linked board end to end on the one canvas: an iPad opened from the stage QR sends words alone
// and its sketch from chat. The answers arrive under their questions; an agent edit arrives
// on both screens. Sending a message alone never writes to the drawing.
//
// Run: bun run build && npx playwright test tests/whiteboard.e2e.ts

import { expect, test, type Page, type TestInfo } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { marker_write } from './native_marker'
import { whiteboard_protocol } from '../src/shared/whiteboard'
import { at_rest } from './one_canvas'
import {
  attach_shapes,
  selection_button,
  select_stroke,
  answers,
  board_linked,
  chat_button,
  chat_open,
  draw,
  expect_marks_clear,
  field,
  ipad_landscape,
  mine,
  retired_controls,
  send_button,
  send_ready,
  sketch_open,
  step,
  step_long_ms,
  surface,
  type Cli,
} from './whiteboard_board'

// Disposable host bindings belong neither in traces nor in screenshots.
test.use({ trace: 'off' })

type Target = {
  width: number
  height: number
  left: number
  right: number
  top: number
  bottom: number
}

// Where every control that `selector` finds is on the screen, in CSS pixels.
const targets = (page: Page, selector: string): Promise<Target[]> =>
  page.locator(selector).evaluateAll((controls) =>
    controls.map((control) => {
      const { width, height, left, right, top, bottom } = control.getBoundingClientRect()
      return { width, height, left, right, top, bottom }
    }),
  )

// Everything wrong with a set of controls, in words: each is to be a target of at least 44px
// and wholly on the screen. Pure, so that it can be shown to catch a fault without a browser.
function target_problems(list: Target[], screen: { width: number; height: number }): string[] {
  const problems: string[] = []

  for (const [index, target] of list.entries()) {
    if (target.width < 44 || target.height < 44) problems.push(`control ${index} is under 44px`)

    const inside =
      target.left >= 0 &&
      target.top >= 0 &&
      target.right <= screen.width &&
      target.bottom <= screen.height

    if (!inside) problems.push(`control ${index} is off the screen`)
  }

  return problems
}

type Shown = { x: number; y: number; width: number; height: number }

// What the iPad's one canvas is made of, as the design draws it: a surface from edge to edge,
// the board's title and its Boards button at the top left, Chat at the top right, six tools at
// the left, with no legend at the foot. `retired_count` is every tab, layer switch or control the
// board had before; `footers_count` every band under the canvas.
type CanvasSeen = {
  screen: { width: number; height: number }
  footers_count: number
  retired_count: number
  boards: Target[]
  chat: Target[]
  tools: Target[]
  key: Target | null
  surface: Shown | null
}

const edge_px = 0.5

// Everything wrong with the one canvas, in words. Pure, so each fault can be shown to be named.
function canvas_problems(seen: CanvasSeen): string[] {
  const { screen, surface } = seen
  const problems = target_problems([...seen.boards, ...seen.chat, ...seen.tools], screen)

  if (seen.footers_count > 0) problems.push('a band lies under the canvas')

  if (seen.retired_count > 0) problems.push('a tab or a retired control is back')

  if (seen.chat.length !== 1) problems.push(`${seen.chat.length} Chat buttons, not 1`)

  for (const chat of seen.chat) {
    if (screen.width - chat.right > 24 || chat.top > 24) problems.push('Chat is not top right')
  }

  for (const boards of seen.boards) {
    if (boards.left > 24 || boards.top > 24) problems.push('Boards is not top left')
  }

  // Pen, Eraser, Undo, Redo, and Fit and Paste, which the person asked for on the canvas itself.
  if (seen.tools.length !== 6) problems.push(`${seen.tools.length} tools, not 6`)

  if (seen.key !== null) problems.push('the canvas legend is back')

  if (surface === null) return [...problems, 'the canvas is missing']

  const whole =
    Math.abs(surface.x) <= edge_px &&
    Math.abs(surface.y) <= edge_px &&
    Math.abs(surface.width - screen.width) <= edge_px &&
    Math.abs(surface.height - screen.height) <= edge_px

  if (!whole) problems.push('the canvas does not fill the screen')

  return problems
}

async function canvas_seen(page: Page): Promise<CanvasSeen> {
  const keys = await targets(page, '.key')
  return {
    screen: page.viewportSize()!,
    footers_count: await page.locator('footer, .agent-rail').count(),
    retired_count: await retired_controls(page).count(),
    boards: await targets(page, '.rail-toggle'),
    chat: await targets(page, '.chat-toggle__button'),
    tools: await targets(page, '.strip .strip__button'),
    key: keys[0] ?? null,
    surface: await surface(page).boundingBox(),
  }
}

async function capture(page: Page, info: TestInfo, name: string) {
  const file = info.outputPath(`${name}.png`)
  await page.screenshot({ path: file })
  await info.attach(name, { path: file, contentType: 'image/png' })
}

// What the Mac stage is made of. It only presents: the same canvas from edge to edge, and its
// one action, opening the board on an iPad, beside Chat at the top right.
type StageSeen = {
  screen: { width: number; height: number }
  footers_count: number
  surface: Shown | null
  pair: Target[]
  pair_pressed: boolean
}

function stage_problems(seen: StageSeen): string[] {
  const { surface, screen } = seen
  const problems = target_problems(seen.pair, screen)

  if (seen.footers_count > 0) problems.push('a band lies under the canvas')

  if (seen.pair.length !== 1) problems.push(`${seen.pair.length} Open on iPad buttons, not 1`)

  if (surface === null) return [...problems, 'the canvas is missing']

  if (Math.abs(surface.y + surface.height - screen.height) > edge_px) {
    problems.push('the canvas stops short of the bottom of the screen')
  }

  for (const button of seen.pair) {
    if (button.top > 24 || screen.width - button.right > 200) {
      problems.push('Open on iPad is not at the top right')
    }
  }

  if (!seen.pair_pressed) problems.push('a press on Open on iPad lands on something else')

  return problems
}

async function stage_seen(stage: Page): Promise<StageSeen> {
  const pair = stage.locator('.pair__button')
  const pressed = pair.evaluateAll((buttons) =>
    buttons.every((button) => {
      const at = button.getBoundingClientRect()
      const hit = document.elementFromPoint((at.left + at.right) / 2, (at.top + at.bottom) / 2)
      return hit !== null && button.contains(hit)
    }),
  )
  return {
    screen: stage.viewportSize()!,
    footers_count: await stage.locator('footer, .agent-rail').count(),
    surface: await surface(stage).boundingBox(),
    pair: await targets(stage, '.pair__button'),
    pair_pressed: await pressed,
  }
}

// Pressing Open on iPad shows the QR on a sheet over the canvas without moving or shrinking it.
// Escape puts it away.
async function geometry_stage(stage: Page, info: TestInfo, name: string) {
  await expect.poll(async () => stage_problems(await stage_seen(stage))).toEqual([])
  const pair = stage.getByRole('button', { name: 'Open on iPad' })
  const sheet = stage.getByRole('complementary', { name: 'Open on iPad' })
  const canvas = await surface(stage).boundingBox()
  await expect(pair).toHaveAttribute('aria-expanded', 'false')
  await expect(sheet).toHaveCount(0)
  await capture(stage, info, name)

  await pair.click()
  await expect(pair).toHaveAttribute('aria-expanded', 'true')
  await expect(sheet.getByRole('img', { name: 'QR code for the draw page' })).toBeVisible()
  expect(target_problems(await targets(stage, '.pair__sheet'), stage.viewportSize()!)).toEqual([])
  expect(await surface(stage).boundingBox()).toEqual(canvas)

  await stage.keyboard.press('Escape')
  await expect(sheet).toHaveCount(0)
  await expect(pair).toHaveAttribute('aria-expanded', 'false')
}

// The iPad's one canvas: every instrument where the design puts it, tldraw's notice whole and
// uncovered, and, with the chat open over the canvas, nothing on the canvas moved and every
// chat control a 44px target.
async function geometry_ipad(ipad: Page, info: TestInfo, name: string) {
  const screen = ipad.viewportSize()!
  await expect.poll(async () => canvas_problems(await canvas_seen(ipad))).toEqual([])
  await expect_marks_clear(ipad, 1)
  await capture(ipad, info, name)

  const ink = await at_rest(ipad, '.tl-shape[data-shape-type="draw"]')
  const marker = await at_rest(ipad, '.tl-shape[data-shape-type="geo"]')
  await chat_open(ipad)
  expect(await at_rest(ipad, '.tl-shape[data-shape-type="draw"]')).toBe(ink)
  expect(await at_rest(ipad, '.tl-shape[data-shape-type="geo"]')).toBe(marker)
  const controls = await targets(ipad, '.chat__composer button')
  expect(controls).toHaveLength(2)
  expect(target_problems(controls, screen)).toEqual([])
  expect(target_problems(await targets(ipad, '.chat__open'), screen)).toEqual([])
  expect(target_problems(await targets(ipad, '.chat-toggle__button'), screen)).toEqual([])
  await expect_marks_clear(ipad, screen.width > 720 ? 1 : 0)
  await capture(ipad, info, `${name}-chat`)
  await sketch_open(ipad)
}

// The checks above are the safeguard against tabs, bands and misplaced instruments coming back.
// Each fault below is one they must name, and the sound layout, read off the One canvas design,
// is one they must pass.
test('the one canvas check passes the design and names each old fault', () => {
  const screen = { width: 820, height: 1180 }
  const target = (left: number, top: number, width: number, height: number): Target => ({
    width,
    height,
    left,
    right: left + width,
    top,
    bottom: top + height,
  })
  const tools = [527, 575, 633, 681, 739, 787].map((top) => target(20, top, 44, 44))
  const sound: CanvasSeen = {
    screen,
    footers_count: 0,
    retired_count: 0,
    boards: [target(20, 20, 44, 44)],
    chat: [target(688, 20, 112, 44)],
    tools,
    key: null,
    surface: { x: 0, y: 0, width: 820, height: 1180 },
  }
  expect(canvas_problems(sound)).toEqual([])

  // The tabs this design replaced, and the band that once held Replace.
  expect(canvas_problems({ ...sound, retired_count: 3 })).toEqual([
    'a tab or a retired control is back',
  ])
  expect(
    canvas_problems({
      ...sound,
      footers_count: 1,
      surface: { x: 0, y: 85, width: 820, height: 1040 },
    }),
  ).toEqual(['a band lies under the canvas', 'the canvas does not fill the screen'])

  // Clear back on the strip; the tools short of the pen.
  expect(canvas_problems({ ...sound, tools: [...tools, target(20, 845, 44, 44)] })).toEqual([
    '7 tools, not 6',
  ])
  expect(canvas_problems({ ...sound, tools: tools.slice(1) })).toEqual(['5 tools, not 6'])
  expect(canvas_problems({ ...sound, chat: [target(80, 20, 112, 44)] })).toEqual([
    'Chat is not top right',
  ])
  expect(canvas_problems({ ...sound, chat: [target(760, 20, 112, 44)] })).toEqual([
    'control 1 is off the screen',
  ])
  expect(canvas_problems({ ...sound, chat: [] })).toEqual(['0 Chat buttons, not 1'])
  expect(canvas_problems({ ...sound, boards: [target(400, 20, 44, 44)] })).toEqual([
    'Boards is not top left',
  ])
  expect(canvas_problems({ ...sound, boards: [target(20, 20, 40, 40)] })).toEqual([
    'control 0 is under 44px',
  ])
  expect(canvas_problems({ ...sound, key: target(20, 1132, 160, 24) })).toEqual([
    'the canvas legend is back',
  ])
  expect(canvas_problems({ ...sound, surface: null })).toEqual(['the canvas is missing'])
})

test('the stage check passes the one canvas and names the old footer', () => {
  const screen = { width: 1440, height: 900 }
  const target = (left: number, top: number, width: number, height: number): Target => ({
    width,
    height,
    left,
    right: left + width,
    top,
    bottom: top + height,
  })
  const sound: StageSeen = {
    screen,
    footers_count: 0,
    surface: { x: 0, y: 0, width: 1440, height: 900 },
    pair: [target(1176, 20, 124, 44)],
    pair_pressed: true,
  }
  expect(stage_problems(sound)).toEqual([])
  const footed: StageSeen = {
    ...sound,
    footers_count: 1,
    surface: { x: 0, y: 0, width: 1440, height: 845 },
    pair: [target(16, 850, 95, 44)],
  }
  expect(stage_problems(footed)).toEqual([
    'a band lies under the canvas',
    'the canvas stops short of the bottom of the screen',
    'Open on iPad is not at the top right',
  ])
  expect(stage_problems({ ...sound, pair: [] })).toEqual(['0 Open on iPad buttons, not 1'])
  expect(stage_problems({ ...sound, pair_pressed: false })).toEqual([
    'a press on Open on iPad lands on something else',
  ])
  expect(stage_problems({ ...sound, pair: [target(1176, 20, 124, 40)] })).toEqual([
    'control 0 is under 44px',
  ])
  expect(stage_problems({ ...sound, surface: null })).toEqual(['the canvas is missing'])
})

test('Sends from the board link reach the agent; both screens show the drawing', async ({
  browser,
}, info) => {
  await board_linked(browser, async (board) => {
    const { root, file, cli, bound, stage, ipad, session, linked } = board
    const status = () => cli('status', '--session', session)
    await step('one pen stroke reaches the Mac', async () => {
      await draw(ipad)
      await expect.poll(() => status().shapes_count).toBe(1)
      await select_stroke(ipad)
    })
    await step(
      'a refused send keeps its words; words alone and the sketch both reach the agent',
      () => delivery(ipad, bound),
      step_long_ms,
    )
    const id = marker_write(root, bound, 'Request', 320)
    const selector = `.surface .tl-shape[data-shape-id="${id}"]`

    for (const page of [ipad, stage]) {
      await expect_label(page, selector, 'Request')
      await expect(page.locator('.print, .inspect, .bench, .print-bench')).toHaveCount(0)
      await expect(retired_controls(page)).toHaveCount(0)
    }

    await expect(chat_button(stage)).toHaveAccessibleName(/^Chat\W+no agent connected\W+2 new answers$/)
    await geometry_stage(stage, info, 'native-stage')
    await geometry_ipad(ipad, info, 'native-portrait')
    await ipad.setViewportSize(ipad_landscape)
    await geometry_ipad(ipad, info, 'native-landscape')
    await keyboard_geometry(ipad, info)
    expect(status()).toMatchObject({ protocol: whiteboard_protocol, shapes_count: 2 })
    const token = JSON.parse(fs.readFileSync(file, 'utf8')).token
    const snap = bound('scene', '--out', path.join(root, 'last'))
    expect(JSON.stringify({ linked, snap }).includes(token)).toBe(false)
  })
})

async function delivery(ipad: Page, bound: Cli) {
  await chat_open(ipad)
  const attach = selection_button(ipad)

  // Words alone need words: until there are some, Send stays quiet.
  await expect(attach).toHaveAttribute('aria-pressed', 'false')
  await field(ipad).fill('   ')
  await expect(send_ready(ipad)).toHaveCount(0)

  // Substitute a stale selection hash in transit. Keep the words and attachment, queue nothing.
  const question = 'Which way round is this?'
  await attach_shapes(ipad)
  await expect(attach).toHaveAccessibleName(/1 selected shape/)
  await field(ipad).fill(question)
  await ipad.route(
    '**/api/whiteboard/event/v2?*',
    (route) =>
      route.continue({
        postData: JSON.stringify({
          ...route.request().postDataJSON(),
          selection: { ...route.request().postDataJSON().selection, hash: '0'.repeat(16) },
        }),
      }),
    { times: 1 },
  )
  await send_button(ipad).click()
  await expect(ipad.locator('.chat__caption')).toContainText('Not sent: Selected shapes changed')
  await expect(field(ipad)).toHaveValue(question)
  await expect(attach).toHaveAttribute('aria-pressed', 'true')
  await expect(mine(ipad, question)).toHaveCount(0)
  expect(bound('poll').events).toEqual([])

  // The original pinned selection succeeds without the injected fault.
  await send_button(ipad).click()
  await expect(field(ipad)).toHaveValue('')
  await expect(attach).toHaveAttribute('aria-pressed', 'false')
  await expect(mine(ipad, question).getByRole('img', { name: /Selection · 1 shape/ })).toBeVisible()
  await expect(mine(ipad, question).locator('.chat__receipt')).toContainText('Queued on the Mac')
  const words = await words_alone(ipad, bound)
  await answered(ipad, bound, { question, words })
  await sketch_open(ipad)
}

// Words alone, sent with Return. Shift and Return is a new line; a key still being composed
// sends nothing; and typing never reaches the canvas behind.
async function words_alone(ipad: Page, bound: Cli): Promise<string> {
  const words = '  筆 📝\nr and d?  '
  await field(ipad).fill('d')
  await field(ipad).press('r')
  await field(ipad).press('Backspace')
  await field(ipad).press('Shift+Enter')
  await expect(field(ipad)).toHaveValue('d\n')
  await field(ipad).fill(words)
  await field(ipad).dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  expect(bound('poll').events).toHaveLength(1)
  await field(ipad).press('Enter')
  await expect(field(ipad)).toHaveValue('')
  await expect(mine(ipad, 'r and d?').locator('.chat__receipt')).toContainText('Queued on the Mac')
  await expect(mine(ipad, 'r and d?').locator('.chat__sketch')).toHaveCount(0)
  return words
}

type Sent = { question: string; words: string }

// The host sees both requests as they were sent, and its answers come back under each. A
// status line is shown at the foot while the agent works, and is never the answer.
async function answered(ipad: Page, bound: Cli, { question, words }: Sent) {
  const [drawn, alone] = bound('poll').events
  expect(drawn).toMatchObject({
    include_sketch: false,
    selected_shapes: [{ type: 'draw' }],
    text: question,
  })
  expect(alone).toMatchObject({ include_sketch: false, text: words })

  for (const event of [drawn, alone]) {
    expect(bound('ack', '--event', event.id, '--state', 'received').status).toBe('success')
  }

  const status = ['--state', 'working', '--message', 'Reading the sketch']
  expect(bound('ack', '--event', drawn.id, ...status).status).toBe('success')
  // What the agent is doing is written in its line just above the composer, one for each
  // request in hand, and nothing says it is working. The one only taken has a line with no
  // words.
  const place = ipad.locator('.chat__task')
  await expect(place).toHaveCount(2)
  await expect(place.first()).toHaveAttribute('data-work', 'working')
  await expect(place.first().getByRole('status')).toHaveText('Reading the sketch')
  await expect(place.last()).toHaveAttribute('data-work', 'taken')
  await expect(place.last().getByRole('status')).toHaveAccessibleName('Thinking')
  await expect(ipad.getByText('Agent is working')).toHaveCount(0)
  await expect(mine(ipad, question).locator('.chat__receipt')).not.toContainText('working')
  const reply = (id: string, message: string) =>
    bound('ack', '--event', id, '--state', 'updated', '--message', message).status
  expect(reply(drawn.id, 'It reads left to right.')).toBe('success')
  expect(reply(alone.id, 'Yes: R and D.')).toBe('success')
  await expect(answers(ipad, 'It reads left to right.')).toBeVisible()
  await expect(answers(ipad, 'Yes: R and D.')).toBeVisible()
  await expect(place).toHaveCount(0)
  await expect(answers(ipad, 'Reading the sketch')).toHaveCount(0)
  await expect(ipad.locator('.chat__answer[data-work="ended"]')).toHaveCount(2)

  // Read as they came, on screen: nothing is left unread. None of these drew anything.
  await expect(ipad.getByTestId('chat-unread')).toHaveCount(0)
  expect(bound('poll')).toMatchObject({ events: [], agent_revision: 0 })
}

type Box = { x: number; y: number; width: number; height: number }

// CSS transforms can leave fractional edges. Never excuse a whole pixel of clipped text.
const label_edge_tolerance_px = 0.5

function label_overflow_px(label: Box | null, pane: Box | null, viewport: Box): number {
  if (!label || !pane) return Infinity

  for (const box of [label, pane, viewport]) {
    if (!Object.values(box).every(Number.isFinite) || box.width <= 0 || box.height <= 0) {
      return Infinity
    }
  }

  return Math.max(
    0,
    Math.max(pane.x, viewport.x) - label.x,
    Math.max(pane.y, viewport.y) - label.y,
    label.x + label.width - Math.min(pane.x + pane.width, viewport.x + viewport.width),
    label.y + label.height - Math.min(pane.y + pane.height, viewport.y + viewport.height),
  )
}

test('label containment tolerates subpixels but rejects pane and viewport clipping', () => {
  const viewport = { x: 0, y: 0, width: 820, height: 1180 }
  const pane = { x: -20, y: 100, width: 600, height: 700 }
  const label = { x: -0.00001, y: 120, width: 90, height: 24 }
  expect(label_overflow_px(label, pane, viewport)).toBeLessThanOrEqual(label_edge_tolerance_px)

  // Inside the pane but offscreen; inside the viewport but clipped by the pane.
  for (const clipped of [
    { ...label, x: -1 },
    { ...label, y: 99 },
  ]) {
    expect(label_overflow_px(clipped, pane, viewport)).toBeGreaterThan(label_edge_tolerance_px)
  }
})

// A printed label, measured in the picture the canvas shows, wholly inside the canvas and the
// window.
async function expect_label(page: Page, selector: string, text: string) {
  const label = page.locator(selector).getByText(text, { exact: true })
  await expect(label).toBeVisible()
  const viewport = { x: 0, y: 0, ...page.viewportSize()! }
  await expect
    .poll(async () => {
      const [bounds, canvas] = await Promise.all([label.boundingBox(), surface(page).boundingBox()])
      return label_overflow_px(bounds, canvas, viewport)
    })
    .toBeLessThanOrEqual(label_edge_tolerance_px)
}

// Chromium on a desktop runner has no software keyboard. Drive its visualViewport contract while
// keeping the layout viewport fixed, and check that only the chat follows the inset: the
// composer moves up into what can still be seen, and the canvas is not resized.
async function keyboard_geometry(page: Page, info: TestInfo) {
  const composer = page.locator('.chat__composer')
  const canvas = surface(page)
  await chat_open(page)
  await field(page).fill('One\nTwo\nThree\nFour\nFive\nSix')
  const before = await canvas.boundingBox()
  const rested = await composer.boundingBox()
  const visible_px = page.viewportSize()!.height - 245
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, 'height', {
      configurable: true,
      value: innerHeight - 245,
    })
    visualViewport!.dispatchEvent(new Event('resize'))
  })
  const bottom = async () => {
    const box = await composer.boundingBox()
    return box!.y + box!.height
  }

  // The whole composer is in what the keyboard leaves in sight, and it moved up to get there.
  await expect.poll(bottom).toBeLessThanOrEqual(visible_px + 0.5)
  const lifted = await composer.boundingBox()
  expect(lifted!.y).toBeGreaterThanOrEqual(0)
  expect(lifted!.y).toBeLessThan(rested!.y)

  // Five lines of 24px and the field's own padding; the sixth line scrolls.
  expect((await field(page).boundingBox())!.height).toBe(140)
  expect(await field(page).evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  expect(await canvas.boundingBox()).toEqual(before)
  await info.attach('keyboard-inset', { body: await page.screenshot(), contentType: 'image/png' })
  await page.evaluate(() => {
    Reflect.deleteProperty(visualViewport!, 'height')
    visualViewport!.dispatchEvent(new Event('resize'))
  })

  // With the keyboard gone the composer is back where it rested.
  await expect.poll(() => composer.boundingBox()).toEqual(rested)
  await field(page).fill('')
  await sketch_open(page)
}
