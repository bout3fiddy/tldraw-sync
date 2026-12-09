// An agent sees what it drew: the Mac's stage renders the shapes it names, or one area, with
// the canvas itself, and tells the box each shape is drawn in. Words that wrap make a text
// shape as tall as its lines, and that is the height the box gives.

import { expect, test } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { png_decode } from '../src/server/png_scale'
import { stage_lent_idle_ms, stage_lent_url } from '../src/shared/board_render'
import { command, protocol, start_disposable } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

const words = 'Words that run on past the width they are given wrap onto lines of their own.'

function text_shape(key: string, index: string, y: number, text: string, width: number | null) {
  return {
    id: `shape:new-${key}`,
    typeName: 'shape',
    type: 'text',
    parentId: 'page:page',
    index,
    x: 0,
    y,
    rotation: 0,
    isLocked: false,
    opacity: 1,
    meta: {},
    props: {
      text,
      size: 'm',
      font: 'sans',
      color: 'black',
      textAlign: 'start',
      autoSize: width === null,
      scale: 1,
      w: width ?? 100,
    },
  }
}

const box = {
  id: 'shape:new-box',
  typeName: 'shape',
  type: 'geo',
  parentId: 'page:page',
  index: 'a3',
  x: 0,
  y: 300,
  rotation: 0,
  isLocked: false,
  opacity: 1,
  meta: {},
  props: {
    w: 200, h: 80, geo: 'rectangle', dash: 'solid', growY: 0, flipX: false, flipY: false,
    url: '', scale: 1, color: 'black', labelColor: 'black', fill: 'none', size: 'm',
    font: 'sans', align: 'middle', verticalAlign: 'middle', richText: { type: 'doc', content: [] },
  },
}

type Box = { x: number; y: number; w: number; h: number }
type Shape = Box & { id: string; type: string }

test('a host renders the shapes it drew and reads each drawn box', async ({ page }) => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'render-e2e-')))
  const root = path.join(parent, 'board')
  const binding = path.join(parent, 'binding.json')
  const cli = (...args: string[]) => command(root, ...args)
  const bound = (action: string, ...args: string[]) =>
    cli(`whiteboard-${action}`, '--binding', binding, ...args)
  fs.mkdirSync(root)

  // The link opens no browser here: the test opens the stage itself.
  const opener = path.join(root, process.platform === 'darwin' ? 'open' : 'xdg-open')
  fs.writeFileSync(opener, '#!/bin/sh\nexit 0\n', { mode: 0o700 })

  try {
    await start_disposable(root)
    const link = ['--protocol', protocol, '--owner', 'e2e', '--out', binding]
    const linked = cli('whiteboard-link', ...link)
    expect(linked.code, linked.message).toBe('linked')
    expect(bound('render', '--area=0,0,10,10', '--no-open')).toMatchObject({
      code: 'stage_closed',
      exit_code: 4,
    })

    const scene = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
    const adds = [
      text_shape('wrapped', 'a1', 0, words, 200),
      text_shape('line', 'a2', 200, 'One line', null),
      box,
    ]
    const edit = path.join(parent, 'edit.json')
    const body = { base_sequence: scene.base_sequence, adds, updates: [], deletes: [] }
    fs.writeFileSync(edit, JSON.stringify(body))
    const written = bound('edit', '--file', edit)
    expect(written.code, written.message).toBe('edit_written')
    const [wrapped, line, rectangle] = (written.minted as { id: string }[]).map(({ id }) => id)

    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(String(linked.stage_url))
    await expect(page.locator('.surface .tl-shape')).toHaveCount(3)

    const out = path.join(parent, 'shapes.png')
    const named = bound('render', '--shapes', [wrapped, line, rectangle].join(','), '--out', out)
    expect(named.code, named.message).toBe('render_saved')
    const shapes = new Map((named.shapes as Shape[]).map((shape) => [shape.id, shape]))
    const [text, one, rect] = [wrapped!, line!, rectangle!].map((id) => shapes.get(id)!)

    // Sharp for a box this small, and the picture is the box at that scale.
    expect(named.scale).toBe(2)
    expect(named.width).toBe(Math.floor(named.bounds.w * named.scale))
    expect(named.height).toBe(Math.floor(named.bounds.h * named.scale))
    const pixels = png_decode(new Uint8Array(fs.readFileSync(out)))!
    expect([pixels.width, pixels.height]).toEqual([named.width, named.height])

    // The wrapped words are as wide as they were given and several lines tall.
    expect(text.w).toBeCloseTo(200, 0)
    expect(text.h).toBeGreaterThan(one.h * 2)
    expect(rect).toMatchObject({ type: 'geo', x: 0, y: 300, w: 200, h: 80 })

    // Every box lies in the picture, and the wrapped words are drawn inside their own box.
    for (const shape of [text, one, rect]) {
      expect(shape.x).toBeGreaterThanOrEqual(named.bounds.x)
      expect(shape.y + shape.h).toBeLessThanOrEqual(named.bounds.y + named.bounds.h)
    }

    expect(ink_rows(pixels, named, text)).toBeGreaterThan(one.h * named.scale)

    // Words just written are what the next picture measures, with no wait for the stage.
    const now = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
    const record = now.records.find((r: { id: string }) => r.id === wrapped)
    const { richText: _, ...props } = record.props
    const longer = { ...record, props: { ...props, text: `${words} ${words}` } }
    const update = { record: longer, base_hash: now.hashes[wrapped!] }
    const longer_edit = { base_sequence: now.base_sequence, adds: [], updates: [update] }
    fs.writeFileSync(edit, JSON.stringify({ ...longer_edit, deletes: [] }))
    expect(bound('edit', '--file', edit).code).toBe('edit_written')
    const grown = bound('render', '--shapes', wrapped!, '--out', path.join(parent, 'grown.png'))
    expect(grown.shapes[0]).toMatchObject({ id: wrapped, w: text.w })
    expect(grown.shapes[0].h).toBeGreaterThan(text.h * 1.5)

    // Grown, the words now run over the shapes below them, and the picture holds those too.
    expect(grown.shapes.map((shape: Shape) => shape.id)).toEqual([wrapped, line, rectangle])

    // An area holds what meets it: here, only the rectangle.
    const area = bound('render', '--area=-20,290,240,100', '--out', path.join(parent, 'area.png'))
    expect(area).toMatchObject({ code: 'render_saved', scale: 2, width: 480, height: 200 })
    expect(area.bounds).toEqual({ x: -20, y: 290, w: 240, h: 100 })
    expect((area.shapes as Shape[]).map((shape) => shape.id)).toEqual([rectangle])

    expect(bound('render', '--shapes', 'shape:gone')).toMatchObject({
      code: 'unknown_shapes',
      missing: ['shape:gone'],
    })
    expect(bound('render', '--area=5000,5000,10,10').code).toBe('area_empty')
    await test.info().attach('shapes', { body: fs.readFileSync(out), contentType: 'image/png' })
  } finally {
    if (fs.existsSync(path.join(root, 'server.json'))) cli('stop')

    fs.rmSync(parent, { recursive: true, force: true })
  }
})

// How long the sync library's room keeps a connection that sends nothing.
const sync_idle_ms = 20_000

type Drawn = {
  root: string
  parent: string
  stage_url: string
  opened: string
  rectangle: string
  bound: (action: string, ...args: string[]) => any
}

// A board of its own with one rectangle drawn on it, and a stand-in for the Mac's `open` that
// opens nothing and keeps the address it was given.
async function board_drawn(run: (drawn: Drawn) => Promise<void>) {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'render-e2e-')))
  const root = path.join(parent, 'board')
  const binding = path.join(parent, 'binding.json')
  const opened = path.join(parent, 'opened')
  const cli = (...args: string[]) => command(root, ...args)
  const bound = (action: string, ...args: string[]) =>
    cli(`whiteboard-${action}`, '--binding', binding, ...args)
  fs.mkdirSync(root)

  for (const name of ['open', 'xdg-open']) {
    const opener = `#!/bin/sh\nprintf %s "$1" > '${opened}'\n`
    fs.writeFileSync(path.join(root, name), opener, { mode: 0o700 })
  }

  try {
    await start_disposable(root)
    const linked = cli('whiteboard-link', '--protocol', protocol, '--owner', 'e2e', '--out', binding)
    expect(linked.code, linked.message).toBe('linked')
    const scene = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
    const edit = path.join(parent, 'edit.json')
    const body = { base_sequence: scene.base_sequence, adds: [box], updates: [], deletes: [] }
    fs.writeFileSync(edit, JSON.stringify(body))
    const written = bound('edit', '--file', edit)
    expect(written.code, written.message).toBe('edit_written')
    const rectangle = String(written.minted[0].id)
    await run({ root, parent, stage_url: String(linked.stage_url), opened, rectangle, bound })
  } finally {
    if (fs.existsSync(path.join(root, 'server.json'))) cli('stop')

    fs.rmSync(parent, { recursive: true, force: true })
  }
}

// Chrome on the Mac treats a tab behind another as hidden: it runs none of its animation
// frames, and once the page has spent its small allowance of timer time, which the canvas's
// own redrawing does within a minute or two, its timers wait for seconds and a canvas is not
// given the idle moment it makes its PNG in. This holds a page the same way from the moment
// `stageHide` is called, each for longer than Chrome does, so that either alone outlasts the
// board's wait for a picture.
function hidden_tab() {
  const timeout = window.setTimeout.bind(window)
  const frame = window.requestAnimationFrame.bind(window)
  const interval = window.setInterval.bind(window)
  const blob = HTMLCanvasElement.prototype.toBlob
  let hidden = false

  // Chrome wakes a long-hidden page's timers once a minute. One set before the page hid is
  // held from the moment it hides.
  const ticking = (run: TimerHandler, wait_ms?: number, ...rest: unknown[]) =>
    interval(
      (...args: unknown[]) => (hidden || typeof run !== 'function' ? undefined : run(...args)),
      wait_ms,
      ...rest,
    )
  window.setInterval = ticking as typeof window.setInterval
  HTMLCanvasElement.prototype.toBlob = function (callback, ...rest) {
    blob.call(this, (made) => timeout(() => callback(made), hidden ? 6000 : 0), ...rest)
  }
  const held = (run: TimerHandler, wait_ms?: number, ...rest: unknown[]) =>
    timeout(run, (wait_ms ?? 0) + (hidden ? 3000 : 0), ...rest)
  window.setTimeout = held as typeof window.setTimeout
  window.requestAnimationFrame = (run) => (hidden ? 0 : frame(run))
  Object.defineProperty(document, 'hidden', { get: () => hidden })
  Object.defineProperty(document, 'visibilityState', {
    get: () => (hidden ? 'hidden' : 'visible'),
  })
  Object.assign(window, {
    stageHide: () => {
      hidden = true
      document.dispatchEvent(new Event('visibilitychange'))
    },
  })
}

test('a stage in a hidden tab, its timers held, still renders in time', async ({ page }) => {
  await board_drawn(async ({ parent, stage_url, rectangle, bound }) => {
    let connections = 0
    page.on('websocket', () => (connections += 1))
    await page.addInitScript(hidden_tab)
    await page.goto(stage_url)
    await expect(page.locator('.surface .tl-shape')).toHaveCount(1)
    await page.evaluate(() => (window as unknown as { stageHide: () => void }).stageHide())

    // Drawn on and asked again and again, as an agent drawing and looking does: every picture
    // comes, and each is of the drawing as the edit before it left it.
    for (let asked = 1; asked <= 3; asked += 1) {
      const scene = JSON.parse(fs.readFileSync(bound('scene').scene_path, 'utf8'))
      const record = scene.records.find((r: { id: string }) => r.id === rectangle)
      const update = { record: { ...record, x: asked * 100 }, base_hash: scene.hashes[rectangle] }
      const edit = path.join(parent, 'move.json')
      const body = { base_sequence: scene.base_sequence, adds: [], updates: [update], deletes: [] }
      fs.writeFileSync(edit, JSON.stringify(body))
      expect(bound('edit', '--file', edit).code).toBe('edit_written')

      const out = path.join(parent, `hidden-${asked}.png`)
      const picture = bound('render', '--shapes', rectangle, '--no-open', '--out', out)
      expect(picture.code, picture.message).toBe('render_saved')
      const moved = { id: rectangle, type: 'geo', x: asked * 100, y: 300, w: 200, h: 80 }
      expect(picture.shapes).toEqual([moved])
    }

    // The board lets go of a connection that has not pinged for twenty seconds, and the ping
    // is an interval. Past that, the stage is on the connection it opened with, and answers.
    await page.waitForTimeout(sync_idle_ms + 5_000)
    expect(connections).toBe(1)
    expect(bound('render', '--shapes', rectangle, '--no-open').code).toBe('render_saved')
  })
})

// The two minutes a stage on loan waits are six seconds here: every long wait of the page is a
// twentieth of itself.
const lent_idle_ms = stage_lent_idle_ms / 20

function long_waits_short() {
  const timeout = window.setTimeout.bind(window)
  const short = (run: TimerHandler, wait_ms?: number, ...rest: unknown[]) =>
    timeout(run, (wait_ms ?? 0) >= 60_000 ? (wait_ms ?? 0) / 20 : wait_ms, ...rest)
  window.setTimeout = short as typeof window.setTimeout
}

test('a stage an agent opened closes itself after its last picture', async ({ page, context }) => {
  await board_drawn(async ({ root, parent, stage_url, opened, rectangle, bound }) => {
    const render = (...flags: string[]) =>
      bound('render', '--shapes', rectangle, '--out', path.join(parent, 'lent.png'), ...flags)

    // Linking opened a stage for the person, at the plain address. None is open now, so the
    // command opens one itself, at an address that says an agent did.
    expect(fs.readFileSync(opened, 'utf8')).toBe(stage_url)
    fs.rmSync(opened)
    const args = ['whiteboard-render', '--binding', path.join(parent, 'binding.json')]
    const first = ['--shapes', rectangle, '--out', path.join(parent, 'first.png'), '--json']
    const child = spawn(process.env.BUN ?? 'bun', ['src/cli/main.ts', ...args, ...first], {
      env: { ...process.env, BOARD_DATA_DIR: root, PATH: `${root}:${process.env.PATH}` },
      stdio: ['ignore', 'pipe', 'inherit'],
    })
    let printed = ''
    child.stdout.on('data', (chunk) => (printed += String(chunk)))
    const exited = once(child, 'close')
    await expect.poll(() => fs.existsSync(opened)).toBe(true)
    const address = fs.readFileSync(opened, 'utf8')
    expect(address).toBe(stage_lent_url(stage_url))

    // A browser lets a page close a tab that has shown nothing else, as one opened on the
    // address has not. A test's own page has shown a blank one first, so this stage is opened
    // from it.
    await context.addInitScript(long_waits_short)
    const arriving = context.waitForEvent('page')
    await page.evaluate((url) => void window.open(url), address)
    const stage = await arriving
    await exited
    expect(JSON.parse(printed).code, printed).toBe('render_saved')

    // The mark is gone from the address: reloaded by the person, the page would be theirs.
    expect(new URL(stage.url()).search).toBe('')

    // Each picture asked keeps it a while longer: open still, well past its first wait.
    const closed = stage.waitForEvent('close', { timeout: lent_idle_ms * 3 })
    await page.waitForTimeout(lent_idle_ms * 0.7)
    expect(render('--no-open').code).toBe('render_saved')
    await page.waitForTimeout(lent_idle_ms * 0.7)
    expect(stage.isClosed()).toBe(false)
    await closed
    await expect.poll(() => render('--no-open').code).toBe('stage_closed')
  })
})

test('a stage an agent opened stays once the person has touched it', async ({ page }) => {
  await board_drawn(async ({ parent, stage_url, rectangle, bound }) => {
    await page.addInitScript(long_waits_short)
    await page.goto(stage_lent_url(stage_url))
    await expect(page.locator('.surface .tl-shape')).toHaveCount(1)
    await page.mouse.click(300, 300)
    await page.waitForTimeout(lent_idle_ms * 2)
    expect(page.isClosed()).toBe(false)
    const out = path.join(parent, 'kept.png')
    const picture = bound('render', '--shapes', rectangle, '--no-open', '--out', out)
    expect(picture.code, picture.message).toBe('render_saved')
  })
})

// How many rows of the picture, within a shape's box, hold dark ink.
function ink_rows(
  pixels: NonNullable<ReturnType<typeof png_decode>>,
  picture: { bounds: Box; scale: number },
  shape: Box,
): number {
  const to_px = (page: number, origin: number) => Math.round((page - origin) * picture.scale)
  const left = to_px(shape.x, picture.bounds.x)
  const right = to_px(shape.x + shape.w, picture.bounds.x)
  const top = to_px(shape.y, picture.bounds.y)
  const bottom = to_px(shape.y + shape.h, picture.bounds.y)
  let rows = 0

  for (let y = Math.max(0, top); y < Math.min(pixels.height, bottom); y++) {
    for (let x = Math.max(0, left); x < Math.min(pixels.width, right); x++) {
      const at = (y * pixels.width + x) * 4
      const dark = pixels.rgba[at]! < 96 && pixels.rgba[at + 1]! < 96 && pixels.rgba[at + 2]! < 96

      if (dark) {
        rows += 1
        break
      }
    }
  }

  return rows
}
