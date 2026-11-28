// Judge every view of the loom and shadow drawings by what the native stage actually paints.
import { expect, test } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { answers, type Box } from './fixtures/interactive-authoring/answers'
import { at_rest, board_menu } from './one_canvas'
import { ink_in, pixels_read } from './screen_pixels'
import { action_ms, command } from './whiteboard_board'

for (const answer of answers) {
  if (answer.form !== 'drawing') continue

  test(`native stage paints each step of ${answer.name} without changing the drawing`, async ({
    page,
  }, info) => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'native-answer-'))
    const root = path.join(parent, 'board')

    try {
      const made = spawnSync(
        process.env.BUN ?? 'bun',
        ['tests/fixtures/native_views.ts', root, answer.name],
        { encoding: 'utf8', timeout: 10_000 },
      )
      expect(made.status, made.stderr).toBe(0)
      const { session } = JSON.parse(made.stdout)
      expect(command(root, 'start', '--no-open').status).toBe('success')
      const status = () => command(root, 'status', '--session', session)
      const before = status()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.goto(before.stage_url)
      const frame = '.surface .tl-shape[data-shape-id="shape:scene-frame"]'
      const next = page.getByRole('button', { name: `Next: ${answer.controls[0]!.label}` })

      for (const [index, view] of answer.views.entries()) {
        if (index > 0) {
          if (!(await next.isVisible())) await board_menu(page, 'Drawing views…')

          await next.click()
          const done = page.getByRole('button', { name: 'Done' })

          if (await done.isVisible()) await done.click()
        }

        await at_rest(page, frame)
        const box = (await page.locator(frame).boundingBox())!
        const scale = box.width / answer.frame.w
        expect(box.height / scale).toBeCloseTo(answer.frame.h, 0)
        const screen = (area: Box) => ({
          left: box.x + area.left * scale,
          right: box.x + area.right * scale,
          top: box.y + area.top * scale,
          bottom: box.y + area.bottom * scale,
        })

        // Diff against the same sheet with the shapes hidden. Grid dots are paper, not ink.
        const backdrop = await page.addStyleTag({ content: '.surface .tl-shapes { opacity: 0 }' })
        const paper = await pixels_read(page, action_ms)
        await backdrop.evaluate((element) => element.remove())
        const pixels = await pixels_read(page, action_ms)

        for (let offset = 0; offset < pixels.data.length; offset += 4) {
          if (pixels.data.readUInt32BE(offset) === paper.data.readUInt32BE(offset)) {
            pixels.data.writeUInt32BE(0xffffffff, offset)
          }
        }

        for (const probe of view.probes) {
          const ink = ink_in(pixels, screen(probe.box), 240)
          const fraction = ink.dark_count / ink.pixels_count

          if (probe.expect === 'painted') expect(fraction, probe.name).toBeGreaterThanOrEqual(0.08)
          else expect(fraction, probe.name).toBeLessThanOrEqual(0.005)
        }

        const caption = ink_in(pixels, screen(view.caption), 96)
        expect(caption.dark_width / scale).toBeGreaterThanOrEqual(250)
        expect(caption.dark_height / scale).toBeGreaterThanOrEqual(8)
        expect(caption.dark_height / scale).toBeLessThanOrEqual(40)
        await info.attach(view.name, { body: pixels.png, contentType: 'image/png' })
        expect(status().document_hash).toBe(before.document_hash)
      }
    } finally {
      if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

      fs.rmSync(parent, { recursive: true, force: true })
    }
  })
}
