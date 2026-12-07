// A script an agent puts on a shape: started by the person on their own screen, run with no
// network, answering taps, labelling and hiding on that screen only, and changing the shared
// drawing in steps Undo takes back. The Mac's screen runs a script and makes no edit.

import { expect, test, type Page } from '@playwright/test'
import {
  box_of,
  by_text,
  fit,
  label,
  painted,
  run,
  seed,
  stop,
  tap_paper,
  tap_shape,
  type Json,
} from './script_board'
import { board_linked } from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

// What the script does, in the words an agent would write it.
const counter = (port: string) => `
let shapes = []
let taps = 0
const named = (text) => shapes.find((shape) => shape.text.startsWith(text))
let network = null
const report = () => {
  if (network !== null && named('Script')) board.label(named('Script').id, network)
}
board.on('scene', (now) => { shapes = now; report() })
board.on('tap', async ({ id }) => {
  if (id !== named('Button')?.id) return
  taps += 1
  board.label(id, 'Taps: ' + taps)
  const target = named('Target')
  const done = await board.edit({ update: [{ id: target.id, x: target.x + 50, text: 'Target ' + taps }] })
  if (!done.ok) board.label(target.id, 'Refused: ' + done.reason)
  if (taps === 2) board.hide([named('Extra').id])
})
fetch('http://127.0.0.1:${port}/').then(
  () => { network = 'Reached the network'; report() },
  () => { network = 'No network'; report() },
)
`

test('a script runs where it is started, cut off from the network, and edits undoably', async ({
  browser,
  browserName,
}) => {
  // A finger's tap is told apart from the Pencil's stroke by Chromium's touch input.
  test.skip(browserName === 'webkit', 'finger taps beside the Pencil need Chromium input')
  await board_linked(browser, async (board) => {
    const { ipad, stage, origin } = board
    const cli = seed(board, counter(new URL(origin).port))
    const scene = cli.read()
    await fit(ipad, scene)

    // Where a tap on the shape starts it, a script not yet started has no marker.
    await expect(run(ipad)).toHaveCount(0)
    await expect(stop(ipad)).toHaveCount(0)
    await expect(stop(stage)).toHaveCount(0)

    // Not started, it does nothing: a tap on the button changes no shape.
    await tap_shape(ipad, scene, 'Button')
    await ipad.waitForTimeout(300)
    expect(cli.read().hashes).toEqual(scene.hashes)

    // Started on the iPad only. It cannot reach even the board that serves it.
    await tap_shape(ipad, scene, 'Script')
    await expect(stop(ipad)).toBeVisible()
    await expect(label(ipad, 'No network')).toBeVisible()
    await expect(label(ipad, 'Reached the network')).toHaveCount(0)
    await expect(stop(stage)).toHaveCount(0)

    // A tap is answered: a label on this screen, and one edit of the shared drawing.
    await tap_shape(ipad, scene, 'Button')
    await expect(label(ipad, 'Taps: 1')).toBeVisible()
    await expect.poll(() => by_text(cli.read(), 'Target').x).toBe(250)
    await expect(painted(stage, scene, 'Target')).toContainText('Target 1')
    await expect(label(stage, 'Taps: 1')).toHaveCount(0)
    await ipad.screenshot({ path: test.info().outputPath('running.png') })

    // Undo takes the script's edit back in one step.
    await ipad.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect.poll(() => by_text(cli.read(), 'Target').x).toBe(200)
    await expect(painted(stage, scene, 'Target')).toContainText('Target')

    // What it hides is hidden on this screen alone.
    await tap_shape(ipad, scene, 'Button')
    await expect(label(ipad, 'Taps: 2')).toBeVisible()
    await expect(painted(ipad, scene, 'Extra')).toHaveCount(0)
    await expect(painted(stage, scene, 'Extra')).toBeVisible()

    // It is running again after a reload, and stopping it clears what it showed and hid.
    await ipad.reload()
    await expect(stop(ipad)).toBeVisible()
    await expect(label(ipad, 'No network')).toBeVisible()
    await tap_paper(ipad)
    await expect(stop(ipad)).toHaveCount(0)
    await expect(ipad.locator('.scripts__label')).toHaveCount(0)
    await expect(painted(ipad, scene, 'Extra')).toBeVisible()

    // The shape that carries the script is its own start: a tap on it runs the script, and
    // a tap on any other shape still starts nothing.
    await tap_shape(ipad, scene, 'Button')
    await expect(stop(ipad)).toHaveCount(0)
    await tap_shape(ipad, scene, 'Script')
    await expect(stop(ipad)).toBeVisible()
    await expect(label(ipad, 'No network')).toBeVisible()
    await tap_paper(ipad)
    await expect(stop(ipad)).toHaveCount(0)

    // The Mac's screen runs it too, and is refused the edit.
    const before = cli.read()
    await tap_shape(stage, scene, 'Script', false)
    await expect(stop(stage)).toBeVisible()
    await expect(label(stage, 'No network')).toBeVisible()
    await tap_shape(stage, scene, 'Button', false)
    await expect(label(stage, 'Refused: this screen does not edit')).toBeVisible()
    expect(cli.read().hashes).toEqual(before.hashes)
  })
})

test('a changed script must be started again, and a broken or runaway one is contained', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'finger taps beside the Pencil need Chromium input')
  await board_linked(browser, async (board) => {
    const { ipad } = board
    const cli = seed(board, 'board.on("scene", () => {})')
    const scene = cli.read()
    await fit(ipad, scene)
    await tap_shape(ipad, scene, 'Script')
    await expect(stop(ipad)).toBeVisible()

    // The agent rewrites it: what was started was the old script, so nothing runs.
    const rewrite = (source: string) => {
      const scene = cli.read()
      const script = by_text(scene, 'Script')
      const record = { ...script, meta: { ...script.meta, script: { source } } }
      const updates = [{ record, base_hash: scene.hashes[script.id] }]
      expect(cli.edit(scene, { updates }).code).toBe('edit_written')
    }
    rewrite('throw new Error("boom")')
    await expect(stop(ipad)).toHaveCount(0)
    await tap_shape(ipad, scene, 'Script')
    await expect(ipad.getByRole('button', { name: 'Script failed: boom. Run again' })).toBeVisible()

    // A script that edits without pause is refused past its allowance, and says so.
    rewrite(`
let begun = false
board.on('scene', async (shapes) => {
  const target = shapes.find((shape) => shape.text === 'Target')
  const self = shapes.find((shape) => shape.text === 'Script')
  if (begun || !target || !self) return
  begun = true
  let made = 0
  for (let n = 0; n < 60; n++) made += (await board.edit({ update: [{ id: target.id, y: n }] })).ok ? 1 : 0
  const own = await board.edit({ remove: [self.id] })
  board.label(target.id, 'Made ' + made + ', own ' + own.ok)
})`)
    await expect(ipad.getByRole('button', { name: /^Script failed/ })).toHaveCount(0)
    await tap_shape(ipad, scene, 'Script')
    await expect(label(ipad, /^Made 2\d, own false$/)).toBeVisible()
    expect(by_text(cli.read(), 'Script')).toBeDefined()
  })
})

// A script whose own shape is its button: hidden while it works, with its stop in that place.
const toggle = `
let me = null
board.on('scene', (shapes) => { me = shapes.find((shape) => shape.text.startsWith('Script'))?.id })
board.on('tap', ({ id }) => {
  if (id !== me) return board.end()
  board.hide([me])
  board.label(me, 'Stop now')
})`

// Each frame painted from now on: whether the shape is there, and how solid and how wide the
// stop over it is.
async function blend_watch(page: Page, id: string) {
  await page.evaluate((shape) => {
    const frames: { shape: boolean; stop: number; width: number }[] = []
    const look = () => {
      const painted = document.querySelector(`.surface .tl-shape[data-shape-id="${shape}"]`)
      const stood = document.querySelector('.scripts__marker[data-stood="true"]')
      const stop = stood === null ? 0 : Number(getComputedStyle(stood).opacity)
      const width = stood?.getBoundingClientRect().width ?? 0
      frames.push({ shape: painted !== null, stop, width })
      requestAnimationFrame(look)
    }
    look()
    Object.assign(window, { blend_frames: frames })
  }, id)
  return () =>
    page.evaluate(() => {
      type Frame = { shape: boolean; stop: number; width: number }
      const held = window as unknown as { blend_frames: Frame[] }
      const frames = held.blend_frames.splice(0)
      const bare = frames.filter(({ shape, stop }) => !shape && stop < 0.99).length
      const widths = frames.map(({ width }) => width).filter((width) => width > 0)
      return { bare, narrowest: Math.min(...widths), widest: Math.max(...widths) }
    })
}

test('a script that hides its own shape has its stop in that place, and can end itself', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'finger taps beside the Pencil need Chromium input')
  await board_linked(browser, async (board) => {
    const { ipad, stage } = board
    const cli = seed(board, toggle)
    const scene = cli.read()
    await fit(ipad, scene)
    const was = await box_of(painted(ipad, scene, 'Script'))

    const frames = await blend_watch(ipad, by_text(scene, 'Script').id)

    // One tap starts it and is heard: the shape goes, and the stop stands where it was with
    // the script's words in it. Nothing else is added to the screen, and the Mac sees no change.
    await tap_shape(ipad, scene, 'Script')
    await expect(stop(ipad)).toHaveText('Stop now')
    await expect(painted(ipad, scene, 'Script')).toHaveCount(0)
    await expect(ipad.locator('.scripts__label')).toHaveCount(0)

    // Regression: the stop had a size of its own, so the button jumped as one took the
    // other's place. It begins as the very box its shape had, and opens to the right only.
    await expect(stop(ipad)).toHaveAttribute('data-phase', 'there')
    const [x, y, width, height] = await box_of(stop(ipad))
    const near = (a: number, b: number) => expect(Math.abs(a - b)).toBeLessThan(2)
    near(x!, was[0]!)
    near(y!, was[1]!)
    near(height!, was[3]!)
    expect(width!).toBeGreaterThan(was[2]! + 20)

    // One turns into the other: the paper behind them is bare in no frame.
    const opened = await frames()
    expect(opened.bare).toBe(0)
    expect(opened.narrowest).toBeLessThan(was[2]! + 12)
    near(opened.widest, width!)

    await expect(painted(stage, scene, 'Script')).toBeVisible()
    await ipad.screenshot({ path: test.info().outputPath('stood.png') })

    // A tap on the paper is not for a script that shows its own stop.
    await tap_paper(ipad)
    await ipad.waitForTimeout(300)
    await expect(stop(ipad)).toHaveText('Stop now')

    // The stop is the person's: pressed, the script ends and its shape is back.
    await stop(ipad).tap()
    await expect(stop(ipad)).toHaveCount(0)
    await expect(painted(ipad, scene, 'Script')).toBeVisible()
    const closed = await frames()
    expect(closed.bare).toBe(0)
    expect(closed.narrowest).toBeLessThan(was[2]! + 12)

    // The script may end itself, with the same result.
    await tap_shape(ipad, scene, 'Script')
    await expect(stop(ipad)).toHaveText('Stop now')
    await tap_shape(ipad, scene, 'Button')
    await expect(stop(ipad)).toHaveCount(0)
    await expect(painted(ipad, scene, 'Script')).toBeVisible()
  })
})

// What a tone-making script asks of the browser's audio, seen from outside the app: each
// oscillator started, by its pitch, and each stopped before its time.
async function tones_watch(page: Page) {
  await page.addInitScript(() => {
    const seen = { begun: [] as number[], hushed: 0 }
    const make = AudioContext.prototype.createOscillator
    AudioContext.prototype.createOscillator = function () {
      const oscillator = make.call(this)
      const start = oscillator.start.bind(oscillator)
      const stop = oscillator.stop.bind(oscillator)
      oscillator.start = (at?: number) => (seen.begun.push(oscillator.frequency.value), start(at))
      oscillator.stop = (at?: number) => ((seen.hushed += at === undefined ? 1 : 0), stop(at))
      return oscillator
    }
    Object.assign(window, { tones_seen: seen })
  })
  await page.reload()
  return () => page.evaluate(() => (window as unknown as { tones_seen: Json }).tones_seen)
}

const chime = `
let shapes = []
const named = (text) => shapes.find((shape) => shape.text.startsWith(text))
board.on('scene', (now) => {
  shapes = now
  if (named('Script')) board.label(named('Script').id, 'Ready')
})
board.on('tap', ({ id }) => {
  if (id === named('Script')?.id) board.label(named('Target').id, 'First tap heard')
  if (id !== named('Button')?.id) return
  board.tone({ hz: 440, for: 0.2 })
  board.tone({ hz: 660, at: 20, for: 1 })
  board.tone({ hz: 5 })
  board.tone({ hz: 440, wave: 'noise' })
  board.label(id, 'Asked')
})`

test('a script sounds tones where it was started, and is silenced when stopped', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'finger taps beside the Pencil need Chromium input')
  await board_linked(browser, async (board) => {
    const { ipad, stage } = board
    const cli = seed(board, chime)
    const scene = cli.read()
    const seen = await tones_watch(ipad)
    const quiet = await tones_watch(stage)
    await fit(ipad, scene)

    // Started on the iPad by a tap on its shape, which the script hears once it has its
    // scene. A tap then sounds the tones in bounds there, and nothing on the Mac.
    await tap_shape(ipad, scene, 'Script')
    await expect(label(ipad, 'Ready')).toBeVisible()
    await expect(label(ipad, 'First tap heard')).toBeVisible()
    await tap_shape(ipad, scene, 'Button')
    await expect(label(ipad, 'Asked')).toBeVisible()
    await expect.poll(async () => (await seen()).begun).toEqual([440, 660])
    expect((await seen()).hushed).toBe(0)
    expect((await quiet()).begun).toEqual([])

    // Stopping it silences the tone still waiting. The short one has ended and been let go.
    await ipad.waitForTimeout(500)
    await tap_paper(ipad)
    await expect(stop(ipad)).toHaveCount(0)
    await expect.poll(async () => (await seen()).hushed).toBe(1)

    // Running again after a reload, it is heard from the first touch: no marker is pressed.
    await tap_shape(ipad, scene, 'Script')
    await ipad.reload()
    await expect(label(ipad, 'Ready')).toBeVisible()
    expect((await seen()).begun).toEqual([])
    await tap_shape(ipad, scene, 'Button')
    await expect.poll(async () => (await seen()).begun).toEqual([440, 660])
  })
})

// A script keeps a colour or a size with an edit of the shape's props; tldraw checks them, and
// one it refuses changes nothing.
const restyle = `
let shapes = []
const named = (text) => shapes.find((shape) => shape.text.startsWith(text))
board.on('scene', (now) => { shapes = now })
board.on('tap', async ({ id }) => {
  if (id !== named('Button')?.id) return
  const target = named('Target')
  const plaid = await board.edit({ update: [{ id: target.id, props: { color: 'plaid' } }] })
  board.label(target.id, plaid.ok ? 'Took plaid' : 'Refused plaid')
  const red = await board.edit({ update: [{ id: target.id, props: { color: 'red', w: 300 } }] })
  if (red.ok) board.label(id, 'Kept red')
})`

test('a script keeps a colour and a size with props, and one tldraw refuses changes nothing', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName === 'webkit', 'finger taps beside the Pencil need Chromium input')
  await board_linked(browser, async (board) => {
    const { ipad } = board
    const cli = seed(board, restyle)
    const scene = cli.read()
    await fit(ipad, scene)
    await tap_shape(ipad, scene, 'Script')
    await expect(stop(ipad)).toBeVisible()
    await tap_shape(ipad, scene, 'Button')
    await expect(label(ipad, 'Refused plaid')).toBeVisible()
    await expect(label(ipad, 'Kept red')).toBeVisible()
    await expect.poll(() => by_text(cli.read(), 'Target').props.color).toBe('red')
    expect(by_text(cli.read(), 'Target').props.w).toBe(300)
  })
})
