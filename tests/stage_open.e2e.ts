// Two native boards, one production Mac stage. The second is deliberately empty.
import { expect, test, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { stage_open_probe } from './fixtures/stage_open_probe'
import { command, start_disposable, stroke } from './whiteboard_board'

test.use({ trace: 'off', viewport: { width: 1440, height: 900 } })

async function choose(page: Page, id: string) {
  await page.getByRole('button', { name: 'Boards', exact: true }).click()
  await page.locator(`.rail__link[href="/s/${id}"]`).click()
}

async function release_connect(page: Page) {
  await page.evaluate(() => {
    const scoped = window as Window & { releaseConnect?: () => void }
    scoped.releaseConnect!()
    delete scoped.releaseConnect
  })
}

async function interactive(page: Page, visit: string) {
  await page.getByRole('button', { name: 'Open on iPad', exact: true }).click()
  await expect(page.locator('#stage-pair')).toBeVisible()
  const sample = await page.evaluate(() => (window as any).stageOpenSample)
  console.log(`${visit} (ms from navigation or link click):`, JSON.stringify(sample))
}

test('a dense stage reuses only its own current drawing while reconnecting', async ({ page }) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-open-'))
  const root = path.join(parent, 'new')
  const made = execFileSync('bun', ['tests/fixtures/native_views.ts', root, '--dense'])
  const { session } = JSON.parse(String(made)) as { session: string }
  const house = page.locator('[data-shape-id="shape:scene-house-172"]')
  const preview = page.getByRole('img', { name: 'Drawing preview' })
  const connects: number[] = []
  await page.addInitScript(stage_open_probe)
  page.on('websocket', (ws) =>
    ws.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string' && JSON.parse(payload).type === 'connect') {
        connects.push(Buffer.byteLength(payload))
      }
    }),
  )

  // Only the final socket: hold its complete response at delivery to the SDK, not at admission.
  const hold_handshake = () =>
    page.evaluate(() => {
      const Native = window.WebSocket
      window.WebSocket = class extends Native {
        constructor(...args: ConstructorParameters<typeof WebSocket>) {
          super(...args)
          window.WebSocket = Native
          this.addEventListener('message', (event) => {
            if (JSON.parse(event.data).type !== 'connect') return

            event.stopImmediatePropagation()
            Object.assign(window, { releaseConnect: () => this.onmessage?.(event) })
          })
        }
      }
    })

  try {
    await start_disposable(root)
    const empty = command(root, 'session-create').session.id as string
    const listed = command(root, 'session-list').sessions as { id: string; stage_url: string }[]
    const url = listed.find((board) => board.id === session)!.stage_url
    let puts = 0
    page.on('response', (reply) => {
      if (reply.url().includes('/drawing.png?') && reply.request().method() === 'PUT') {
        expect(reply.ok()).toBe(true)
        puts++
      }
    })

    await page.goto(url, { waitUntil: 'commit' })
    await expect(house).toBeInViewport()
    await interactive(page, 'cold A')
    await expect.poll(() => puts, { timeout: 30_000 }).toBe(1)
    const pair = page.getByRole('button', { name: 'Open on iPad', exact: true })
    await choose(page, empty)
    await expect(pair).toBeVisible()
    await expect(house).toHaveCount(0)
    await expect(preview).toHaveCount(0)
    const validated = page.waitForResponse((r) => r.url().includes('/api/stage-preview.png?'))
    await choose(page, session)
    expect((await validated).status()).toBe(304)
    await expect(house).toBeInViewport()
    await interactive(page, 'return A')
    console.log('connect message sizes (A, B, A):', connects)
    await choose(page, empty)
    await expect(pair).toBeVisible()
    await hold_handshake()
    await choose(page, session)
    await page.waitForFunction(() => 'releaseConnect' in window)
    await expect(preview).toBeInViewport({ timeout: 3000 })
    expect(await preview.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(50)
    await expect(house).toHaveCount(0)
    await expect(pair).toHaveCount(0)
    await release_connect(page)
    await expect(house).toBeInViewport()
    await expect(preview).toHaveCount(0)
    await expect(pair).toBeVisible()
    expect(connects).toHaveLength(5)
    expect(connects.filter((bytes) => bytes > 1_700_000)).toHaveLength(3)
    expect(puts).toBe(1)

    await choose(page, empty)
    await expect(pair).toBeVisible()
    const pen = await page.context().newPage()
    await pen.goto(`${url}/draw`)

    // While it loads, tldraw shows a placeholder `.tl-canvas` under its loading screen, and a
    // stroke then lands on that screen. The Pen button exists only once the editor is mounted.
    await expect(pen.getByRole('button', { name: 'Pen', exact: true })).toBeVisible()
    await stroke(pen, { x: 450, y: 400 }, { x: 20, y: 16 })
    const status = `${new URL(url).origin}/api/status?session=${session}`
    await expect.poll(async () => (await (await fetch(status)).json()).shapes_count).toBe(2737)
    expect((await (await fetch(status)).json()).stage_connected).toBe(false)
    await pen.close()
    await hold_handshake()
    const checked = page.waitForResponse((r) => r.url().includes('/api/stage-preview.png?'))
    await choose(page, session)
    expect((await checked).status()).toBe(204)
    await page.waitForFunction(() => 'releaseConnect' in window)
    await expect(preview).toHaveCount(0)
    await expect(house).toHaveCount(0)
    await release_connect(page)
    await expect(page.locator('.surface [data-shape-type="draw"]')).toBeInViewport()

    // Same-page back while offline: no stale canvas or preview. A new attempt on the same
    // URL after the bounded initial connection window must show the actual changed board.
    await choose(page, empty)
    await expect(pair).toBeVisible()
    await page.clock.install()
    await page.context().setOffline(true)
    await page.goBack()
    await expect(page.getByText('Opening the board', { exact: true })).toBeVisible()
    await page.clock.fastForward(31_000)
    const retry = page.getByRole('button', { name: 'Reload board' })
    await expect(retry).toBeVisible()
    await expect(preview).toHaveCount(0)
    await expect(house).toHaveCount(0)
    await page.context().setOffline(false)
    await retry.click()
    await expect(page.locator('.surface [data-shape-type="draw"]')).toBeInViewport()
  } finally {
    await page.close()
    command(root, 'stop')
    fs.rmSync(parent, { recursive: true, force: true })
  }
})
