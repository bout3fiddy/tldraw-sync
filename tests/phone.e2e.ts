// The board on a phone, either way up. Upright: the board's name stays, the drawing tools lie
// along the bottom, the chat rises from the bottom and rests halfway with the drawing's middle
// kept in sight above it, pulled up it shares its top row with Chat, and the list of boards
// takes the whole screen with nothing over it: one face on one lane, its menus held rather than
// dotted down the side, a new project named where it will stand. Its top row is round stones of
// the phone's own size, none over another in any state. Sideways: every tool is on screen, and
// the chat lies beside the drawing as on the iPad. The iPad itself keeps its column of tools and
// its pills.

import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { canvas_editor } from './canvas_editor'
import { finger_draw } from './finger'
import { rail_hold, rail_slide } from './rail_slide'
import {
  board_linked,
  chat_button,
  chat_choose,
  chat_open,
  chat_send,
  chats_open,
  command,
  field,
  ipad_portrait,
  phases,
  rail_new,
  rail_rest,
  room,
  selection_button,
  send_button,
  sketch_open,
  start_disposable,
  surface,
} from './whiteboard_board'
import { layout_faults } from './layout_faults'
import { strip_menu, strip_open } from './top_strip'

// No trace: a private host binding never belongs in a browser recording.
test.use({ trace: 'off' })

// An iPhone 15 Pro's page, in its browser, upright and sideways.
const upright = { width: 393, height: 659 }
const sideways = { width: 734, height: 343 }

const tools = ['Pen', 'Eraser', 'Comment', 'Undo', 'Redo', 'Fit drawing', 'Paste picture']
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

// How many lines of the field's words stand partly in its window, cut by its edge: the words
// of each line, from their tallest letter to their deepest, not the space between lines.
function lines_cut(locator: Locator) {
  return locator.evaluate((element) => {
    const shown = element.getBoundingClientRect()
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
    const lines: DOMRect[] = []

    for (let text = texts.nextNode(); text !== null; text = texts.nextNode()) {
      const words = document.createRange()
      words.selectNodeContents(text)
      lines.push(...words.getClientRects())
    }

    return lines.filter(
      (line) =>
        line.bottom > shown.top &&
        line.top < shown.bottom &&
        (line.top < shown.top - 0.5 || line.bottom > shown.bottom + 0.5),
    ).length
  })
}

// The message field: one line between the attachment and the controls; more take the field's
// whole width, with the attachment, the microphone and Send in a row beneath, and past six
// lines they scroll with no line cut. It is a box of plain words, not a form control, so Chrome on the iPhone
// lays no bar of passwords and cards over the keyboard.
async function message_field(page: Page) {
  await chat_open(page)
  const input = field(page)
  const plate = await box(page.locator('.chat__plate'))
  const voice = page.locator('.chat__plate .chat__voice')
  expect(await input.evaluate((one) => [one.localName, one.contentEditable])).toEqual([
    'div',
    'plaintext-only',
  ])
  await input.fill('Easier on the phone')
  expect((await box(input)).x).toBe((await box(selection_button(page))).x + 44)
  await expect(voice).toBeVisible()

  // The first line fits the whole width but not the room beside the controls.
  const five = [
    'Can you make the boards list easier',
    'to use on the phone?',
    'The rows feel tiny,',
    'the close is hard to reach,',
    'and the names get cut off.',
  ]
  await input.fill(five.join('\n'))
  const words = await box(input)
  expect([words.x, words.width]).toEqual([plate.x + 4, plate.width - 8])
  expect(words.height).toBe(5 * 24)
  const clip = await box(selection_button(page))
  const send = await box(send_button(page))
  expect(clip.y).toBeGreaterThanOrEqual(words.y + words.height)
  expect(send.y).toBe(clip.y)
  expect(clip.x).toBe(plate.x + 4)
  expect(send.x + send.width).toBe(plate.x + plate.width - 4)
  // The microphone stays with words typed first, long ones too: on the row beneath, before
  // Send, and never over the words.
  await expect(voice).toBeVisible()
  const mic = await box(voice)
  expect(mic.y).toBeGreaterThanOrEqual(words.y + words.height)
  expect(mic.y + mic.height / 2).toBe(send.y + send.height / 2)
  expect(mic.x + mic.width).toBeLessThanOrEqual(send.x)
  expect(mic.x).toBeGreaterThanOrEqual(clip.x + clip.width)
  expect(await input.evaluate((one) => one.scrollHeight <= one.clientHeight)).toBe(true)
  expect(await lines_cut(input)).toBe(0)
  await shot(page, 'phone-field-five.png')

  await input.fill([...five, ...five].join('\n'))
  expect((await box(input)).height).toBe(6 * 24)
  expect(await input.evaluate((one) => one.scrollHeight > one.clientHeight)).toBe(true)
  expect(await lines_cut(input)).toBe(0)
  await shot(page, 'phone-field-ten.png')
  await input.evaluate((one) => (one.scrollTop = 0))
  expect(await lines_cut(input)).toBe(0)

  await input.fill('')
  expect((await box(input)).height).toBe(44)
  await expect(voice).toBeVisible()
}

// Where the words of each row of the list of boards begin: Home's and Settings', each project's
// and board's name, and the heading over the boards in none.
function lanes(list: Locator) {
  return list.evaluate((rail) => {
    const words = '.rail__place span, .rail__project-name, .rail__name, .rail__loose'
    return [...rail.querySelectorAll(words)].map((element) => {
      const range = document.createRange()
      range.selectNodeContents(element)
      return Math.round(range.getBoundingClientRect().left)
    })
  })
}

// The face of a project's name and of a board's, the one not on screen.
function faces(list: Locator) {
  return list.evaluate((rail) =>
    ['.rail__project-name', '.rail__item:not([data-active="true"]) .rail__name'].map((one) => {
      const style = getComputedStyle(rail.querySelector(one)!)
      return [style.fontFamily, style.fontSize, style.fontWeight, style.color]
    }),
  )
}

// The buttons a row of the list shows: only a caret, and an open project's plus.
function buttons_shown(list: Locator) {
  return list.locator('.rail__nav button').evaluateAll((buttons) =>
    buttons
      .filter((button) => button.getBoundingClientRect().width > 1)
      .map((button) => button.getAttribute('aria-label')),
  )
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
              await strip_open(page)
              await expect(page.locator('.title__name')).toContainText('Sign-up')
              await expect(page.locator('.title__name')).toBeInViewport({ ratio: 1 })
              await expect(page.locator('.title__project')).toBeInViewport({ ratio: 1 })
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
              await shot(page, 'phone-half.png')
            },
          ],
          [
            'a long message has the field to itself, and no line of it is cut',
            () => message_field(page),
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
                expect(Math.abs((await box(row)).height - 48)).toBeLessThan(1)
                await expect(row.locator('.chat__room-line')).toBeHidden()
              }

              await shot(page, 'phone-chats.png')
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
              await shot(page, 'phone-full.png')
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
              await strip_open(page)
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
            'the list of boards: one face on one lane, no dots, held for its menu',
            async () => {
              expect(cli('session-create', '--name', 'Menu').status).toBe('success')
              await strip_open(page)
              await page.getByRole('button', { name: 'Boards', exact: true }).click()
              const list = page.getByRole('complementary', { name: 'Boards' })
              const untitled = list.getByRole('link', { name: 'Untitled board' })
              const menu = list.getByRole('link', { name: 'Menu' })
              await expect(menu).toBeVisible()
              const starts = await lanes(list)
              expect(starts.length).toBeGreaterThanOrEqual(4)
              expect(new Set(starts).size).toBe(1)
              const [project, board] = await faces(list)
              expect(board).toEqual([project![0], '16px', '400', project![3]])
              expect(project!.slice(1, 3)).toEqual(['16px', '600'])
              const shown = await buttons_shown(list)
              for (const name of shown) expect(name).toMatch(/^(Fold|New board in) /)
              await expect(list.getByRole('button', { name: /^Actions for / })).toHaveCount(4)
              await shot(page, 'phone-boards.png')

              // Folded, a project says how many boards it holds, in its plus's place.
              await list.getByRole('button', { name: 'Fold Coffee app' }).click()
              await expect(list.getByRole('link', { name: /^Coffee app/ })).toContainText('1 board')
              await expect(list.getByRole('button', { name: /^New board in/ })).toHaveCount(0)
              await list.getByRole('button', { name: 'Fold Coffee app' }).click()

              // Held and let go, a row brings its menu; held and moved, it is filed.
              await rail_hold(page, untitled)
              await expect(list.getByRole('menuitem')).toHaveText(['Rename', 'Prompt', 'Packs', 'Delete'])
              await page.keyboard.press('Escape')
              await expect(list.getByRole('menu')).toHaveCount(0)
              const coffee = list.locator('.rail__project-head', { hasText: 'Coffee app' })
              await rail_slide(page, menu, -1, coffee.and(list.locator('[data-target]')))
              const filed = list.getByRole('region', { name: 'Coffee app' })
              await expect(filed.getByRole('link', { name: 'Menu' })).toBeVisible()
              await expect(list.getByRole('menu')).toHaveCount(0)
              await list.getByRole('button', { name: 'Close the list of boards' }).click()
              await expect(list).toHaveCount(0)
            },
          ],
          [
            'a new project is named where it will stand, with nothing opening under it',
            async () => {
              await strip_open(page)
              await page.getByRole('button', { name: 'Boards', exact: true }).click()
              const list = page.getByRole('complementary', { name: 'Boards' })
              const first = list.locator('.rail__project-head').first()
              await expect(first).toBeVisible()
              const before = await box(first)
              await rail_new(list, 'New project')
              const field = list.getByRole('textbox', { name: 'Project name' })
              await expect(field).toBeFocused()

              // The plus's menu folds away above the field, which then stands where it will.
              await rail_rest(list)
              const named = await box(field)
              expect(Math.abs(named.y - before.y)).toBeLessThan(1)
              const under = (await box(first)).y - (named.y + named.height)
              expect(under).toBeGreaterThanOrEqual(0)
              expect(under).toBeLessThanOrEqual(8)
              await shot(page, 'phone-new-project.png')
              await field.fill('Kitchen')
              await field.press('Enter')
              const made = list.locator('.rail__project-head', { hasText: 'Kitchen' })
              await expect(made).toBeVisible()
              expect(Math.abs((await box(made)).y - named.y)).toBeLessThan(1)
              await list.getByRole('button', { name: 'Close the list of boards' }).click()
              await expect(list).toHaveCount(0)
            },
          ],
          [
            'sideways, every tool is on screen and the chat lies beside the drawing',
            async () => {
              await page.setViewportSize(sideways)
              await tools_seen(page)
              await strip_open(page)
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
              await shot(page, 'phone-sideways.png')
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
  ...Array.from({ length: 12 }, (_, n) => `- **Row ${n + 1}:** the others make room for it.`),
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

// Pulled up, the head row is in the way of reading: read down, it slips up and the messages take
// its room; the first move up brings it back. The way back down, Chat's stone, stays.
test('a phone chat pulled up gives its head to the messages while they are read down', async ({
  browser,
}) => {
  await board_linked(browser, async ({ bound, session, origin }) => {
    const key = '00000000-0000-7000-8000-000000000043'
    expect(bound('say', '--idempotency-key', key, '--message', pulled_up).code).toBe('message_sent')
    const page = await phone(browser, `${origin}/s/${session}/draw`, upright)

    try {
      await chat_open(page)
      await grip(page).click()
      await expect(grip(page)).toHaveAttribute('aria-valuenow', '100')
      const head = page.locator('.chat__head')
      const thread = page.locator('.chat__scroll')
      const at = (to: number) => thread.evaluate((one, top) => (one.scrollTop = top), to)
      // A thread still growing, as the sheet rises or the head goes, is not being read.
      const settled = () =>
        expect
          .poll(async () => {
            const before = await thread.evaluate((one) => one.clientHeight)
            await page.waitForTimeout(350)
            return before === (await thread.evaluate((one) => one.clientHeight))
          })
          .toBe(true)
      const foot = async () => (await box(head)).y + (await box(head)).height
      expect(await foot()).toBeGreaterThan(40)

      // Read down from the middle of the thread: the head goes up out of the screen.
      await settled()
      await at(60)
      await page.evaluate(() => new Promise(requestAnimationFrame))
      await at(150)
      await expect.poll(foot).toBeLessThanOrEqual(1)
      await expect(chat_button(page)).toBeInViewport({ ratio: 1 })

      // The first move up brings it back.
      await settled()
      await at(100)
      await expect.poll(foot).toBeGreaterThan(40)
    } finally {
      await page.context().close()
    }
  })
})

// On 2026-12-08 the halfway chat rose only by its grip: a finger drawn up on the messages, as
// anyone tries first, moved nothing. Now it rises from anywhere on it, and the messages still
// scroll under a finger drawn down, and under any finger once it is up. A real finger, as
// Chromium alone can be given one.
test('a finger drawn up anywhere on the halfway chat of a phone takes it up', async ({
  browser,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'a finger that scrolls needs Chromium input')
  await board_linked(browser, async ({ bound, session, origin }) => {
    const key = '00000000-0000-7000-8000-000000000042'
    expect(bound('say', '--idempotency-key', key, '--message', pulled_up).code).toBe('message_sent')
    const page = await phone(browser, `${origin}/s/${session}/draw`, upright)
    const thread = page.locator('.chat__scroll')
    const half = upright.height * 0.46
    const middle_of = (one: { x: number; y: number; width: number; height: number }) => ({
      x: one.x + one.width / 2,
      y: one.y + one.height / 2,
    })
    const scrolled = () => thread.evaluate((one) => one.scrollTop)

    try {
      await chat_open(page)
      expect(Math.abs((await rested_top(page)) - half)).toBeLessThan(2)
      const answer = page.locator('.chat__answer').filter({ hasText: 'glide into place' })
      await expect(answer).toBeVisible()
      expect(await thread.evaluate((one) => one.scrollHeight > one.clientHeight * 2)).toBe(true)

      // Drawn down, the finger scrolls the messages back, and the chat stays halfway.
      await thread.evaluate((one) => (one.scrollTop = one.scrollHeight))
      const newest = await scrolled()
      await finger_draw(page, middle_of(await box(thread)), 120)
      await expect.poll(scrolled).toBeLessThan(newest - 40)
      expect(Math.abs((await rested_top(page)) - half)).toBeLessThan(2)

      // Drawn up on the messages, the chat rises, and nothing scrolls under it: the list at its
      // top stays there as it grows.
      await thread.evaluate((one) => (one.scrollTop = 0))
      await finger_draw(page, middle_of(await box(thread)), -160)
      await expect(grip(page)).toHaveAttribute('aria-valuenow', '100')
      expect(await rested_top(page)).toBe(0)
      expect(await scrolled()).toBe(0)

      // Up, a finger drawn up scrolls the messages and leaves the chat where it is.
      await thread.evaluate((one) => (one.scrollTop = 0))
      await finger_draw(page, middle_of(await box(thread)), -160)
      await expect.poll(scrolled).toBeGreaterThan(40)
      await expect(grip(page)).toHaveAttribute('aria-valuenow', '100')
      expect(await rested_top(page)).toBe(0)

      // Back halfway, the chat rises from its head too, not only from its messages.
      await grip(page).click()
      await expect(grip(page)).toHaveAttribute('aria-valuenow', '54')
      expect(Math.abs((await rested_top(page)) - half)).toBeLessThan(2)
      const head = await box(page.locator('.chat__head'))
      await finger_draw(page, { x: head.x + head.width / 2, y: head.y + head.height - 6 }, -160)
      await expect(grip(page)).toHaveAttribute('aria-valuenow', '100')
      expect(await rested_top(page)).toBe(0)
    } finally {
      await page.context().close()
    }
  })
})

// The list of chats on a phone, pulled up. On 2026-12-08 its rows ended two thirds across the
// screen, the open chat's moss stopping mid-screen and a long name cut with a third of the
// width empty, and the agent at work had a soft glow round its disc.
const long_name = 'claude-projects-dashboard-and-the-landing-page'

test('the list of chats on a phone runs the full width, at work with no glow', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, cli, bound, session, origin }) => {
    const second = path.join(root, 'second.json')
    const target = ['--session', session]
    expect(cli('whiteboard-join', ...target, '--label', long_name, '--out', second).code).toBe(
      'joined',
    )
    const key = ['--idempotency-key', '00000000-0000-7000-8000-000000000081']
    const said = cli('whiteboard-say', '--binding', second, ...key, '--message', 'Hi')
    expect(said.code).toBe('message_sent')
    const page = await phone(browser, `${origin}/s/${session}/draw`, upright)

    try {
      // The first agent takes a request and says it is at work on it.
      await chat_open(page)
      await chat_choose(page, 'Agent')
      await chat_send(page, 'Check the rows')
      const [event] = bound('poll').events
      expect(bound('ack', '--event', event.id, '--state', 'received').code).toBe('acknowledged')
      expect(bound('ack', '--event', event.id, '--state', 'working').code).toBe('acknowledged')

      await grip(page).click()
      await expect(grip(page)).toHaveAttribute('aria-valuenow', '100')
      expect(await rested_top(page)).toBe(0)
      await chats_open(page)
      await list_reads_across(page, 'phone')
      await expect(room(page, 'Agent')).toHaveAttribute('aria-current', 'true')

      // A name is cut only where it meets the time.
      const long = room(page, long_name)
      const [name, time] = await Promise.all([
        box(long.locator('.chat__room-name')),
        box(long.locator('.chat__room-when')),
      ])
      expect(time.x - (name.x + name.width)).toBeLessThan(16)
      const cut = await long
        .locator('.chat__room-name')
        .evaluate((one) => one.scrollWidth - one.clientWidth)
      expect(cut).toBeGreaterThan(0)

      // The agent at work swells and settles, with no ring and no glow: nothing blurred.
      const disc = room(page, 'Agent').locator('.chat__disc')
      await expect(room(page, 'Agent')).toHaveAttribute('data-working', 'true')
      await expect(disc).toHaveCSS('animation-name', 'chat-disc-pulses')
      await expect(disc).toHaveCSS('outline-style', 'none')
      expect(await blur_px(disc)).toBe(0)
      await expect(disc).toHaveCSS('filter', 'none')
      await shot(page, 'phone-chats-full.png')

      // The iPad keeps its list as it was, beside the drawing.
      await page.setViewportSize(ipad_portrait)
      await chats_open(page)
      await rested_top(page)
      await expect(room(page, 'Agent').locator('.chat__disc')).toHaveCSS('outline-style', 'none')
      await shot(page, 'ipad-chats.png')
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
  await shot(page, `${size}-answer.png`)
}
// A picture of the screen, once nothing on it lies over or runs past anything else.
async function shot(page: Page, name: string) {
  expect.soft(await layout_faults(page), name).toEqual([])
  await page.screenshot({ path: test.info().outputPath(name) })
}

type Rect = { x: number; y: number; width: number; height: number }
type Cli = (...args: string[]) => any
type Row = { page: Page; root: string; cli: Cli; binding: string; session: string }

// Half a pixel of rounding is not an overlap.
const apart = (a: Rect, b: Rect) =>
  a.x + a.width <= b.x + 0.5 ||
  b.x + b.width <= a.x + 0.5 ||
  a.y + a.height <= b.y + 0.5 ||
  b.y + b.height <= a.y + 0.5

// What is drawn of a stone: a disc is drawn 40 across within the 44 it is pressed at.
async function drawn(stone: Locator): Promise<Rect> {
  const at = await box(stone)
  const inset = (await stone.getAttribute('data-kind')) === 'disc' ? 2 : 0
  const { x, y, width, height } = at
  return { x: x + inset, y: y + inset, width: width - 2 * inset, height: height - 2 * inset }
}

// The stones of one top row: each 40px tall, on one line, on the screen, and none over another.
// The count of new answers sits on Chat and over nothing else.
async function row_apart(page: Page, stones: Record<string, Locator>) {
  const boxes = await Promise.all(
    Object.entries(stones).map(async ([name, stone]) => [name, await drawn(stone)] as const),
  )
  const line = boxes[0]![1].y

  for (const [name, at] of boxes) {
    expect(Math.abs(at.height - 40), `${name} is 40px tall`).toBeLessThan(1)
    expect(Math.abs(at.y - line), `${name} is on the row`).toBeLessThan(1)
    expect(at.x + at.width, `${name} is on the screen`).toBeLessThanOrEqual(upright.width)
  }

  for (const [i, [name, at]] of boxes.entries()) {
    for (const [other, over] of boxes.slice(i + 1)) {
      expect(apart(at, over), `${name} is clear of ${other}`).toBe(true)
    }
  }

  const count = page.getByTestId('chat-unread')

  if ((await count.count()) === 0) return

  const badge = await box(count)
  expect(badge.x + badge.width).toBeLessThanOrEqual(upright.width)

  for (const [name, at] of boxes) {
    if (name !== 'Chat') expect(apart(badge, at), `the count is clear of ${name}`).toBe(true)
  }
}

// Where a press at each point lands: on the stone, or on something else.
function presses_land(stone: Locator, points: readonly (readonly [number, number])[]) {
  return stone.evaluate(
    (element, points) =>
      points.map(([x, y]) => {
        const there = document.elementFromPoint(x, y)
        return there !== null && element.contains(there)
      }),
    points,
  )
}

// A press a pixel and a half outside what is seen still lands, on every side: 44px of reach
// round 40px, and nothing else over it, the chat's grip included.
async function reach_44(stone: Locator) {
  const at = await drawn(stone)
  const [x, y] = [at.x + at.width / 2, at.y + at.height / 2]
  const sides = [
    [at.x - 1.5, y],
    [at.x + at.width + 1.5, y],
    [x, at.y - 1.5],
    [x, at.y + at.height + 1.5],
  ] as const
  expect(await presses_land(stone, sides)).toEqual([true, true, true, true])
}

// Text that shows all of itself.
const uncut = (text: Locator) =>
  text.evaluate((element) => element.scrollWidth <= element.clientWidth)

// A board of its own on an upright phone: one agent in, and one more offered to start.
async function phone_board(browser: Browser, journey: (row: Row) => Promise<void>) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'phone-row-e2e-')))
  const config = path.join(root, 'config', 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  const start = `${process.env.BUN ?? 'bun'} ${path.resolve('tests/fake_claude.ts')}`
  const agents = ['[Claude]', `start = "${start}"`, `folder = "${root}"`, ''].join('\n')
  fs.writeFileSync(path.join(config, 'agents.toml'), agents)
  const config_before = process.env.XDG_CONFIG_HOME
  process.env.XDG_CONFIG_HOME = path.join(root, 'config')
  const cli: Cli = (...args) => command(root, ...args)
  let page: Page | null = null

  try {
    await start_disposable(root)
    const made = cli('session-create', '--name', 'Product Vision v3')
    const session = String(made.session.id)
    const port = new URL(String(made.stage_url)).port
    const binding = path.join(root, 'fennel.json')
    const join = ['--session', session, '--label', 'Fennel', '--out', binding]
    expect(cli('whiteboard-join', ...join).code).toBe('joined')
    page = await phone(browser, `http://127.0.0.1:${port}/s/${session}/draw`, upright)
    await journey({ page, root, cli, binding, session })
  } finally {
    await page?.context().close()
    expect(cli('stop').status).toBe('success')
    if (config_before === undefined) delete process.env.XDG_CONFIG_HOME
    else process.env.XDG_CONFIG_HOME = config_before

    fs.rmSync(root, { recursive: true, force: true })
  }
}

// The agent gives the drawing one choice of view.
function views_write({ root, cli, binding }: Row) {
  const scene_file = path.join(root, 'scene.json')
  expect(cli('whiteboard-scene', '--binding', binding, '--out', scene_file).code).toBe(
    'scene_read',
  )
  const scene = JSON.parse(fs.readFileSync(scene_file, 'utf8'))
  const option = (value: string, label: string) => ({ value, label })
  const options = [
    option('full', 'Full Vision'),
    option('flow', 'Sign-up flow'),
    option('later', 'Later ideas'),
  ]
  const controls = [{ id: 'topic', kind: 'choice', label: 'View', options }]
  const view_controls = { base_hash: scene.view_controls.base_hash, controls }
  const edit = { base_sequence: scene.base_sequence, adds: [], updates: [], deletes: [] }
  const edit_file = path.join(root, 'views.json')
  fs.writeFileSync(edit_file, JSON.stringify({ ...edit, view_controls }))
  const written = cli('whiteboard-edit', '--binding', binding, '--file', edit_file)
  expect(written.code, written.message).toBe('edit_written')
}

// The agent says something while the chat is closed: news on Chat.
function answer_say({ cli, binding }: Row) {
  const key = '018f1f2e-7b3c-7a11-8a22-0123456789ab'
  const say = ['--binding', binding, '--message', 'Two things.', '--idempotency-key', key]
  expect(cli('whiteboard-say', ...say).status).toBe('success')
}

const top_row = (page: Page) => ({
  menu: strip_menu(page),
  strip: page.locator('.title'),
  boards: page.getByRole('button', { name: 'Boards', exact: true }),
  home: page.locator('.headline').getByRole('link', { name: 'Home' }),
  name: page.locator('.title__name'),
  views: page.getByRole('button', { name: /Views of this drawing$/ }),
  pages: page.getByRole('button', { name: /^Pages/ }),
  chat: chat_button(page),
  count: page.getByTestId('chat-unread'),
  plus: page.getByRole('button', { name: 'Start an agent' }),
  agent: page.locator('.chat__switch'),
})

// A name too long for the row ends in an ellipsis, short of the pages and Chat.
async function name_long({ page, cli, session }: Row) {
  const { strip, name, pages, chat } = top_row(page)
  const board = name.locator('.title__board')
  const long = 'Onboarding sketches for the second launch of the coffee app'
  const rename = (to: string) => cli('session-rename', '--session', session, '--name', to)
  expect(rename(long).status).toBe('success')
  await expect(name).toHaveText(long)
  await row_apart(page, { Strip: strip, Pages: pages, Chat: chat })
  const [pill, pages_at, chat_at] = [await box(strip), await box(pages), await box(chat)]
  expect(Math.abs(pages_at.x - (pill.x + pill.width) - 8)).toBeLessThan(1)
  expect(Math.abs(chat_at.x - (pages_at.x + pages_at.width) - 8)).toBeLessThan(1)
  expect(await uncut(board)).toBe(false)
  expect(await board.evaluate((element) => getComputedStyle(element).textOverflow)).toBe(
    'ellipsis',
  )
  await shot(page, 'row-long-name.png')
  expect(rename('Product Vision v3').status).toBe('success')
  await expect(name).toHaveText('Product Vision v3')
}

// Closed: the row is folded into Menu, and Chat is its bubble. Opened, the strip is one stone of
// Boards and Home as icons and the board's name, then the pages a stone, and Chat, with the
// count of news on it. Given views, the view on show keeps its room and the name gives way,
// staying a heading for a screen reader.
async function row_closed(row: Row) {
  const { page } = row
  const { menu, strip, boards, home, name, views, pages, chat, count } = top_row(page)
  await expect(name).toHaveText('Product Vision v3')
  await row_apart(page, { Menu: menu, Chat: chat })
  await reach_44(menu)
  await strip_open(page)
  await row_apart(page, { Strip: strip, Pages: pages, Chat: chat })
  expect(await uncut(name)).toBe(true)
  expect(Math.abs((await box(boards)).width - 40)).toBeLessThan(1)
  expect(Math.abs((await box(home)).width - 40)).toBeLessThan(1)
  expect(Math.abs((await box(pages)).width - 40)).toBeLessThan(1)
  await reach_44(boards)
  await reach_44(home)
  await reach_44(pages)
  await reach_44(chat)
  await name_long(row)
  answer_say(row)
  await expect(count).toBeVisible()
  await expect(chat).toHaveAccessibleName(/^Chat\W.*1 new answer$/)
  await row_apart(page, { Strip: strip, Pages: pages, Chat: chat })
  expect(Math.abs((await box(chat)).width - 40)).toBeLessThan(1)
  views_write(row)
  await expect(views).toHaveText('Full Vision')
  await expect(page.getByRole('heading', { name: 'Product Vision v3' })).toHaveCount(1)
  await row_apart(page, { Strip: strip, View: views, Pages: pages, Chat: chat })
  await reach_44(home)
  expect(await uncut(views.locator('.views__name'))).toBe(true)
  await shot(page, 'row-views-news.png')
}

// Halfway, Chat is evergreen over the drawing, and the chat's head is a row of its own.
async function row_half(page: Page) {
  const { strip, views, pages, chat, count, plus, agent } = top_row(page)
  await chat_open(page)
  await expect(grip(page)).toHaveAttribute('aria-valuenow', '54')
  await expect(count).toHaveCount(0)
  await row_apart(page, { Strip: strip, View: views, Pages: pages, Chat: chat })
  const green = await chat.evaluate((element) => getComputedStyle(element).backgroundColor)
  expect(green).toBe('rgb(47, 93, 70)')
  await row_apart(page, { Agent: agent, Start: plus })
  await reach_44(plus)
  await shot(page, 'row-half.png')
}

// Pulled up, the head is the top row: the agent, the plus, and Chat as the way back down.
async function row_full(page: Page) {
  const { strip, views, chat, plus, agent } = top_row(page)
  await grip(page).click()
  await expect(grip(page)).toHaveAttribute('aria-valuenow', '100')
  expect(await rested_top(page)).toBe(0)
  await expect(chat.locator('.chat-toggle__down')).toBeVisible()
  await expect(chat.locator('.chat-toggle__icon')).toBeHidden()
  await row_apart(page, { Agent: agent, Start: plus, Chat: chat })
  await reach_44(plus)
  await reach_44(chat)
  const pill = await box(agent)
  expect(await presses_land(agent, [[pill.x + pill.width / 2, pill.y + 2]])).toEqual([true])
  const [start_at, chat_at] = [await drawn(plus), await box(chat)]
  expect(Math.abs(chat_at.x - (start_at.x + start_at.width) - 8)).toBeLessThan(1)
  expect(Math.abs(upright.width - (chat_at.x + chat_at.width) - 12)).toBeLessThan(1)
  await shot(page, 'row-full.png')
  await chat.click()
  await expect(chat).toHaveAttribute('aria-expanded', 'false')
  await expect(drawer(page)).toHaveCount(0)
  await expect(chat.locator('.chat-toggle__icon')).toBeVisible()
  await expect(chat.locator('.chat-toggle__down')).toBeHidden()
  await row_apart(page, { Strip: strip, View: views, Chat: chat })
}

// The iPad keeps its pills: the word Chat, and the board's name beside its views.
async function row_ipad(page: Page) {
  const { name, views, chat } = top_row(page)
  await page.setViewportSize(ipad_portrait)
  await expect(chat.locator('.chat-toggle__label')).toBeVisible()
  expect((await box(chat)).height).toBeGreaterThanOrEqual(44)
  expect((await box(chat)).width).toBeGreaterThan(80)
  expect((await box(name)).width).toBeGreaterThan(40)
  expect((await box(views)).height).toBe(52)
  await shot(page, 'row-ipad.png')
}

// On 2026-12-08 the phone wore the iPad's 52px pills: together wider than the screen, the
// board's name cut to "Pro…", and a new answer's count running Chat into the views pill.
test('the top row of an upright phone: no stone over another, whatever it shows', async ({
  browser,
}) => {
  await phone_board(browser, async (row) => {
    await row_closed(row)
    await row_half(row.page)
    await row_full(row.page)
    await row_ipad(row.page)
  })
})

// Every row runs the sheet's width, 8pt in from each side, a row of 48 (buttons.css), with its
// time at its end.
async function list_reads_across(page: Page, size: string) {
  const sheet = await box(drawer(page))
  const rows = page.locator('.chat__room')
  await expect(rows).toHaveCount(2)

  for (const row of await rows.all()) {
    const [line, time] = await Promise.all([box(row), box(row.locator('.chat__room-when'))])
    expect(line.x - sheet.x, size).toBeLessThanOrEqual(16)
    expect(sheet.x + sheet.width - (line.x + line.width), size).toBeLessThanOrEqual(16)
    expect(Math.abs(line.height - 48), size).toBeLessThan(1)
    expect(sheet.x + sheet.width - (time.x + time.width), size).toBeLessThanOrEqual(24)
    const disc = row.locator('.chat__disc')
    const sized = await disc.evaluate((one) => [one.offsetWidth, one.offsetHeight])
    expect(sized, size).toEqual([36, 36])
  }
}
