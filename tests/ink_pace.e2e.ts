// A pen alone on the board is heard as it writes. The canvas library's sync client sends a
// page's changes once a second while no other page is in its room, and an iPad is often the
// only page open: its ink reached the board, and so an agent, up to a second late. The build
// sets the pace back to the screen's (`vite.config.ts`); this holds it there.
//
// Run: bun run build && npx playwright test tests/ink_pace.e2e.ts

import { expect, test } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { command, ipad_portrait, start_disposable, stroke } from './whiteboard_board'

test.use({ viewport: ipad_portrait, hasTouch: true })

// Far under the library's one second, with room for a slow host.
const heard_within_ms = 400
const strokes = 5

test('a pen alone on the board is heard as it writes', async ({ page }) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'ink-pace-'))
  const root = path.join(parent, 'board')

  try {
    const bun = process.env.BUN ?? 'bun'
    const made = spawnSync(bun, ['tests/fixtures/native_views.ts', root, 'ink-plain'], {
      encoding: 'utf8',
      timeout: 10_000,
    })
    expect(made.status, made.stderr).toBe(0)
    const { session } = JSON.parse(made.stdout)
    await start_disposable(root)
    const { origin } = new URL(command(root, 'status', '--session', session).stage_url)
    const finished = async () => {
      const response = await fetch(`${origin}/api/drawing.json?session=${session}`)
      const shapes = (await response.json()) as { type: string; props: { isComplete: boolean } }[]
      return shapes.filter((shape) => shape.type === 'draw' && shape.props.isComplete).length
    }
    await page.goto(`${origin}/s/${session}/draw`)
    const pen = page.getByRole('button', { name: 'Pen', exact: true })
    await expect(pen).toHaveAttribute('aria-pressed', 'true')
    await expect(page.locator('.surface')).toHaveAttribute('aria-busy', 'false')
    const before = await finished()

    for (let n = 1; n <= strokes; n += 1) {
      await stroke(page, { x: 200 + n * 40, y: 400 }, { x: 12, y: 30 })
      const lifted_ms = performance.now()

      while ((await finished()) < before + n) {
        expect(performance.now() - lifted_ms, `stroke ${n}`).toBeLessThan(heard_within_ms)
        await new Promise((resolve) => setTimeout(resolve, 15))
      }

      // Each stroke starts at a different moment of the library's second.
      await page.waitForTimeout(130 + n * 70)
    }
  } finally {
    if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

    fs.rmSync(parent, { recursive: true, force: true })
  }
})
