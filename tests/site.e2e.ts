// The landing page at tldraw-sync.com, served from site/ as `bun run build:site` lays it out, on a
// phone and on the iPad. Its closing title once ran wider than a phone and widened the whole page;
// it now breaks after its hyphen. Every picture and recording it names is in site/.

import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const site = fileURLToPath(new URL('../site/', import.meta.url))

async function serve(): Promise<{ origin: string; close: () => Promise<void> }> {
  const types: Record<string, string> = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp',
    '.mp4': 'video/mp4',
  }
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://host').pathname)
    const file = path.join(site, path.normalize(pathname === '/' ? '/index.html' : pathname))

    if (!file.startsWith(site) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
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

// The page once its opening has risen into place: the line under the title slides up as it comes in.
async function visit(page: Page, origin: string, errors: string[]) {
  page.on('pageerror', (error) => errors.push(String(error)))
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort())
  await page.goto(`${origin}/`)
  await expect(page.locator('#hello-title')).toBeVisible()
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.in-a')].every((element) => element.getAnimations().length === 0),
  )
}

for (const [name, width, height] of [
  ['a phone', 390, 844],
  ['the iPad', 1180, 820],
] as const) {
  test.describe(`on ${name}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true })

    test('the page keeps to the screen, the doodle clear of its title, and its strip moves', async ({
      page,
    }) => {
      const server = await serve()
      const errors: string[] = []

      try {
        await visit(page, server.origin, errors)
        const clear = await page.evaluate(() => {
          const cast = document.querySelector('#cast')!.getBoundingClientRect()
          return ['.hello__title', '.ring', '.hello__lede'].filter((selector) => {
            const r = document.querySelector(selector)!.getBoundingClientRect()
            return r.left < cast.right && cast.left < r.right && r.top < cast.bottom && cast.top < r.bottom
          })
        })
        expect(clear).toEqual([])

        await page.locator('#bye-title').scrollIntoViewIfNeeded()
        await expect(page.locator('#bye-title')).toHaveText('Start doodle-building.')
        const wide = await page.evaluate(() => ({
          page: document.documentElement.scrollWidth,
          view: innerWidth,
          title: Math.ceil(document.querySelector('#bye-title')!.getBoundingClientRect().right),
        }))
        expect(wide.page).toBe(wide.view)
        expect(wide.title).toBeLessThanOrEqual(wide.view)

        const track = page.locator('#track')
        await track.scrollIntoViewIfNeeded()
        await expect(page.locator('#back')).toBeDisabled()
        const before = await track.evaluate((element) => element.scrollLeft)
        await page.locator('#next').click()
        await expect
          .poll(() => track.evaluate((element) => element.scrollLeft))
          .toBeGreaterThan(before + 100)

        expect(errors).toEqual([])
      } finally {
        await server.close()
      }
    })
  })
}

test('every picture and recording the page names is in site/', async ({ page }) => {
  const server = await serve()
  const errors: string[] = []

  try {
    await visit(page, server.origin, errors)
    const named = await page.evaluate(() => {
      const found = new Set<string>()
      document.querySelectorAll('[src], [poster], link[href], use[href]').forEach((element) => {
        for (const name of ['src', 'poster', 'href']) {
          const value = element.getAttribute(name)
          if (value && !value.startsWith('#')) found.add(new URL(value, location.href).href)
        }
      })
      return [...found].filter((url) => url.startsWith(location.origin))
    })
    expect(named.length).toBeGreaterThan(10)

    const missing: string[] = []
    for (const url of named) {
      const response = await page.request.get(url)
      if (!response.ok()) missing.push(url)
    }
    expect(missing).toEqual([])
    expect(errors).toEqual([])
  } finally {
    await server.close()
  }
})
