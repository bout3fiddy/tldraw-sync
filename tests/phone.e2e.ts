// The board on a phone, either way up. Upright: the board's name stays, the drawing tools lie
// along the bottom, the chat rises from the bottom and rests halfway with the drawing's middle
// kept in sight above it, pulled up it shares its top row with Chat, and the list of boards
// takes the whole screen with nothing over it. Sideways: every tool is on screen, and the chat
// lies beside the drawing as on the iPad. The iPad itself keeps its column of tools.

import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import path from 'node:path'
import { canvas_editor } from './canvas_editor'
import {
  board_linked,
  chat_button,
  chat_open,
  ipad_portrait,
  phases,
  sketch_open,
  surface,
} from './whiteboard_board'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

// An iPhone 15 Pro's page, in its browser, upright and sideways.
const upright = { width: 393, height: 659 }
const sideways = { width: 734, height: 343 }

const tools = ['Pen', 'Eraser', 'Undo', 'Redo', 'Fit drawing', 'Paste picture']
const strip = (page: Page) => page.getByRole('navigation', { name: 'Drawing tools' })
const grip = (page: Page) => page.getByRole('separator', { name: 'Chat height' })
const drawer = (page: Page) => page.getByRole('complementary', { name: 'Chat' })
const box = async (locator: Locator) => (await locator.boundingBox())!

async function phone(browser: Browser, url: string, size: { width: number; height: number }) {
  const context = await browser.newContext({ viewport: size, hasTouch: true })
  const page = await context.newPage()
  await page.goto(url)
  await expect(surface(page)).toBeVisible()
  await expect(strip(page)).toBeVisible()
  return page
}

// Every tool wholly on the screen.
async function tools_seen(page: Page) {
  for (const name of tools) {
    await expect(strip(page).getByRole('button', { name, exact: true })).toBeInViewport({
      ratio: 1,
    })
  }
}

// The middle of what the canvas shows, on the page.
async function middle(page: Page) {
  const editor = await canvas_editor(page)

  try {
    return await editor.evaluate((editor) => editor.getViewportPageBounds().center.toJson())
  } finally {
    await editor.dispose()
  }
}

// The widest blur of any layer of an element's shadow.
function blur_px(locator: Locator) {
  return locator.evaluate((element) => {
    const layer = /(-?[\d.]+)px (-?[\d.]+)px ([\d.]+)px/g
    const layers = getComputedStyle(element).boxShadow.matchAll(layer)
    return Math.max(0, ...[...layers].map((layer) => Number(layer[3])))
  })
}

// The masks an element is painted through: none, for one that never fades.
function masks(locator: Locator) {
  return locator.evaluate((element) => {
    const style = getComputedStyle(element)
    return [style.maskImage, style.webkitMaskImage].filter((one) => one && one !== 'none')
  })
}

// The drawer's top, once it has come to rest.
async function rested_top(page: Page) {
  await expect
    .poll(() =>
      drawer(page).evaluate((element) =>
        element.getAnimations().every((animation) => animation.playState === 'finished'),
      ),
    )
    .toBe(true)
  return (await box(drawer(page))).y
}

test('the board on a phone, upright and sideways', async ({ browser }) => {
  await board_linked(browser, async ({ root, cli, session, origin }) => {
    const project = String(cli('project-create', '--name', 'Coffee app').project.id)
    expect(cli('session-move', '--session', session, '--project', project).status).toBe('success')
    expect(cli('session-rename', '--session', session, '--name', 'Sign-up').status).toBe('success')
    const joined = cli(
      'whiteboard-join',
      '--session',
      session,
      '--label',
      'Tester',
      '--out',
      path.join(root, 'tester.json'),
    )
    expect(joined.code).toBe('joined')
    const url = `${origin}/s/${session}/draw`
    const page = await phone(browser, url, upright)

    try {
      await phases(
        async () => {
          await page.setViewportSize(upright)
          await sketch_open(page)
        },
        [
          [
            'upright, the name stays and the tools lie along the bottom',
            async () => {
              await expect(page.locator('.title__name')).toContainText('Sign-up')
              await expect(page.locator('.title__name')).toBeInViewport({ ratio: 1 })
              await expect(page.locator('.title__project')).toBeHidden()
              await tools_seen(page)
              const tools = await box(strip(page))
              expect(tools.width).toBeGreaterThan(tools.height)
              expect(tools.y + tools.height).toBeGreaterThan(upright.height - 100)
              const pen = await box(strip(page).getByRole('button', { name: 'Pen', exact: true }))
              const paste = await box(strip(page).getByRole('button', { name: 'Paste picture' }))
              expect(Math.abs(pen.y - paste.y)).toBeLessThan(1)
            },
          ],
          [
            'the chat rests halfway, the drawing above it keeping its middle',
            async () => {
              const before = await middle(page)
              await chat_open(page)
              const top = await rested_top(page)
              expect(Math.abs(top - upright.height * 0.46)).toBeLessThan(2)
              await expect(surface(page)).toBeVisible()
              const canvas = await box(surface(page))
              expect(Math.abs(canvas.y + canvas.height - top)).toBeLessThan(2)
              expect(canvas.width).toBe(upright.width)
              await expect(strip(page)).toBeHidden()
              const after = await middle(page)
              expect(Math.abs(after.y - before.y)).toBeLessThan(1)
              expect(Math.abs(after.x - before.x)).toBeLessThan(1)
              await page.screenshot({ path: test.info().outputPath('phone-half.png') })
            },
          ],
          [
            'no shade, a thread cut clean at both ends, and a line to a chat in the list',
            async () => {
              await chat_open(page)
              expect(await blur_px(drawer(page))).toBe(0)
              expect(await masks(page.locator('.chat__scroll'))).toEqual([])
              const chats = page.locator('[aria-controls="chat-rooms"]')
              await chats.click()
              const rows = page.locator('.chat__room')
              await expect(rows.first()).toBeVisible()

              for (const row of await rows.all()) {
                expect((await box(row)).height).toBeLessThanOrEqual(48)
                await expect(row.locator('.chat__room-line')).toBeHidden()
              }

              await page.screenshot({ path: test.info().outputPath('phone-chats.png') })
              await chats.click()
              await expect(page.locator('.chat__rooms')).toBeHidden()
            },
          ],
          [
            'pressed, the grip takes the chat up, where it shares its top row with Chat',
            async () => {
              await chat_open(page)
              await grip(page).click()
              await expect(grip(page)).toHaveAttribute('aria-valuenow', '100')
              expect(await rested_top(page)).toBe(0)
              const head = await box(page.locator('.chat__head-row'))
              const toggle = await box(page.locator('.corner'))
              expect(head.x + head.width).toBeLessThanOrEqual(toggle.x)
              const middle_of = (one: { y: number; height: number }) => one.y + one.height / 2
              expect(Math.abs(middle_of(head) - middle_of(toggle))).toBeLessThan(4)
              await page.screenshot({ path: test.info().outputPath('phone-full.png') })
              await grip(page).click()
              await expect(grip(page)).toHaveAttribute('aria-valuenow', '54')
              expect(Math.abs((await rested_top(page)) - upright.height * 0.46)).toBeLessThan(2)
            },
          ],
          [
            'the grip pulled down far puts the chat away, and short of that it settles back',
            async () => {
              await chat_open(page)
              const at = await box(grip(page))
              const x = at.x + at.width / 2
              const y = at.y + at.height / 2
              await page.mouse.move(x, y)
              await page.mouse.down()

              for (let i = 1; i <= 4; i++) await page.mouse.move(x, y + i * 10, { steps: 2 })

              await page.waitForTimeout(150)
              await page.mouse.up()
              await expect(chat_button(page)).toHaveAttribute('aria-expanded', 'true')
              expect(Math.abs((await rested_top(page)) - upright.height * 0.46)).toBeLessThan(2)
              await page.mouse.move(x, y)
              await page.mouse.down()

              for (let i = 1; i <= 10; i++) await page.mouse.move(x, y + i * 20, { steps: 2 })

              await page.mouse.up()
              await expect(chat_button(page)).toHaveAttribute('aria-expanded', 'false')
              await expect(drawer(page)).toHaveCount(0)
              await tools_seen(page)
            },
          ],
          [
            'the list of boards takes the whole screen, with nothing over it',
            async () => {
              await page.getByRole('button', { name: 'Boards', exact: true }).click()
              const list = page.getByRole('complementary', { name: 'Boards' })
              await expect(list).toBeVisible()
              await expect
                .poll(async () => {
                  const rail = await box(list)
                  return [rail.x, rail.width]
                })
                .toEqual([0, upright.width])
              await expect(chat_button(page)).toBeHidden()
              const close = page.getByRole('button', { name: 'Close the list of boards' })
              await expect(close).toBeInViewport({ ratio: 1 })
              await close.click()
              await expect(list).toHaveCount(0)
              await expect(chat_button(page)).toBeVisible()
            },
          ],
          [
            'sideways, every tool is on screen and the chat lies beside the drawing',
            async () => {
              await page.setViewportSize(sideways)
              await tools_seen(page)
              await expect(page.locator('.title__project')).toBeVisible()
              await chat_open(page)
              await expect(grip(page)).toHaveCount(0)
              await expect(page.getByRole('separator', { name: 'Chat width' })).toBeVisible()
              const chat = await box(drawer(page))
              const canvas = await box(surface(page))
              expect(chat.x).toBeGreaterThan(300)
              expect(chat.y).toBe(0)
              expect(Math.abs(canvas.width - chat.x)).toBeLessThan(2)
              await expect(surface(page)).toBeVisible()
              await tools_seen(page)
              const tools = await box(strip(page))
              expect(tools.x + tools.width).toBeLessThanOrEqual(chat.x)
              const head = await box(page.locator('.chat__head-row'))
              const toggle = await box(page.locator('.corner'))
              expect(head.y + head.height).toBeLessThan(toggle.y + toggle.height + 4)
              await page.screenshot({ path: test.info().outputPath('phone-sideways.png') })
            },
          ],
          [
            'the iPad keeps its column of tools and the chat beside the drawing',
            async () => {
              await page.setViewportSize(ipad_portrait)
              const tools = await box(strip(page))
              expect(tools.height).toBeGreaterThan(tools.width)
              expect(tools.x).toBeLessThan(40)
              await chat_open(page)
              await expect(grip(page)).toHaveCount(0)
              const chat = await box(drawer(page))
              expect(chat.y).toBe(0)
              expect(chat.x).toBeGreaterThan(300)
              await expect(strip(page)).toBeVisible()
            },
          ],
        ],
      )
    } finally {
      await page.context().close()
    }
  })
})

// An answer pulled up on a phone. On 2026-12-08 the person saw words smear under the chat's
// head, Copy alone on a row below its code, and a long address broken mid-name across lines.
const address = 'https://pnmgcjutgde9.tldraw-sync.com/s/7592756392000006/draw'
const glide = 'const glide = row.animate([{ translate: `0 ${from_px}px` }, { translate: "0 0" }])'
const pulled_up = [
  'The rows glide into place now.',
  '',
  ...Array.from({ length: 6 }, (_, n) => `- **Row ${n + 1}:** the others make room for it.`),
  '',
  'The change is in `src/client/rail_drag.ts`:',
  '',
  '```ts',
  glide,
  '```',
  '',
  `Reload the board to see it:\n${address}`,
].join('\n')

test('an answer on a phone reads to its edges, cut clean', async ({ browser }) => {
  await board_linked(browser, async ({ bound, session, origin }) => {
    const key = '00000000-0000-7000-8000-000000000041'
    expect(bound('say', '--idempotency-key', key, '--message', pulled_up).code).toBe('message_sent')
    const page = await phone(browser, `${origin}/s/${session}/draw`, upright)

    try {
      await chat_open(page)
      await grip(page).click()
      await expect(grip(page)).toHaveAttribute('aria-valuenow', '100')
      expect(await rested_top(page)).toBe(0)
      const answer = page.locator('.chat__answer').filter({ hasText: 'glide into place' })
      const link = answer.getByRole('link', { name: address, exact: true })
      await expect(link).toBeVisible()

      // Words under the head are cut clean: the thread is painted through no mask.
      const thread = page.locator('.chat__scroll')
      await thread.evaluate((one) => (one.scrollTop = one.scrollHeight / 3))
      expect(await masks(thread)).toEqual([])

      // On the phone the address is too long for the line: its middle gives way, its end stays.
      await read_to_edges(page, answer, link, 'phone')
      const start = link.locator('.chat-text__link-start')
      expect(await start.evaluate((one) => one.scrollWidth - one.clientWidth)).toBeGreaterThan(0)
      await expect(link.locator('.chat-text__link-end')).toBeInViewport({ ratio: 1 })

      await page.setViewportSize(ipad_portrait)
      await chat_open(page)
      await read_to_edges(page, answer, link, 'ipad')
    } finally {
      await page.context().close()
    }
  })
})

// The code's Copy is in its well, beside the first line and over none of the code, a full touch
// target; the address is one line within the answer, named and opened by the whole of it.
async function read_to_edges(page: Page, answer: Locator, link: Locator, size: string) {
  const well = answer.locator('.chat-code')
  const copy = well.getByRole('button', { name: 'Copy code' })
  await copy.scrollIntoViewIfNeeded()
  const [held, code, stone] = await Promise.all([
    box(well),
    box(well.locator('.chat-code__scroll')),
    box(copy),
  ])
  expect(stone.x + stone.width, size).toBeLessThanOrEqual(held.x + held.width)
  expect(stone.y, size).toBeGreaterThanOrEqual(held.y)
  expect(stone.y + stone.height, size).toBeLessThan(code.y + code.height)
  expect(code.x + code.width, size).toBeLessThanOrEqual(stone.x)
  const reach = await copy.evaluate((element) => {
    const shown = element.getBoundingClientRect()
    const [x, y] = [shown.left + shown.width / 2, shown.top + shown.height / 2]
    const touched = (dx: number, dy: number) =>
      document.elementFromPoint(x + dx, y + dy) === element
    return [touched(-21, 0), touched(21, 0), touched(0, -21), touched(0, 21)]
  })
  expect(reach, size).toEqual([true, true, true, true])

  await expect(link).toHaveAttribute('href', address)
  await expect(link).toHaveAttribute('title', address)
  await expect(link).toHaveText('pnmgcjutgde9.tldraw-sync.com/s/7592756392000006/draw')
  await link.scrollIntoViewIfNeeded()
  const [line, words] = await Promise.all([box(link), box(answer)])
  const line_px = await link.evaluate((element) => parseFloat(getComputedStyle(element).lineHeight))
  expect(line.height, size).toBeLessThan(line_px * 1.5)
  expect(line.x, size).toBeGreaterThanOrEqual(words.x)
  expect(line.x + line.width, size).toBeLessThanOrEqual(words.x + words.width + 0.5)
  const sideways = await page
    .locator('.chat__scroll')
    .evaluate((thread) => thread.scrollWidth - thread.clientWidth)
  expect(sideways, size).toBeLessThanOrEqual(0)
  await page.screenshot({ path: test.info().outputPath(`${size}-answer.png`) })
}
