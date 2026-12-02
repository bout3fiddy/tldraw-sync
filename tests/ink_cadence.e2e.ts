// Run: bun run build && npx playwright test tests/ink_cadence.e2e.ts --repeat-each=3
// Production renderer, no stage/export process, same camera, DPR, trusted pressure trace and
// one browser worker. A fixed CPU slowdown makes main-thread spikes visible on fast hosts.
import { expect, test, type CDPSession, type Page } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { finish_probe, moves, point, pressure, probe, scribble } from './ink_probe'
import { board_menu } from './one_canvas'
import { command, ipad_portrait, start_disposable } from './whiteboard_board'

const throttle = 4
const cards = 96

test.use({ viewport: ipad_portrait, deviceScaleFactor: 2, hasTouch: true })

function percentile(values: number[], p: number) {
  const rank = Math.ceil(values.length * p) - 1
  return Math.round(values.slice().sort((a, b) => a - b)[rank]! * 10) / 10
}

async function completed(scene: string, count: number) {
  type Ink = {
    type: string
    y: number
    props: {
      isComplete: boolean
      isPen: boolean
      scale: number
      segments: { points: { x: number; y: number; z: number }[] }[]
    }
  }
  const strokes = async () => {
    const response = await fetch(scene, { signal: AbortSignal.timeout(5000) })
    expect(response.ok).toBe(true)
    const shapes = (await response.json()) as Ink[]
    return shapes.filter((s) => s.type === 'draw' && s.props.isComplete)
  }
  await expect.poll(async () => (await strokes()).length).toBe(count)
  const { props } = (await strokes()).sort((a, b) => a.y - b.y).at(-1)!
  expect(props.isPen).toBe(true)
  expect(props.scale).toBe(1)
  expect(props.segments).toHaveLength(1)
  const expected = Array.from({ length: moves + 1 }, (_, i) => ({
    x: point(i).x - point(0).x,
    y: point(i).y,
    z: pressure(i) * 1.25,
  }))
  expect(props.segments[0]!.points).toEqual(expected)
}

async function task_ms(cdp: CDPSession) {
  const { metrics } = await cdp.send('Performance.getMetrics')
  return metrics.find(({ name }) => name === 'TaskDuration')!.value * 1000
}

// A cheap but incorrect optimization would ignore partial strokes. Extend one past the card
// edge and check the live inline switch before allowing pointerup.
async function switch_follows_ink(page: Page, cdp: CDPSession) {
  const frame = page.locator('.switch:not(.switch--measure, .switch--panel)')
  const left = () => frame.evaluate((el) => el.getBoundingClientRect().left)
  const before = await left()
  const pen = { pointerType: 'pen', button: 'left', y: 420, clickCount: 1 } as const
  await cdp.send('Input.dispatchMouseEvent', {
    ...pen,
    type: 'mousePressed',
    x: 250,
    buttons: 1,
    force: 0.4,
  })
  await cdp.send('Input.dispatchMouseEvent', {
    ...pen,
    type: 'mouseMoved',
    x: 62,
    buttons: 1,
    force: 0.6,
  })
  await expect.poll(left).toBeLessThan(before)
  await cdp.send('Input.dispatchMouseEvent', {
    ...pen,
    type: 'mouseReleased',
    x: 62,
    buttons: 0,
    force: 0,
  })
  expect(await left()).toBeLessThan(before)
}

for (const sheet of ['plain', 'tabs', 'study']) {
  test(`live Pencil work on ${sheet} sheet`, async ({ page }) => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-cadence-'))
    const root = path.join(parent, 'board')
    const cdp = await page.context().newCDPSession(page)
    let started = false

    try {
      const made = spawnSync(
        process.env.BUN ?? 'bun',
        ['tests/fixtures/native_views.ts', root, `ink-${sheet}`],
        { encoding: 'utf8', timeout: 10_000 },
      )
      expect(made.status, made.stderr).toBe(0)
      const { session } = JSON.parse(made.stdout)
      await start_disposable(root)
      started = true
      const { origin } = new URL(command(root, 'status', '--session', session).stage_url)
      const scene = `${origin}/api/drawing.json?session=${session}`
      await page.goto(`${origin}/s/${session}/draw`)
      await expect(page.getByRole('button', { name: 'Pen', exact: true })).toBeVisible()

      if (sheet !== 'plain') {
        await board_menu(page, 'Drawing views…')
        await page.getByRole('radio', { name: 'Load', exact: true }).click()
        await page.getByRole('button', { name: 'Done' }).click()
      }

      const shapes = page.locator('.surface .tl-shape')
      await expect(shapes).toHaveCount(cards)

      // The rest of a drawing follows its first view in, and the page is then measured in
      // short slices between frames. That is the opening's work, not the pen's: let it end.
      await expect(page.locator('.surface')).toHaveAttribute('aria-busy', 'false')
      await page.waitForTimeout(400)
      await page.evaluate(() => document.fonts.ready.then(() => null))
      await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle })
      await cdp.send('Performance.enable')
      let fixture_reads = 0

      for (let run = 0; run < 2; run++) {
        await probe(page, run === 0)
        const start_ms = await task_ms(cdp)
        await scribble(cdp, 520 + run * 110)
        const active_task_ms = Math.round((await task_ms(cdp)) - start_ms)
        await completed(scene, run + 1)
        const { delivered, reads, lag, gaps } = await finish_probe(page)
        expect(delivered).toBe(moves)
        expect(lag.length).toBeGreaterThan(1)
        expect(gaps.length).toBeGreaterThan(1)

        if (run === 0) {
          fixture_reads = reads
        } else {
          console.log(
            'ink cadence',
            JSON.stringify({
              sheet,
              moves,
              fixture_reads,
              active_task_ms,
              renders: lag.length,
              paint_opportunity_p50_ms: percentile(lag, 0.5),
              paint_opportunity_p95_ms: percentile(lag, 0.95),
              frame_p95_ms: percentile(gaps, 0.95),
              frame_max_ms: Math.max(...gaps),
              frames_over_25_ms: gaps.filter((gap) => gap > 25).length,
            }),
          )
        }
      }

      // Neither pen points nor changing stroke bounds invalidate an unrelated card's view mark.
      expect(fixture_reads).toBe(0)

      if (sheet === 'tabs') await switch_follows_ink(page, cdp)
    } finally {
      await cdp.detach()
      await page.close()

      if (started) expect(command(root, 'stop').status).toBe('success')

      fs.rmSync(parent, { recursive: true, force: true })
    }
  })
}
