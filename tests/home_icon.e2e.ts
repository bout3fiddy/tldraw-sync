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

// Through the handshake server every request needs the device's cookie, and iOS fetches a Home Screen icon
// without it: the icon came back refused and iOS drew the title's first letter, a "B". The icons
// are in the page itself, so saving one asks for nothing; the manifest is fetched with the cookie.
test('the icons a home screen saves are in the page, need no request, and say tldraw-sync', async ({ page }) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'home-icon-e2e-')))

  try {
    await start_disposable(root)
    const saved = command(root, 'session-create', '--name', 'Saved')
    const { origin } = new URL(String(saved.stage_url))
    await page.goto(`${origin}/s/${saved.session.id}/draw?device=${'a'.repeat(32)}`)

    const touch = page.locator('link[rel="apple-touch-icon"]')
    await expect(touch).toHaveCount(1)
    const png = await touch.getAttribute('href')
    expect(png).toMatch(/^data:image\/png;base64,/)
    const bytes = Buffer.from(png!.slice(png!.indexOf(',') + 1), 'base64')
    expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG')
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([180, 180])

    const icon = page.locator('link[rel="icon"]')
    await expect(icon).toHaveCount(1)
    expect(await icon.getAttribute('href')).toMatch(/^data:image\/svg\+xml;base64,/)

    const manifest = page.locator('link[rel="manifest"]')
    expect(await manifest.getAttribute('crossorigin')).toBe('use-credentials')

    // Saved, the app is named tldraw-sync, where it was named Board.
    const title = page.locator('meta[name="apple-mobile-web-app-title"]')
    expect(await title.getAttribute('content')).toBe('tldraw-sync')
    const href = await manifest.evaluate((element) => (element as HTMLLinkElement).href)
    const named = (await (await page.request.get(href)).json()) as Record<string, unknown>
    expect([named.name, named.short_name]).toEqual(['tldraw-sync', 'tldraw-sync'])
  } finally {
    if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

    fs.rmSync(root, { recursive: true, force: true })
  }
})
