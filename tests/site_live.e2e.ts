// The landing page's live boards on a phone. Each card opens a whole board in a frame. A phone's
// canvas went blank after a few were opened: every board stayed loaded once its card closed, and
// each was laid out at the iPad's 1180 by 820 and scaled down, which WebKit drew at full size,
// about 320 MB of graphics memory for one board at 3x. A board is now laid out at the size it is
// shown, one is kept at a time, and a closed one is hidden.

import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const site = fileURLToPath(new URL('../site/', import.meta.url))
const built = fileURLToPath(new URL('../dist/', import.meta.url))

test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true })

// The landing page as `bun run build:site` lays it out: site/, with the built demo page beside it.
async function serve(): Promise<{ origin: string; close: () => Promise<void> }> {
  const types: Record<string, string> = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.mp4': 'video/mp4',
    '.woff2': 'font/woff2',
  }
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://host').pathname)
    const from_build = pathname === '/demo.html' || pathname.startsWith('/assets/')
    const root = from_build ? built : site
    const file = path.join(root, path.normalize(pathname === '/' ? '/index.html' : pathname))

    if (!file.startsWith(root) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      response.writeHead(404).end()
      return
    }

    const type = types[path.extname(file)] ?? 'application/octet-stream'
    response.writeHead(200, { 'content-type': type }).end(fs.readFileSync(file))
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const address = server.address()

  if (typeof address !== 'object' || address === null) throw new Error('the server has a port')

  return {
    origin: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise((done) => {
        server.close(() => done())
        server.closeAllConnections()
      }),
  }
}

// Where each card's frame stands: whether it holds a board, and whether it is shown.
async function frames(page: Page) {
  return page.locator('.live__screen').evaluateAll((all) =>
    all.map((frame) => ({
      loaded: frame.getAttribute('src') !== null,
      shown: getComputedStyle(frame).visibility === 'visible',
    })),
  )
}

async function open(page: Page, card: number) {
  const live = page.locator('.live').nth(card)
  await live.scrollIntoViewIfNeeded()
  await live.locator('.live__hit').tap()
  await expect(live).toHaveClass(/\bready\b/)
  await expect(page.locator('.live.open')).toHaveCount(1)
}

async function close(page: Page) {
  await page.keyboard.press('Escape')
  await expect(page.locator('.live.open')).toHaveCount(0)
}

test('a phone keeps one board, drawn at the size it is shown, and hides it once closed', async ({
  page,
}) => {
  const server = await serve()
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort())

  try {
    await page.goto(`${server.origin}/`)
    // The opening is ready to be skipped once it holds the page still.
    await expect(page.locator('html')).toHaveClass(/\blocked\b/)
    await page.keyboard.press('Escape')
    await expect(page.locator('body')).toHaveClass(/\blanded\b/)

    await open(page, 0)
    // Laid out as large as it is shown: not the iPad's 1180, scaled down.
    const sizes = await page.locator('.live.open .live__screen').evaluate((frame) => ({
      laid_out: (frame as HTMLElement).offsetWidth,
      shown: frame.getBoundingClientRect().width,
    }))
    expect(sizes.laid_out).toBeLessThan(400)
    expect(Math.abs(sizes.laid_out - sizes.shown)).toBeLessThanOrEqual(1)
    const board = page.frameLocator('.live.open .live__screen')
    await expect(board.locator('.tl-shape').first()).toBeVisible()

    await close(page)
    // Kept, to open again as it was left, but hidden on its card.
    await expect.poll(async () => (await frames(page))[0]).toEqual({ loaded: true, shown: false })

    await open(page, 1)
    await close(page)
    await open(page, 2)
    const now = await frames(page)
    expect(now.filter((frame) => frame.loaded)).toHaveLength(1)
    expect(now[2]).toEqual({ loaded: true, shown: true })
    await close(page)
  } finally {
    await server.close()
  }
})
