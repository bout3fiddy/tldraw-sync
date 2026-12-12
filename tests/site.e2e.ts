// The landing page at yink.app, served from site/ as `bun run build:site` lays it out, on a
// phone and on the iPad. It goes from the opening and its film straight to the way to get it, a
// hello on X, and the footer. Its closing title once ran wider than a phone and widened the whole
// page; it now breaks after its hyphen. The opening's board plays a short loop of the film,
// silent; Play shows the whole film, with sound.

import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { docs_build } from '../src/docs/build'

const site = fileURLToPath(new URL('../site/', import.meta.url))

async function serve(root = site): Promise<{ origin: string; close: () => Promise<void> }> {
  const types: Record<string, string> = {
    '.html': 'text/html',
    '.json': 'application/json',
    '.png': 'image/png',
    '.woff2': 'font/woff2',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp',
    '.mp4': 'video/mp4',
  }
  const server = http.createServer((request, response) => {
    const pathname = decodeURIComponent(new URL(request.url ?? '/', 'http://host').pathname)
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

    test('the page keeps to the screen, the doodle clear of its title, and goes from the film to the way in', async ({
      page,
    }) => {
      const server = await serve()
      const errors: string[] = []

      try {
        await visit(page, server.origin, errors)
        await expect(page).toHaveTitle('Yink')
        await expect(page.locator('.brand')).toHaveText('Yink')
        await expect(page.locator('.command')).toHaveAttribute(
          'data-copy', 'curl -fsSL https://yink.app/install | sh',
        )
        await expect(page.getByRole('link', { name: 'Get it on GitHub' })).toHaveAttribute(
          'href', 'https://github.com/bout3fiddy/yink',
        )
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

        // After the opening and its film, the page goes straight to the way to get it, and a hello.
        const parts = await page.locator('main > section').evaluateAll((all) => all.map((one) => one.className))
        expect(parts).toEqual(['hello wrap', 'bye wrap', 'hi wrap'])
        const x = 'https://x.com/fiddyresearch'
        await expect(page.getByRole('link', { name: 'Say hi on X' })).toHaveAttribute('href', x)
        await expect(page.getByRole('link', { name: 'Say hi to @fiddyresearch on X' })).toHaveAttribute('href', x)
        await expect(page.getByRole('link', { name: '@fiddyresearch on X', exact: true })).toHaveAttribute('href', x)
        const hello = await page.locator('.hi__handle').evaluate((handle) => {
          const parts = [handle, ...handle.querySelectorAll('svg, span')].map((one) => one.getBoundingClientRect())
          return { left: Math.min(...parts.map((box) => box.left)), right: Math.max(...parts.map((box) => box.right)) }
        })
        expect(hello.left).toBeGreaterThanOrEqual(0)
        expect(hello.right).toBeLessThanOrEqual(wide.view)

        // The doodle's figures answer a key as they answer a tap.
        await page.evaluate(() => scrollTo(0, 0))
        const cat = page.getByRole('button', { name: 'Poke the cat' })
        await cat.focus()
        await page.keyboard.press('Enter')
        await expect(cat).toHaveClass(/\bpoke\b/)

        expect(errors).toEqual([])
      } finally {
        await server.close()
      }
    })
  })
}

// The opening title's least size once fitted only the page's own font on a phone 390 wide: in
// the wider font a Linux computer falls back to, and on any narrower phone, its ring ran past
// the edge and widened the whole page. It is set as small as keeps it on the screen, here in the
// font the page falls back to, its own not loaded. Found beside it: the row of two buttons at
// the foot did the same on screens 641 to 779 wide, and on a phone 320 wide, in Linux's wider
// font, the name at the foot and the nav's pill did too.
test.describe('on a small phone', () => {
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true })

  test('the title and its ring keep to the screen', async ({ page }) => {
    const server = await serve()
    const errors: string[] = []

    try {
      await visit(page, server.origin, errors)
      const fit = () =>
        page.evaluate(() => {
          const boxes = [...document.querySelectorAll('.hello__title > .word, .ring')].map((element) =>
            element.getBoundingClientRect(),
          )
          return {
            page: document.documentElement.scrollWidth,
            view: innerWidth,
            left: Math.floor(Math.min(...boxes.map((box) => box.left))),
            right: Math.ceil(Math.max(...boxes.map((box) => box.right))),
          }
        })
      const small = await fit()
      expect(small.page).toBe(small.view)
      expect(small.left).toBeGreaterThanOrEqual(0)
      expect(small.right).toBeLessThanOrEqual(small.view)

      // The nav's pill keeps its name, the hello on X and the button inside the screen's margin.
      const nav = await page.locator('.nav').evaluate((pill) => {
        const box = pill.getBoundingClientRect()
        const inside = [...pill.querySelectorAll('a')].filter((link) => link.offsetParent !== null)
        return { left: box.left, right: box.right, overflows: inside.some((link) => link.getBoundingClientRect().right > box.right) }
      })
      expect(nav.left).toBeGreaterThanOrEqual(12)
      expect(nav.right).toBeLessThanOrEqual(small.view - 12)
      expect(nav.overflows).toBe(false)

      // Turned on its side, the two buttons at the foot ran past the edge at this width, 700
      // across in one row: they take two.
      await page.setViewportSize({ width: 700, height: 360 })
      const turned = await fit()
      expect(turned.page).toBe(turned.view)
      expect(turned.right).toBeLessThanOrEqual(turned.view)
      const buttons = await page.locator('.actions .button').evaluateAll((all) =>
        all.map((one) => one.getBoundingClientRect()).map((box) => [box.top, box.right]),
      )
      expect(buttons).toHaveLength(2)
      expect(buttons[1]![0]).toBeGreaterThan(buttons[0]![0])
      expect(Math.max(buttons[0]![1], buttons[1]![1])).toBeLessThanOrEqual(turned.view)
      expect(errors).toEqual([])
    } finally {
      await server.close()
    }
  })
})

// The film loops on the board in the opening, silent and with no controls; a press of Play puts
// the whole film there, from the start, with its sound and controls, and its end brings the loop
// back. Decoding is left out: the end is told to the page as the browser tells it.
test.describe('on the iPad, the film', () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true })

  test('plays whole on a press, and gives the board back to its loop at the end', async ({ page }) => {
    const server = await serve()
    const errors: string[] = []

    try {
      await visit(page, server.origin, errors)
      const state = () =>
        page.evaluate(() => {
          const loop = document.querySelector<HTMLVideoElement>('.easel__loop')!
          const film = document.querySelector<HTMLVideoElement>('.easel__film')!
          return {
            loop: { muted: loop.muted, controls: loop.controls, shown: loop.checkVisibility() },
            film: { muted: film.muted, controls: film.controls, shown: film.checkVisibility() },
            play: document.querySelector('.easel__play')!.checkVisibility(),
          }
        })
      expect(await state()).toEqual({
        loop: { muted: true, controls: false, shown: true },
        film: { muted: false, controls: true, shown: false },
        play: true,
      })

      await page.getByRole('button', { name: 'Play the film, with sound' }).tap()
      expect(await state()).toEqual({
        loop: { muted: true, controls: false, shown: false },
        film: { muted: false, controls: true, shown: true },
        play: false,
      })

      await page.locator('.easel__film').dispatchEvent('ended')
      expect((await state()).play).toBe(true)
      expect((await state()).film.shown).toBe(false)
      expect(errors).toEqual([])
    } finally {
      await server.close()
    }
  })
})

test('every picture and recording the page names, and its link preview, is in site/', async ({ page }) => {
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
      // The link preview is named at the address the site is served from.
      const preview = document.querySelector('meta[property="og:image"]')?.getAttribute('content')
      if (preview) found.add(new URL(new URL(preview).pathname, location.href).href)
      return [...found].filter((url) => url.startsWith(location.origin))
    })
    expect(named.length).toBeGreaterThan(5)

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

// A tap on one of the cast once made no sound on the iPad, whose sound wakes only on a press and
// not at once, and showed a grey box where the tap landed. Here the sound wakes late, as there.
test.describe('on the iPad, the cast', () => {
  test.use({ viewport: { width: 1180, height: 820 }, hasTouch: true })

  test('answers a first tap with its voice, and no box where the tap lands', async ({ page }) => {
    const server = await serve()
    const errors: string[] = []

    try {
      await page.addInitScript(() => {
        const Real = window.AudioContext
        const started: number[] = []
        ;(window as unknown as { started: number[] }).started = started
        window.AudioContext = class extends Real {
          constructor() {
            super()
            void super.suspend()
          }
          resume() {
            return new Promise<void>((done) => setTimeout(() => void super.resume().then(done), 80))
          }
          createOscillator() {
            started.push(performance.now())
            return super.createOscillator()
          }
        } as typeof AudioContext
      })
      await visit(page, server.origin, errors)
      const cat = page.getByRole('button', { name: 'Poke the cat' })
      expect(await cat.evaluate((element) => getComputedStyle(element).webkitTapHighlightColor)).toBe('rgba(0, 0, 0, 0)')
      await cat.tap()
      await page.waitForFunction(() => (window as unknown as { started: number[] }).started.length > 0)
      expect(errors).toEqual([])
    } finally {
      await server.close()
    }
  })
})

// The docs, built from src/docs into a copy of site/ as `bun run build:site` lays them out. A
// search finds a page by its words, a section by its heading, and goes there; Escape closes it at
// once, where a search field would only clear its words. On a phone the pages are a drawer the
// height of the screen: it once stopped where its list did, the page showing under it.
test.describe('the docs', () => {
  const built = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-site-'))
  fs.cpSync(site, built, { recursive: true })
  docs_build(built)
  test.afterAll(() => fs.rmSync(built, { recursive: true, force: true }))

  async function open(page: Page, slug: string, errors: string[]) {
    const server = await serve(built)
    page.on('pageerror', (error) => errors.push(String(error)))
    await page.route(/fonts\.(googleapis|gstatic)\.com/, (route) => route.abort())
    await page.goto(`${server.origin}/docs/${slug}.html`)
    return server
  }

  test.describe('on a computer', () => {
    test.use({ viewport: { width: 1440, height: 900 } })

    test('a search finds a page by its words and goes to it', async ({ page }) => {
      const errors: string[] = []
      const server = await open(page, 'installation', errors)

      try {
        await page.keyboard.press('/')
        const search = page.getByRole('dialog', { name: 'Search the documentation' })
        await expect(search).toBeVisible()
        await page.keyboard.type('pair')
        const found = search.locator('a b')
        await expect(found.first()).toHaveText('pair')
        await expect(found.nth(1)).toHaveText('Pair a device')

        await page.keyboard.press('Escape')
        await expect(search).toBeHidden()

        await page.keyboard.press('/')
        await page.keyboard.type('environment variables')
        await expect(found.first()).toHaveText('Environment variables')
        await page.keyboard.press('Enter')
        await expect(page).toHaveURL(/installation\.html#variables$/)
        expect(errors).toEqual([])
      } finally {
        await server.close()
      }
    })
  })

  test.describe('on a phone', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

    test('the pages are a drawer the height of the screen, and a page closes it', async ({ page }) => {
      const errors: string[] = []
      const server = await open(page, 'installation', errors)

      try {
        await page.getByRole('button', { name: 'Pages' }).tap()
        const pages = page.getByRole('navigation', { name: 'Pages' })
        await expect(pages).toBeInViewport()
        await page.waitForFunction(() => {
          const side = document.querySelector('.side')!.getBoundingClientRect()
          return side.left === 0 && side.bottom === innerHeight
        })
        await pages.getByRole('link', { name: 'Pair a device' }).tap()
        await expect(page).toHaveURL(/pairing\.html$/)
        await expect(page.getByRole('heading', { level: 1 })).toHaveText('Pair a device')
        await expect(pages).not.toBeInViewport()
        expect(errors).toEqual([])
      } finally {
        await server.close()
      }
    })
  })
})
