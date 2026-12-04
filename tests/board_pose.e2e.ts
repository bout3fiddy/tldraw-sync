// A script moves shapes on one screen as a finger drags, and the drawing hears only of where
// they are let go. The Pencil still writes on a shape a finger can drag, two fingers still move
// the canvas, the Mac's hand drags without panning, and nothing a script moved stays moved when
// it stops, fails, ends or is changed.

import { expect, test, type Page } from '@playwright/test'
import { canvas_editor } from './canvas_editor'
import { by_text, fit, label, painted, seed, stop, tap_shape, type Json } from './script_board'
import { board_linked, stroke } from './whiteboard_board'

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
    await stop(stage).click()
    await expect(stop(stage)).toHaveCount(0)
    await expect.poll(() => extra.evaluate((element) => element.style.rotate)).toBe('')
    const home = await drawn_at(stage, scene, 'Target')
    await settles(stage, scene, 'Target', home)
    const at_rest = await camera(stage)
    await drag(home, { x: 0, y: 30 })
    expect(await camera(stage)).not.toBe(at_rest)
  })
})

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
    await stop(ipad).tap()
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
