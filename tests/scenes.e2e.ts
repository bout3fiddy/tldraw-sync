// The shipped pages must use only the shared scene, even for a linked board with agent edits.
import { expect, test } from '@playwright/test'
import { marker_write } from './native_marker'
import { board_linked, draw } from './whiteboard_board'

test.use({ trace: 'off' })

test('both roles reopen one shared scene without print or ownership UI', async ({ browser }) => {
  await board_linked(browser, async ({ ipad, stage, bound, session, root, cli }) => {
    await draw(ipad)
    await expect.poll(() => cli('status', '--session', session).shapes_count).toBe(1)
    const id = marker_write(root, bound, 'A shared object', 300)
    const before = cli('status', '--session', session).document_hash
    const legacy: string[] = []

    for (const page of [ipad, stage]) {
      page.on('request', (request) => {
        const pathname = new URL(request.url()).pathname

        if (/^\/api\/(cleaned|preview)/.test(pathname)) legacy.push(pathname)
      })
      await page.reload()
      const marker = page.locator(`.surface .tl-shape[data-shape-id="${id}"]`)
      await expect(marker).toBeVisible()
      await expect(page.locator('.tl-shape[data-shape-type="draw"]')).toHaveCount(1)
      const box = (await marker.boundingBox())!
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }

      if (page === ipad) await page.touchscreen.tap(point.x, point.y)
      else await page.mouse.click(point.x, point.y)

      await expect(page.getByRole('dialog', { name: 'Agent shape' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: /Take into|Replace my sketch/ })).toHaveCount(0)
      await expect(page.locator('.tl-container')).toHaveCount(1)
    }

    expect(legacy).toEqual([])
    expect(cli('status', '--session', session).document_hash).toBe(before)
  })
})
