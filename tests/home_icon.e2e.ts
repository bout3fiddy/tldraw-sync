// An icon saved to the home screen holds the addresses its manifest's scope holds, and shows a
// browser bar on any other. The person's phone showed one: the page had no manifest, so its icon
// held only the board it was saved from. Each board's address must stay inside the icon's
// scope, and the icon must open the very page it was saved from, a pairing code with it.
import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { command, start_disposable } from './whiteboard_board'

test.use({ trace: 'off', viewport: { width: 393, height: 852 }, hasTouch: true })

// The manifest spec's own test: same origin, and the path begins with the scope's path.
function within(scope: URL, address: URL): boolean {
  return scope.origin === address.origin && address.pathname.startsWith(scope.pathname)
}

test('every board is inside the scope of an icon saved from any board', async ({ page }) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'home-icon-e2e-')))

  try {
    await start_disposable(root)
    const saved = command(root, 'session-create', '--name', 'Saved')
    const other = command(root, 'session-create', '--name', 'Other')
    const { origin } = new URL(String(saved.stage_url))
    const code = 'a'.repeat(32)
    const address = `${origin}/s/${saved.session.id}/draw?device=${code}`
    await page.goto(address)

    const link = page.locator('link[rel="manifest"]')
    await expect(link).toHaveCount(1)
    const href = await link.evaluate((element) => (element as HTMLLinkElement).href)
    const response = await page.request.get(href)
    expect(response.ok()).toBe(true)
    expect(response.headers()['content-type']).toContain('application/manifest+json')
    const manifest = (await response.json()) as Record<string, unknown>
    expect(manifest.display).toBe('standalone')

    // No start_url: the icon opens the address it was saved from, code and all.
    expect(manifest.start_url).toBeUndefined()
    expect(typeof manifest.scope).toBe('string')
    const scope = new URL(String(manifest.scope), href)
    expect(within(scope, new URL(address))).toBe(true)

    for (const id of [saved.session.id, other.session.id]) {
      for (const pathname of [`/s/${id}/draw`, `/s/${id}`]) {
        expect(within(scope, new URL(pathname, origin)), pathname).toBe(true)
      }
    }

    for (const pathname of ['/', '/draw']) {
      expect(within(scope, new URL(pathname, origin)), pathname).toBe(true)
    }
  } finally {
    if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

    fs.rmSync(root, { recursive: true, force: true })
  }
})
