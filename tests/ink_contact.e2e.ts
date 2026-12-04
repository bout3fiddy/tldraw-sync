// Default gate: the dense board with a watching stage. INK_MATRIX=1 adds the two matched plain
// boards, blank selected sheets, and independent hidden record/point sweeps. INK_PROFILE=1
// saves the draw thread's CPU profile. No board content or production telemetry is required.
import { expect, test, type CDPSession, type Page } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { check_scene, compare_layout, ink_errors, read_scene } from './ink_contact_oracle'
import {
  count_geometry,
  pen,
  short_moves,
  stream,
  trace_start,
  trace_stop,
  wire_probe,
} from './ink_contact_probe'
import { views_open, views_pill } from './one_canvas'
import { pixels_read } from './screen_pixels'
import { command, ipad_portrait, start_disposable } from './whiteboard_board'

// Nearly six seconds at 125 Hz crosses the server's maximum unsaved interval.
const strokes = 20
const sustained = 96
const moves = Array.from({ length: strokes + 1 }, (_, n) =>
  n === strokes ? sustained : short_moves,
)
const samples = (strokes - 1) * short_moves + sustained
const matrix = ['blank', 'blank-tabs', 'blank-dense', 'plain', 'tabs', 'dense', 'dense-points']
const sheets = process.env.INK_MATRIX ? matrix : ['dense-points']
test.use({ viewport: ipad_portrait, deviceScaleFactor: 2, hasTouch: true })

function p95(values: number[]) {
  expect(values.length).toBeGreaterThan(0)
  return Math.round(values.slice().sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1]!)
}

async function choose(page: Page) {
  await views_open(page)
  await page.getByRole('radio', { name: 'Load', exact: true }).click()

  // The drawing's one choice is made, so the list is done: it closes by itself.
  await expect(views_pill(page)).toHaveAttribute('aria-expanded', 'false')
}

async function open_board(root: string, sheet: string, page: Page, stage: Page) {
  const made = spawnSync('bun', ['tests/fixtures/native_views.ts', root, `contact-${sheet}`], {
    encoding: 'utf8',
    timeout: 10_000,
  })
  expect(made.status, made.stderr).toBe(0)
  const { session } = JSON.parse(made.stdout)
  await start_disposable(root)
  const url = command(root, 'status', '--session', session).stage_url
  const { origin } = new URL(url)
  await stage.goto(url)
  await expect(stage.locator('.tl-canvas')).toBeVisible()
  await page.goto(`${origin}/s/${session}/draw`)
  await expect(page.getByRole('button', { name: 'Pen', exact: true })).toBeVisible()
  const tabs = !['plain', 'blank'].includes(sheet)

  if (tabs) await choose(page)

  await expect(page.locator('.tl-shape')).toHaveCount(sheet.includes('blank') ? 0 : 85)
  await page.evaluate(() => document.fonts.ready.then(() => null))
  return {
    tabs,
    scene: `${origin}/api/drawing.json?session=${session}`,
    snapshot: path.join(root, 'sessions', session, 'board.snapshot'),
  }
}

async function warmup(page: Page, cdp: CDPSession) {
  const base = await pixels_read(page, 5000)
  await count_geometry(page)

  for (let i = 0; i <= short_moves; i++) await pen(cdp, 0, i)

  const hold = ink_errors(base, await pixels_read(page, 5000))
  await pen(cdp, 0, short_moves, true)
  const lifted = ink_errors(base, await pixels_read(page, 5000))
  const visits = await page.evaluate(() =>
    (
      window as unknown as {
        stop_geometry(): { bounds: number; visibility: number }
      }
    ).stop_geometry(),
  )

  // Allow a pixel of rasterization variance around the blank-canvas reference. Sharp turns
  // round equally with SDK smoothing. At lift, unlike at a turn, the tail reaches the tip.

  for (const [i, px] of lifted.entries()) expect(px).toBeLessThan(i === 0 || i === 4 ? 2 : 6)

  return { hold, lifted, visits }
}

async function measure(page: Page, cdp: CDPSession) {
  await trace_start(page)

  if (process.env.INK_PROFILE) {
    await cdp.send('Profiler.enable')
    await cdp.send('Profiler.start')
  }

  await stream(cdp, strokes, sustained)
  await page.evaluate(
    () =>
      new Promise<void>((done) => {
        requestAnimationFrame(() => requestAnimationFrame(() => done()))
      }),
  )
  const r = await trace_stop(page)

  if (process.env.INK_PROFILE) {
    const { profile } = await cdp.send('Profiler.stop')
    fs.writeFileSync(test.info().outputPath('contact.cpuprofile'), JSON.stringify(profile))
  }

  expect(r.counts).toEqual(moves.slice(1))
  expect(r.captured + r.coalesced).toBe(samples)
  expect(r.lag).toHaveLength(samples)
  expect(r.turns).toHaveLength(samples / 16)
  return {
    reached: r.lag.length,
    coalesced: r.coalesced,
    lag95: p95(r.lag),
    lagMax: Math.round(Math.max(...r.lag)),
    turn95: p95(r.turns),
    turnMax: Math.round(Math.max(...r.turns)),
    gapMax: Math.round(Math.max(...r.gaps)),
    missed: r.gaps.filter((g) => g > 25).length,
  }
}

for (const sheet of sheets) {
  test(`connected pen reversals on ${sheet}`, async ({ browser, page }) => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-contact-'))
    const root = path.join(parent, 'board')
    const cdp = await page.context().newCDPSession(page)
    const stage = await browser.newPage({ viewport: { width: 1280, height: 900 } })
    const wire = wire_probe(page)
    let uploads = 0
    stage.on('response', (r) => {
      if (r.url().includes('/api/drawing.png') && r.ok() && r.request().method() === 'PUT')
        uploads++
    })

    try {
      const { tabs, scene, snapshot } = await open_board(root, sheet, page, stage)
      const fixtures = await read_scene(scene)
      const camera = () => page.locator('.tl-shapes').getAttribute('style')
      const initial = await camera()
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 })
      const fidelity = await warmup(page, cdp)
      const before = fs.statSync(snapshot)
      const uploads_before = uploads
      wire.start()
      const metrics = await measure(page, cdp)
      const { latency, peak, pending } = wire.stop()
      const after = fs.statSync(snapshot)
      console.log(
        'contact',
        JSON.stringify({
          sheet,
          backend: browser.version(),
          ...fidelity,
          ...metrics,
          acknowledgements: latency.length,
          ack95: p95(latency),
          peak,
          pending,
          savedBytes: after.size,
          uploadsDuring: uploads - uploads_before,
        }),
      )
      expect(after.mtimeMs).toBeGreaterThan(before.mtimeMs)
      expect(await camera()).toBe(initial)
      await check_scene(scene, fixtures, moves, tabs)

      if (tabs) await choose(stage)

      await expect(stage.locator('[data-shape-type="draw"]')).toHaveCount(strokes + 1)

      if (sheet === 'dense-points') {
        await expect.poll(() => uploads).toBeGreaterThan(0)
        await compare_layout(page)
      }

      expect(fidelity.visits).toEqual({ bounds: 0, visibility: 0 })
    } finally {
      await stage.close()
      await cdp.detach()
      await page.close()

      if (fs.existsSync(path.join(root, 'server.json')))
        expect(command(root, 'stop').status).toBe('success')

      fs.rmSync(parent, { recursive: true, force: true })
    }
  })
}
