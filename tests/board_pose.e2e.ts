// A script moves shapes on one screen as a finger drags, and the drawing hears only of where
// they are let go. The Pencil still writes on a shape a finger can drag, two fingers still move
// the canvas, the Mac's hand drags without panning, and nothing a script moved stays moved when
// it stops, fails, ends or is changed. A touch on any part of a drawing starts its script, and a
// tap on the paper stops it.

import { expect, test, type Page } from '@playwright/test'
import { canvas_editor } from './canvas_editor'
import {
  by_text,
  fit,
  label,
  painted,
  paper,
  run,
  seed,
  stop,
  tap_paper,
  tap_shape,
  type Json,
} from './script_board'
import { board_linked, stroke, type Linked } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

type Point = { x: number; y: number }

// Target follows a finger that is on Target or on Button, and Extra turns as it goes.
const slider = `
let at = {}
let from = null
board.on('scene', (shapes) => {
  at = Object.fromEntries(shapes.map((shape) => [shape.text, shape]))
  board.grab([at.Target.id, at.Button.id])
  board.label(at.Script.id, 'Saved at ' + Math.round(at.Target.x))
})
board.on('drag', async ({ id, phase, x, y }) => {
  if (phase === 'start') from = { x, y }
  if (phase === 'cancel') {
    board.pose([{ id: at.Target.id }, { id: at.Extra.id }])
    return board.label(at.Button.id, 'Cancelled')
  }
  const to = { id: at.Target.id, x: x - 60, y: y - 40 }
  board.pose([to, { id: at.Extra.id, rotation: 0.5 }])
  board.label(at.Target.id, phase === 'move' ? 'Moving' : phase)
  if (phase !== 'end') return
  const done = await board.edit({ update: [to] })
  const still = x === from.x && y === from.y
  board.label(at.Button.id, (done.ok ? 'Kept' : 'Not kept') + (still ? ' still' : ' moved'))
})`

const middle = async (page: Page, scene: Json, name: string): Promise<Point> => {
  const box = (await painted(page, scene, name).boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}
const far = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)

// Painted with its middle at a place on the screen, once the frame that puts it there is drawn.
const settles = (page: Page, scene: Json, name: string, at: Point) =>
  expect.poll(async () => far(await middle(page, scene, name), at)).toBeLessThan(1.5)
const camera = async (page: Page) =>
  (await canvas_editor(page)).evaluate((editor) => JSON.stringify(editor.getCamera()))

// Where the drawing has a shape on this screen, whatever a script shows.
const drawn_at = async (page: Page, scene: Json, name: string): Promise<Point> =>
  (await canvas_editor(page)).evaluate((editor, id) => {
    const { x, y } = editor.pageToScreen(editor.getShapePageBounds(id)!.center)
    return { x, y }
  }, by_text(scene, name).id)
const ink = async (page: Page) =>
  (await canvas_editor(page)).evaluate(
    (editor) => editor.getCurrentPageShapes().filter((shape) => shape.type === 'draw').length,
  )

// Fingers on the iPad's glass, at most two, held for as long as the test wants.
async function fingers(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  const send = (type: string, at: Point[]) =>
    cdp.send('Input.dispatchTouchEvent', {
      type: type as 'touchStart',
      touchPoints: at.map(({ x, y }, index) => ({ x, y, id: index + 1 })),
    })
  return {
    down: (...at: Point[]) => send('touchStart', at),
    move: async (from: Point[], to: Point[]) => {
      for (let step = 1; step <= 8; step += 1) {
        const part = (a: number, b: number) => a + ((b - a) * step) / 8
        await send('touchMove', from.map((a, index) => {
          const b = to[index]!
          return { x: part(a.x, b.x), y: part(a.y, b.y) }
        }))
      }
    },
    up: () => send('touchEnd', []),
  }
}

test('a finger drags a shape on one screen, and where it is let go is kept', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'a finger beside the Pencil needs Chromium input')
  await board_linked(browser, async (board) => {
    const { ipad, stage } = board
    const cli = seed(board, slider)
    const scene = cli.read()
    const id = (name: string) => by_text(scene, name).id
    await fit(ipad, scene)
    await tap_shape(ipad, scene, 'Script')
    await expect(label(ipad, 'Saved at 200')).toBeVisible()
    const view = await camera(ipad)
    const target = await middle(ipad, scene, 'Target')
    const button = await middle(ipad, scene, 'Button')
    const on_stage = await middle(stage, scene, 'Target')
    const hand = await fingers(ipad)

    // Held and moving: the shape is under the finger, its words beside it, and the board has
    // not been told, nor the other screen, nor the view moved.
    const to = { x: target.x + 60, y: target.y + 170 }
    await hand.down(target)
    await hand.move([target], [to])
    await expect(label(ipad, 'Moving')).toBeVisible()
    await settles(ipad, scene, 'Target', to)
    const words = (await label(ipad, 'Moving').boundingBox())!
    expect(words.y).toBeGreaterThan(to.y)
    expect(far({ x: words.x, y: words.y }, to)).toBeLessThan(120)
    expect(await painted(ipad, scene, 'Extra').evaluate((e) => e.style.rotate)).toBe('0.5rad')
    expect(cli.read().hashes).toEqual(scene.hashes)
    expect(await middle(stage, scene, 'Target')).toEqual(on_stage)
    await ipad.screenshot({ path: test.info().outputPath('dragging.png') })

    // Let go: kept in the drawing as one step, and the other screen has it.
    await hand.up()
    await expect(label(ipad, 'Kept moved')).toBeVisible()
    await expect.poll(() => by_text(cli.read(), 'Target').y).toBeGreaterThan(100)
    await expect
      .poll(async () => far(await middle(stage, scene, 'Target'), on_stage))
      .toBeGreaterThan(40)
    expect(far(await middle(ipad, scene, 'Target'), to)).toBeLessThan(1.5)
    expect(await painted(ipad, scene, 'Target').evaluate((e) => e.style.translate)).toBe('')
    expect(await camera(ipad)).toBe(view)
    expect(by_text(cli.read(), 'Extra').rotation).toBe(0)

    // Undo takes that place back, and the shape is shown where the drawing has it.
    await ipad.getByRole('button', { name: 'Undo', exact: true }).click()
    await settles(ipad, scene, 'Target', target)

    // A still press is a start and an end. A press on the shape that stays put drags the other.
    await hand.down(button)
    await hand.up()
    await expect(label(ipad, 'Kept still')).toBeVisible()
    await settles(ipad, scene, 'Target', button)

    // A change made elsewhere is where the shape now is, whatever the script had shown.
    const now = cli.read()
    const record = { ...by_text(now, 'Target'), x: 200, y: 300 }
    const updates = [{ record, base_hash: now.hashes[id('Target')] }]
    expect(cli.edit(now, { updates }).code).toBe('edit_written')
    await expect(label(ipad, 'Saved at 200')).toBeVisible()
    const zoom = await (await canvas_editor(ipad)).evaluate((editor) => editor.getZoomLevel())
    const there = { x: target.x, y: target.y + (300 - by_text(scene, 'Target').y) * zoom }
    await settles(ipad, scene, 'Target', there)
  })
})

test('the Pencil writes on a shape a finger can drag, and two fingers move the canvas', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'a finger beside the Pencil needs Chromium input')
  await board_linked(browser, async (board) => {
    const { ipad } = board
    const cli = seed(board, slider)
    const scene = cli.read()
    await fit(ipad, scene)
    await tap_shape(ipad, scene, 'Script')
    await expect(label(ipad, 'Saved at 200')).toBeVisible()
    const target = await middle(ipad, scene, 'Target')
    const view = await camera(ipad)
    const hand = await fingers(ipad)

    // The Pencil, begun on the shape: ink, and the shape stays.
    await stroke(ipad, target, { x: 12, y: 30 })
    await expect.poll(() => ink(ipad)).toBe(1)
    expect(far(await middle(ipad, scene, 'Target'), target)).toBeLessThan(1)

    // The hand that rests while it writes drags nothing, nor just after.
    await hand.down(target)
    await hand.move([target], [{ x: target.x + 80, y: target.y + 80 }])
    await hand.up()
    expect(far(await middle(ipad, scene, 'Target'), target)).toBeLessThan(1)
    await ipad.waitForTimeout(1600)

    // Two fingers down together on it: the canvas moves, and the script hears of nothing.
    const pair = [target, { x: target.x + 70, y: target.y }]
    const lower = pair.map(({ x, y }) => ({ x, y: y + 90 }))
    await hand.down(...pair)
    await hand.move(pair, lower)
    await hand.up()
    await expect.poll(() => camera(ipad)).not.toBe(view)
    await expect(label(ipad, 'Cancelled')).toHaveCount(0)
    await ipad.waitForTimeout(200)

    // One finger already dragging, and a second put down: cancelled, the shape back in its
    // place, and the canvas takes both.
    const moved = await middle(ipad, scene, 'Target')
    const begun = { x: moved.x + 50, y: moved.y + 50 }
    const before = await camera(ipad)
    await hand.down(moved)
    await hand.move([moved], [begun])
    await expect(label(ipad, 'Moving')).toBeVisible()
    const both = [begun, { x: begun.x + 80, y: begun.y }]
    await hand.down(...both)
    await expect(label(ipad, 'Cancelled')).toBeVisible()
    await hand.move(both, both.map(({ x, y }) => ({ x, y: y - 100 })))
    await hand.up()
    await expect.poll(() => camera(ipad)).not.toBe(before)

    // And with the Pencil: it writes, and the drag is over.
    await ipad.waitForTimeout(200)
    await hand.down(await middle(ipad, scene, 'Target'))
    const held = await middle(ipad, scene, 'Target')
    await hand.move([held], [{ x: held.x + 40, y: held.y }])
    await stroke(ipad, { x: held.x, y: held.y + 200 }, { x: 12, y: 20 })
    await expect.poll(() => ink(ipad)).toBe(2)
    await hand.up()
    await settles(ipad, scene, 'Target', held)
    expect(by_text(cli.read(), 'Target')).toEqual(by_text(scene, 'Target'))
  })
})

test("the Mac's hand drags what a script grabs, pans beside it, and keeps nothing", async ({
  browser,
}) => {
  await board_linked(browser, async (board) => {
    const { stage } = board
    const cli = seed(board, slider)
    const scene = cli.read()
    await expect(painted(stage, scene, 'Script')).toBeVisible()
    await stage.waitForTimeout(400)
    await tap_shape(stage, scene, 'Script', false)
    await expect(label(stage, 'Saved at 200')).toBeVisible()
    const view = await camera(stage)
    const target = await middle(stage, scene, 'Target')
    const drag = async (from: Point, by: Point) => {
      await stage.mouse.move(from.x, from.y)
      await stage.mouse.down()
      await stage.mouse.move(from.x + by.x, from.y + by.y, { steps: 6 })

      // Held still before it lifts, or the canvas glides on, and how far is chance.
      await stage.waitForTimeout(250)
      await stage.mouse.up()
    }

    // It follows the hand, and stays there: this screen makes no edits, and the script says so.
    const to = { x: target.x + 30, y: target.y + 120 }
    await drag(target, { x: 30, y: 120 })
    await expect(label(stage, 'Not kept moved')).toBeVisible()
    await settles(stage, scene, 'Target', to)
    expect(await camera(stage)).toBe(view)
    expect(cli.read().hashes).toEqual(scene.hashes)

    // It is taken hold of where it is shown, and not where the drawing has it.
    await drag(target, { x: 0, y: 40 })
    expect(await camera(stage)).not.toBe(view)
    const shown = await middle(stage, scene, 'Target')
    await drag(shown, { x: -40, y: 10 })
    const last = { x: shown.x - 40, y: shown.y + 10 }
    await settles(stage, scene, 'Target', last)

    // Regression: let go off the canvas, the hand's next press there went unheard.
    const off = (await stage.locator('.corner button').last().boundingBox())!
    await drag(last, { x: off.x + off.width / 2 - last.x, y: off.y + off.height / 2 - last.y })
    const let_go = await camera(stage)
    await drag(await drawn_at(stage, scene, 'Script'), { x: 0, y: 30 })
    expect(await camera(stage)).not.toBe(let_go)

    // Stopped, it is where the drawing has it, and the hand pans from there again.
    const extra = painted(stage, scene, 'Extra')
    expect(await extra.evaluate((element) => element.style.rotate)).toBe('0.5rad')
    await tap_paper(stage, false)
    await expect(stop(stage)).toHaveCount(0)
    await expect.poll(() => extra.evaluate((element) => element.style.rotate)).toBe('')
    const home = await drawn_at(stage, scene, 'Target')
    await settles(stage, scene, 'Target', home)
    const at_rest = await camera(stage)
    await drag(home, { x: 0, y: 30 })
    expect(await camera(stage)).not.toBe(at_rest)
  })
})

// Target is shown three times as wide and faded, Extra turned and half its size. Button puts both
// back.
const stretch = `
let at = {}
const named = (id) => Object.keys(at).find((name) => at[name].id === id)
board.on('scene', (shapes) => {
  at = Object.fromEntries(shapes.map((shape) => [shape.text, shape]))
  board.grab(at.Target.id)
  board.pose([
    { id: at.Target.id, scale: { x: 3, y: 1 }, opacity: 0.4 },
    { id: at.Extra.id, rotation: 0.5, scale: 0.5 },
  ])
})
board.on('tap', ({ id }) => {
  if (id === at.Button.id) board.pose([{ id: at.Target.id }, { id: at.Extra.id }])
  board.label(at.Script.id, 'Tapped ' + named(id))
})
board.on('drag', ({ phase, x }) => board.label(at.Target.id, phase + ' at ' + Math.round(x)))`

// On the iPad by a finger, and on the Mac by its hand, which WebKit can give as well.
for (const on_ipad of [true, false]) {
  const screen = on_ipad ? 'the iPad' : 'the Mac'

  test(`a shape stretched and faded is touched where and as it is shown, on ${screen}`, async ({
    browser,
    browserName,
  }) => {
    test.skip(on_ipad && browserName === 'webkit', 'a finger beside the Pencil needs Chromium')
    await board_linked(browser, async (board) => {
      const page = on_ipad ? board.ipad : board.stage
      const cli = seed(board, stretch)
      const scene = cli.read()
      await stretch_try(page, scene, on_ipad)
      expect(cli.read().hashes).toEqual(scene.hashes)
    })
  })
}

async function stretch_try(page: Page, scene: Json, on_ipad: boolean) {
  const target = painted(page, scene, 'Target')
  const extra = painted(page, scene, 'Extra')
  const press = (at: Point) =>
    on_ipad ? page.touchscreen.tap(at.x, at.y) : page.mouse.click(at.x, at.y)
  // The element is moved, turned and faded, and what is in it stretched.
  const style = (of: typeof target) =>
    of.evaluate((element) => {
      const inner = element.querySelector<SVGElement>(':scope > .tl-svg-container')!
      return [inner.style.scale, element.style.rotate, element.style.filter].join(' | ')
    })
  const body = target.locator('.tl-svg-container').first()
  await expect(painted(page, scene, 'Script')).toBeVisible()
  await page.waitForTimeout(400)
  const editor = await canvas_editor(page)
  await editor.evaluate((editor) => {
    editor.setCamera({ x: 40, y: 0, z: 1 }, { immediate: true })
  })
  const drawn = (await body.boundingBox())!
  await tap_shape(page, scene, 'Script', on_ipad)
  await expect.poll(() => style(target)).toBe('3 1 | 0rad | opacity(0.4)')

  // Stretched from its corner along its own side, as tall as it was, and faded.
  const shown = (await body.boundingBox())!
  expect(shown.width / drawn.width).toBeCloseTo(3, 1)
  expect(shown.height).toBeCloseTo(drawn.height, 0)
  expect(far({ x: shown.x, y: shown.y }, { x: drawn.x, y: drawn.y })).toBeLessThan(1.5)
  expect(await target.evaluate((e) => getComputedStyle(e).filter)).toBe('opacity(0.4)')
  const [scale, rotate] = (await style(extra)).split(' | ')
  expect(scale).toMatch(/^0\.5( 0\.5)?$/)
  expect(Number.parseFloat(rotate!)).toBeCloseTo(0.5, 6)
  await page.screenshot({ path: test.info().outputPath('stretched.png') })

  // Between Target and Extra, where only the stretch is: a tap and a still press are on Target.
  const gap = await editor.evaluate((editor) => {
    const { x, y } = editor.pageToScreen({ x: 360, y: 240 })
    return { x, y }
  })
  await press(gap)
  await expect(label(page, 'Tapped Target')).toBeVisible()
  await expect(label(page, /^end at 3[56]\d$/)).toBeVisible()

  // And a drag from there is Target's, told in the drawing's terms, and moves no view.
  const view = await camera(page)
  const to = { x: gap.x + 40, y: gap.y }

  if (on_ipad) {
    const hand = await fingers(page)
    await hand.down(gap)
    await hand.move([gap], [to])
    await expect(label(page, /^move at /)).toBeVisible()
    await hand.up()
  } else {
    await page.mouse.move(gap.x, gap.y)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y, { steps: 6 })
    await expect(label(page, /^move at /)).toBeVisible()
    await page.mouse.up()
  }

  await expect(label(page, /^end at /)).toBeVisible()
  const told = Number((await label(page, /^end at /).textContent())!.slice('end at '.length))
  expect(Math.abs(told - 400)).toBeLessThan(3)
  expect(await camera(page)).toBe(view)

  // {id} alone puts all of it back, and where the stretch was is paper again: a tap there
  // stops the script.
  await tap_shape(page, scene, 'Button', on_ipad)
  await expect.poll(() => style(target)).toBe(' |  | ')
  await expect.poll(() => style(extra)).toBe(' |  | ')
  const home = { x: drawn.x + drawn.width / 2, y: drawn.y + drawn.height / 2 }
  await settles(page, scene, 'Target', home)
  await press(gap)
  await expect(stop(page)).toHaveCount(0)
}

// A line the drawing has turned, turned another way and twice as long from its first point, as a
// program shows a string pulled by its far end.
const pulled = `
let line = null
board.on('scene', (shapes) => {
  line = shapes.find((shape) => shape.meta.name === 'string')
  board.pose({ id: line.id, rotation: -0.3, scale: { x: 2, y: 1 } })
})
board.on('tap', ({ id }) => board.label(line.id, id === line.id ? 'Tapped string' : 'Tapped'))`

const string_line = (scene: Json) => ({
  ...by_text(scene, 'Button'),
  id: 'shape:new-string',
  type: 'line',
  index: 'a6',
  x: 100,
  y: 420,
  rotation: 0.6,
  meta: { name: 'string' },
  props: {
    color: 'black',
    dash: 'solid',
    size: 's',
    spline: 'line',
    scale: 1,
    points: {
      a1: { id: 'a1', index: 'a1', x: 0, y: 0 },
      a2: { id: 'a2', index: 'a2', x: 150, y: 0 },
    },
  },
})

for (const on_ipad of [true, false]) {
  const screen = on_ipad ? 'the iPad' : 'the Mac'

  test(`a line turned by the drawing is stretched along itself as posed, on ${screen}`, async ({
    browser,
    browserName,
  }) => {
    test.skip(on_ipad && browserName === 'webkit', 'a finger beside the Pencil needs Chromium')
    await board_linked(browser, async (board) => {
      const page = on_ipad ? board.ipad : board.stage
      const cli = seed(board, pulled)
      const seeded = cli.read()
      const written = cli.edit(seeded, { adds: [string_line(seeded)] })
      expect(written.code, written.message).toBe('edit_written')
      const scene = cli.read()
      await string_try(page, scene, on_ipad)
      expect(cli.read().hashes).toEqual(scene.hashes)
    })
  })
}

async function string_try(page: Page, scene: Json, on_ipad: boolean) {
  const id = scene.records.find((record: Json) => record.meta?.name === 'string').id
  await expect(painted(page, scene, 'Script')).toBeVisible()
  await page.waitForTimeout(400)
  const editor = await canvas_editor(page)
  await editor.evaluate((editor) => {
    editor.setCamera({ x: 40, y: -100, z: 1 }, { immediate: true })
  })
  const shown = () =>
    editor.evaluate((editor, id) => {
      const shape = document.querySelector(`.surface .tl-shape[data-shape-id="${id}"]`)!
      const { left, right, top, bottom } = shape.querySelector('path')!.getBoundingClientRect()
      const inner = shape.querySelector<SVGElement>(':scope > .tl-svg-container')!
      const at = (x: number, y: number) => {
        const { x: left, y: top } = editor.pageToScreen({ x, y })
        return { x: left, y: top }
      }
      const first = at(100, 420)
      const end = at(100 + 300 * Math.cos(-0.3), 420 + 300 * Math.sin(-0.3))
      const off = Math.max(
        ...[left - first.x, bottom - first.y, right - end.x, top - end.y].map(Math.abs),
      )
      const { style } = shape as HTMLElement
      const posed = [inner.style.scale, inner.style.translate, style.translate, style.rotate]
      return { off, end, first, posed: posed.join('') }
    }, id)

  // Its ends are where the pose puts them: the first where it was, the far one beyond.
  await tap_shape(page, scene, 'Script', on_ipad)
  await expect.poll(async () => (await shown()).off).toBeLessThan(2)
  await page.screenshot({ path: test.info().outputPath('pulled.png') })

  // A touch near the far end, where the drawing has no line, is on the line.
  const { first, end } = await shown()
  const near = { x: first.x + (end.x - first.x) * 0.9, y: first.y + (end.y - first.y) * 0.9 }

  if (on_ipad) await page.touchscreen.tap(near.x, near.y)
  else await page.mouse.click(near.x, near.y)

  await expect(label(page, 'Tapped string')).toBeVisible()

  // Stopped, nothing of the pose is left on it or in it.
  await tap_paper(page, on_ipad)
  await expect(stop(page)).toHaveCount(0)
  await expect.poll(async () => (await shown()).posed).toBe('')
}

// Extra goes round and round above the others, until Button says how the script ends.
const orbit = (end: string) => `
let at = {}
let turn = 0
board.on('scene', (shapes) => { at = Object.fromEntries(shapes.map((s) => [s.text, s])) })
setInterval(() => {
  if (!at.Extra) return
  turn += 0.05
  board.pose({ id: at.Extra.id, x: 400 + 100 * Math.cos(turn), y: -100 + 100 * Math.sin(turn) })
}, 16)
let hidden = false
board.on('tap', ({ id }) => {
  if (id === at.Button.id) { ${end} }
  if (id !== at.Target.id) return
  hidden = !hidden
  if (hidden) board.hide(at.Extra.id)
  else board.show(at.Extra.id)
})`

test('what a script moves is painted as it goes, and is put back however it ends', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'finger taps beside the Pencil need Chromium input')
  await board_linked(browser, async (board) => {
    const { ipad } = board
    const cli = seed(board, orbit('board.end()'))
    const scene = cli.read()
    await fit(ipad, scene)
    const extra = painted(ipad, scene, 'Extra')
    const home = await middle(ipad, scene, 'Extra')
    const pose = () => extra.evaluate((element) => element.style.translate)
    const begins = async () => {
      await tap_shape(ipad, scene, 'Script')
      await expect.poll(pose).not.toBe('')
      const was = await pose()
      await expect.poll(pose).not.toBe(was)
    }
    const at_home = async () => {
      await expect.poll(pose).toBe('')
      expect(far(await middle(ipad, scene, 'Extra'), home)).toBeLessThan(1)
    }
    const rewrite = (source: string) => {
      const now = cli.read()
      const script = by_text(now, 'Script')
      const record = { ...script, meta: { ...script.meta, script: { source } } }
      const updates = [{ record, base_hash: now.hashes[script.id] }]
      expect(cli.edit(now, { updates }).code).toBe('edit_written')
    }

    // It moves at the pace the screen draws, and the canvas's own records have no part in it:
    // what listens for a person's changes, as Undo and a take of their talk do, hears nothing.
    await begins()
    const editor = await canvas_editor(ipad)
    const second = await editor.evaluate(async (editor, id) => {
      const places = new Set<string>()
      let changes = 0
      const unlisten = editor.store.listen(() => (changes += 1), { scope: 'document' })
      const element = document.querySelector<HTMLElement>(`.surface [data-shape-id="${id}"]`)!
      const until = performance.now() + 1000

      while (performance.now() < until) {
        await new Promise(requestAnimationFrame)
        places.add(element.style.translate)
      }

      unlisten()
      return { places: places.size, changes }
    }, by_text(scene, 'Extra').id)
    expect(second.places).toBeGreaterThan(25)
    expect(second.changes).toBe(0)
    expect(cli.read().hashes).toEqual(scene.hashes)

    // Painted where it is shown also when the canvas makes it anew.
    await tap_shape(ipad, scene, 'Target')
    await expect(extra).toHaveCount(0)
    await tap_shape(ipad, scene, 'Target')
    await expect(extra).toHaveCount(1)
    await expect.poll(pose).not.toBe('')

    // And when its own place is below the screen, where the canvas leaves a shape unpainted.
    const display = await editor.evaluate(
      async (editor, ids) => {
        const camera = editor.getCamera()
        const { y } = editor.pageToViewport({ x: 0, y: 200 })
        const down = editor.getViewportScreenBounds().h + 40 - y
        editor.setCamera({ ...camera, y: camera.y + down / camera.z })
        await new Promise((done) => setTimeout(done, 200))
        const shown = ids.map((id) => {
          const element = document.querySelector(`.surface [data-shape-id="${id}"]`)!
          return getComputedStyle(element).display
        })
        editor.setCamera(camera)
        return shown
      },
      [by_text(scene, 'Extra').id, by_text(scene, 'Target').id],
    )
    expect(display).toEqual(['block', 'none'])

    // Ended by itself, by the person, by a failure and by being changed.
    await tap_shape(ipad, scene, 'Button')
    await expect(stop(ipad)).toHaveCount(0)
    await at_home()
    await begins()
    await tap_paper(ipad)
    await at_home()
    rewrite(orbit('throw new Error("boom")'))
    await begins()
    await tap_shape(ipad, scene, 'Button')
    await expect(ipad.getByRole('button', { name: /^Script failed: boom/ })).toBeVisible()
    await at_home()
    rewrite(orbit('null'))
    await begins()
    rewrite(orbit('undefined'))
    await at_home()
    expect(by_text(cli.read(), 'Extra')).toEqual(by_text(scene, 'Extra'))
  })
})

const carrier = `
let group = null
let from = null
let by = { x: 0, y: 0 }
board.on('scene', (shapes) => {
  group = shapes.find((shape) => shape.type === 'group')
  if (group) board.grab(group.id)
  board.label(shapes.find((shape) => shape.text === 'Script').id, group ? 'Grouped' : 'Apart')
})
board.on('drag', ({ phase, x, y }) => {
  if (phase === 'start') from = { x: x - by.x, y: y - by.y }
  by = { x: x - from.x, y: y - from.y }
  board.pose({ id: group.id, x: group.x + by.x, y: group.y + by.y })
})`

test('a group is moved with all that is in it, and taken hold of by any of it', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'a finger beside the Pencil needs Chromium input')
  await board_linked(browser, async (board) => {
    const { ipad } = board
    const cli = seed(board, carrier)
    const scene = cli.read()
    await fit(ipad, scene)
    await tap_shape(ipad, scene, 'Script')
    await expect(label(ipad, 'Apart')).toBeVisible()
    const ids = [by_text(scene, 'Target').id, by_text(scene, 'Extra').id]
    const editor = await canvas_editor(ipad)
    await editor.evaluate((editor, ids) => void editor.groupShapes(ids), ids)
    await expect(label(ipad, 'Grouped')).toBeVisible()
    let target = await middle(ipad, scene, 'Target')
    let extra = await middle(ipad, scene, 'Extra')
    const hand = await fingers(ipad)

    // Twice: the second time by its other shape, where that one now is.
    for (const name of ['Target', 'Extra']) {
      const held = name === 'Target' ? target : extra
      await hand.down(held)
      await hand.move([held], [{ x: held.x + 20, y: held.y + 90 }])
      await hand.up()
      target = { x: target.x + 20, y: target.y + 90 }
      extra = { x: extra.x + 20, y: extra.y + 90 }
      await settles(ipad, scene, 'Target', target)
      await settles(ipad, scene, 'Extra', extra)
    }
  })
})

// Target is shown behind Extra, and Script in front of Button.
const layers = `
let shapes = []
const named = (text) => shapes.find((shape) => shape.text === text)
const over = (text, place) => ({ id: named(text).id, x: named(place).x, y: named(place).y })
board.on('scene', (now) => {
  shapes = now
  board.pose([over('Target', 'Extra'), over('Script', 'Button')])
})
board.on('tap', ({ id }) => {
  board.label(named('Extra').id, 'Tapped ' + shapes.find((shape) => shape.id === id).text)
})`

test('a tap is on what is in front, moved there by a script or not', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'finger taps beside the Pencil need Chromium input')
  await board_linked(browser, async (board) => {
    const { ipad } = board
    const scene = seed(board, layers).read()
    await fit(ipad, scene)
    const button = await middle(ipad, scene, 'Button')
    await tap_shape(ipad, scene, 'Script')
    await expect(label(ipad, 'Tapped Script')).toBeVisible()
    await settles(ipad, scene, 'Script', button)
    await settles(ipad, scene, 'Target', await middle(ipad, scene, 'Extra'))
    await tap_shape(ipad, scene, 'Extra')
    await expect(label(ipad, 'Tapped Extra')).toBeVisible()
    await tap_shape(ipad, scene, 'Button')
    await expect(label(ipad, 'Tapped Script')).toBeVisible()
  })
})

// Extra says so when the script runs. Target follows the finger, and is kept where it is let go.
const sleeper = `
let at = {}
let from = null
board.on('scene', (shapes) => {
  at = Object.fromEntries(shapes.map((shape) => [shape.text, shape]))
  board.grab(at.Target.id)
  board.label(at.Extra.id, 'Awake')
})
board.on('drag', ({ phase, x, y }) => {
  if (phase === 'start') from = { x, y }
  const to = { id: at.Target.id, x: at.Target.x + x - from.x, y: at.Target.y + y - from.y }
  board.pose(to)
  board.label(at.Target.id, phase)
  if (phase === 'end') board.edit({ update: [to] })
})`

// Target and Extra in one turned group that carries the script. Button and Script are beside it.
function sleeper_seed(board: Linked) {
  const cli = seed(board, "board.on('scene', ([shape]) => board.label(shape.id, 'Alone'))")
  const scene = cli.read()
  const target = by_text(scene, 'Target')
  const group = {
    id: 'shape:new-group',
    typeName: 'shape',
    type: 'group',
    parentId: target.parentId,
    index: 'a6',
    x: 200,
    y: 400,
    rotation: 0.3,
    isLocked: false,
    opacity: 1,
    props: {},
    meta: { script: { source: sleeper } },
  }
  const updates = ['Target', 'Extra'].map((name, n) => {
    const record = { ...by_text(scene, name), parentId: group.id, x: n * 200, y: 0 }
    return { record, base_hash: scene.hashes[record.id] }
  })
  const written = cli.edit(scene, { adds: [group], updates })
  expect(written.code, written.message).toBe('edit_written')
  return cli
}

// How many times the page has asked for sound since.
async function sounds_watch(page: Page) {
  await page.evaluate(() => {
    const held = window as unknown as { sounds: number }
    const Own = window.AudioContext
    held.sounds = 0
    window.AudioContext = class extends Own {
      constructor() {
        super()
        held.sounds += 1
      }
    }
  })
  return () => page.evaluate(() => (window as unknown as { sounds: number }).sounds)
}

test('the first touch on any part of a drawing starts it, and a drag is answered whole', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'a finger beside the Pencil needs Chromium input')
  await board_linked(browser, async (board) => {
    const { ipad, stage } = board
    const cli = sleeper_seed(board)
    const scene = cli.read()
    await expect(painted(ipad, scene, 'Extra')).toBeVisible()
    await fit(ipad, scene)
    const awake = label(ipad, 'Awake')
    const hand = await fingers(ipad)
    const drags = async (by: Point) => {
      const from = await middle(ipad, scene, 'Target')
      const to = { x: from.x + by.x, y: from.y + by.y }
      await hand.down(from)
      await hand.move([from], [to])
      return to
    }

    // Nothing runs, and nothing is drawn to say that it could. Beside the group, nothing starts,
    // and a shape that carries its own script is tapped: a drag from it starts nothing.
    await expect(run(ipad)).toHaveCount(0)
    await tap_shape(ipad, scene, 'Button')
    const lone = await middle(ipad, scene, 'Script')
    await hand.down(lone)
    await hand.move([lone], [{ x: lone.x - 30, y: lone.y + 30 }])
    await ipad.waitForTimeout(300)
    await hand.up()
    await ipad.waitForTimeout(200)
    await expect(awake).toHaveCount(0)
    await expect(stop(ipad)).toHaveCount(0)

    // Nor do two fingers that move the canvas, down together or one after the other.
    const view = await camera(ipad)
    const one = await middle(ipad, scene, 'Target')
    const two = [one, { x: one.x + 70, y: one.y }]
    await hand.down(one)
    await hand.down(...two)
    await hand.move(two, two.map(({ x, y }) => ({ x, y: y + 60 })))
    await hand.up()
    await expect.poll(() => camera(ipad)).not.toBe(view)
    const back = two.map(({ x, y }) => ({ x, y: y + 60 }))
    await hand.down(...back)
    await hand.move(back, two)
    await hand.up()
    await ipad.waitForTimeout(400)
    await expect(awake).toHaveCount(0)

    // The finger that starts it has hold of the shape in that same drag, in a turned group too.
    // Sound is asked for once it lifts: a browser wakes none for a finger that is still down.
    const sounds = await sounds_watch(ipad)
    const to = await drags({ x: 50, y: 70 })
    await expect(label(ipad, 'move')).toBeVisible()
    await settles(ipad, scene, 'Target', to)
    expect(await sounds()).toBe(0)
    await hand.up()
    await expect.poll(sounds).toBe(1)
    await expect(label(ipad, 'end')).toBeVisible()
    await expect.poll(() => by_text(cli.read(), 'Target').x).not.toBe(0)
    await settles(ipad, scene, 'Target', to)

    // Started on this screen alone: the Mac has what was kept, and runs nothing.
    await expect(label(stage, 'Awake')).toHaveCount(0)

    // Stopped, the next touch starts it again, and may be over before it runs.
    await tap_paper(ipad)
    await expect(awake).toHaveCount(0)
    await expect(stop(ipad)).toHaveCount(0)
    const again = await drags({ x: -40, y: 20 })
    await hand.up()
    await expect(label(ipad, 'end')).toBeVisible()
    await settles(ipad, scene, 'Target', again)

    // A tap does as well, on a part that is not dragged.
    await tap_paper(ipad)
    await expect(awake).toHaveCount(0)
    await tap_shape(ipad, scene, 'Extra')
    await expect(awake).toBeVisible()

    // An agent's edit never starts one, of its script or of the shapes.
    await tap_paper(ipad)
    await expect(awake).toHaveCount(0)
    const now = cli.read()
    const group = now.records.find((record: Json) => record.type === 'group')
    const script = { source: `${sleeper}\n` }
    const updates = [
      { ...group, meta: { script } },
      { ...by_text(now, 'Extra'), y: 30 },
    ].map((record) => ({ record, base_hash: now.hashes[record.id] }))
    const before = await middle(ipad, scene, 'Extra')
    expect(cli.edit(now, { updates }).code).toBe('edit_written')
    const shifted = async () => far(await middle(ipad, scene, 'Extra'), before)
    await expect.poll(shifted).toBeGreaterThan(5)
    await ipad.waitForTimeout(300)
    await expect(awake).toHaveCount(0)
    await tap_shape(ipad, scene, 'Extra')
    await expect(awake).toBeVisible()

    // The Pencil never starts one: it writes.
    await tap_paper(ipad)
    await expect(awake).toHaveCount(0)
    await stroke(ipad, await middle(ipad, scene, 'Extra'), { x: 12, y: 20 })
    await expect.poll(() => ink(ipad)).toBe(1)
    await expect(awake).toHaveCount(0)
    await ipad.waitForTimeout(1600)

    // A hand that moved a little before the Pencil came was resting: what it started is stopped.
    await drags({ x: 10, y: 10 })
    await expect(awake).toBeVisible()
    await stroke(ipad, await middle(ipad, scene, 'Button'), { x: 12, y: 20 })
    await expect.poll(() => ink(ipad)).toBe(2)
    await expect(awake).toHaveCount(0)
    await expect(stop(ipad)).toHaveCount(0)
    await hand.up()
  })
})

test("the Mac's hand pans from a drawing that is still, and a click starts it", async ({
  browser,
}) => {
  await board_linked(browser, async (board) => {
    const { stage } = board
    const scene = sleeper_seed(board).read()
    await expect(painted(stage, scene, 'Extra')).toBeVisible()
    await stage.waitForTimeout(400)

    // The whole drawing with room under it, where its words are.
    const editor = await canvas_editor(stage)
    await editor.evaluate((editor) => {
      editor.setCamera({ x: 100, y: 0, z: 1 }, { immediate: true })
    })
    const view = await camera(stage)
    const from = await middle(stage, scene, 'Target')
    const drag = async (at: Point) => {
      await stage.mouse.move(at.x, at.y)
      await stage.mouse.down()
      await stage.mouse.move(at.x + 20, at.y - 40, { steps: 6 })
      await stage.waitForTimeout(250)
      await stage.mouse.up()
    }
    await drag(from)
    expect(await camera(stage)).not.toBe(view)
    await expect(label(stage, 'Awake')).toHaveCount(0)
    await tap_shape(stage, scene, 'Extra', false)
    await expect(label(stage, 'Awake')).toBeVisible()
    const panned = await camera(stage)
    const held = await middle(stage, scene, 'Target')
    await drag(held)
    await settles(stage, scene, 'Target', { x: held.x + 20, y: held.y - 40 })
    expect(await camera(stage)).toBe(panned)
  })
})

test('a running drawing shows no button, and a tap on the paper stops all that run', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'a finger beside the Pencil needs Chromium input')
  await board_linked(browser, async (board) => {
    const { ipad } = board
    const scene = sleeper_seed(board).read()
    await expect(painted(ipad, scene, 'Extra')).toBeVisible()
    await fit(ipad, scene)
    const awake = label(ipad, 'Awake')
    const alone = label(ipad, 'Alone')
    const both_run = async () => {
      await ipad.waitForTimeout(300)
      await expect(awake).toBeVisible()
      await expect(alone).toBeVisible()
    }
    await tap_shape(ipad, scene, 'Extra')
    await tap_shape(ipad, scene, 'Script')
    await both_run()

    // Regression: each had a stop under it. There is one for the keyboard, and it is not seen,
    // nor found by a finger.
    await expect(stop(ipad)).toHaveCount(2)
    const seen = await stop(ipad).evaluateAll((stops) =>
      stops.filter((stop) => {
        const { x, y, width, height } = stop.getBoundingClientRect()
        const found = document.elementFromPoint(x + width / 2, y + height / 2)
        return getComputedStyle(stop).opacity !== '0' || stop.contains(found)
      }).length,
    )
    expect(seen).toBe(0)
    await ipad.screenshot({ path: test.info().outputPath('no-button.png') })

    // A tap between two parts of a drawing, or just beside one, was meant for it.
    const target = await middle(ipad, scene, 'Target')
    const extra = await middle(ipad, scene, 'Extra')
    await ipad.touchscreen.tap((target.x + extra.x) / 2, (target.y + extra.y) / 2)
    const lone = (await painted(ipad, scene, 'Script').boundingBox())!
    await ipad.touchscreen.tap(lone.x + lone.width + 16, lone.y + lone.height / 2)
    await both_run()

    // A finger dragged over the paper is no tap, nor are two.
    const hand = await fingers(ipad)
    const bare = await paper(ipad)
    const pair = [bare, { x: bare.x + 60, y: bare.y }]
    const higher = pair.map(({ x, y }) => ({ x, y: y - 40 }))
    await hand.down(bare)
    await hand.move([bare], [higher[0]!])
    await hand.up()
    await hand.down(...pair)
    await hand.up()
    await both_run()

    // Nor is the hand that holds the Pencil, between two strokes.
    await stroke(ipad, await paper(ipad), { x: 12, y: -20 })
    await expect.poll(() => ink(ipad)).toBe(1)
    await tap_paper(ipad)
    await both_run()
    await ipad.waitForTimeout(1600)

    // A finger's tap is: all they showed is gone.
    await tap_paper(ipad)
    await expect(stop(ipad)).toHaveCount(0)
    await expect(awake).toHaveCount(0)
    await expect(alone).toHaveCount(0)

    // One that runs again after a reload is stopped from the keyboard too, and by any paper, with
    // the drawing itself out of sight.
    const away = async () =>
      (await canvas_editor(ipad)).evaluate((editor) => {
        editor.setCamera({ x: 9000, y: 9000, z: 1 }, { immediate: true })
      })
    await tap_shape(ipad, scene, 'Extra')
    await expect(awake).toBeVisible()
    await ipad.reload()
    await expect(stop(ipad)).toHaveCount(1)
    await away()
    await ipad.keyboard.press('Shift')
    await stop(ipad).focus()
    await expect(stop(ipad)).toHaveCSS('opacity', '1')
    await expect(stop(ipad)).toBeInViewport({ ratio: 1 })
    await ipad.keyboard.press('Enter')
    await expect(stop(ipad)).toHaveCount(0)
    await fit(ipad, scene)
    await tap_shape(ipad, scene, 'Extra')
    await expect(awake).toBeVisible()
    await away()
    await tap_paper(ipad)
    await expect(stop(ipad)).toHaveCount(0)
  })
})

test('a click on the paper that puts a sheet away stops nothing', async ({ browser }) => {
  await board_linked(browser, async (board) => {
    const { stage } = board
    const scene = sleeper_seed(board).read()
    await expect(painted(stage, scene, 'Extra')).toBeVisible()
    await stage.waitForTimeout(400)

    // With room under the drawing, where its words are.
    await (await canvas_editor(stage)).evaluate((editor) => {
      editor.setCamera({ x: 100, y: 0, z: 1 }, { immediate: true })
    })
    await tap_shape(stage, scene, 'Extra', false)
    await expect(label(stage, 'Awake')).toBeVisible()
    const sheet = stage.locator('.corner [aria-expanded="true"]')
    await stage.locator('.corner [aria-expanded="false"]').first().click()
    await expect(sheet).toHaveCount(1)
    await tap_paper(stage, false)
    await expect(sheet).toHaveCount(0)
    await stage.waitForTimeout(300)
    await expect(label(stage, 'Awake')).toBeVisible()
    await tap_paper(stage, false)
    await expect(label(stage, 'Awake')).toHaveCount(0)
  })
})
