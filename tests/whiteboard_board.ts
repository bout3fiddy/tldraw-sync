// What the linked-board journeys share: a disposable board started through the real command
// line, a Mac stage and an iPad page opened from the stage QR's plain link, and the handles a
// person has on a board's chat: the Chat button, the field, Attach selection and Send. Nothing here
// touches a live board. Opening ends on the canvas, so every journey starts ready to draw.

import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import jsQR from 'jsqr'
import { plain_text_read } from '../src/client/plain_text'
import { whiteboard_path, whiteboard_protocol } from '../src/shared/whiteboard'
import { port_free } from './board_child'
import { pencil_owned } from './finger'
import { pixels_read, type Box } from './screen_pixels'

// The protocol a host names when it links and polls, as the command line takes it.
export const protocol = String(whiteboard_protocol)

// Every wait in these journeys is bounded. A control that cannot be reached, a page that does
// not load or a window that does not open fails in seconds, under the name of its step, and
// never holds the browser check until its whole budget is gone.
export const action_ms = 5_000
export const navigation_ms = 10_000
export const step_long_ms = 60_000
const step_ms = 30_000
const command_ms = 30_000

// Playwright times what is done to a locator and what is expected of one. It does not time a
// bare key, a touch, a pointer move, a window size or a script in the page: with no answer
// from the browser those wait for as long as the test lasts. Each is given a few seconds
// here, and the error is made at the call, so that it names the line that got no answer.
export function soon<T>(work: Promise<T>, wait_ms = action_ms): Promise<T> {
  const late = new Error(`No answer from the browser within ${wait_ms}ms.`)
  let timer: ReturnType<typeof setTimeout> | undefined
  const overdue = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(late), wait_ms)
  })
  return Promise.race([work, overdue]).finally(() => clearTimeout(timer))
}

export type Cli = (...args: string[]) => any

export type Linked = {
  root: string
  file: string
  cli: Cli
  bound: Cli
  stage: Page
  ipad: Page
  session: string
  origin: string

  // The command's own answer to the link, for checks on what it does and does not reveal.
  linked: Record<string, unknown>
}

export const ipad_portrait = { width: 820, height: 1180 }
export const ipad_landscape = { width: 1180, height: 820 }

// A third of an iPad in Split View: the narrowest the draw page is asked to work at.
export const ipad_narrow = { width: 375, height: 800 }

export function command(root: string, ...args: string[]) {
  return command_at(process.cwd(), root, ...args)
}

// A temporary data root does not isolate the CLI's preferred port. Pick an ephemeral port
// before linking, and verify that the actual daemon took it rather than hiding a failed start.
// Anything on the machine may take the port between the two: then another is picked.
export async function start_disposable(root: string, cwd = process.cwd()) {
  const start = (port: number) =>
    command_at(cwd, root, 'start', '--no-open', '--port', String(port))
  let port = await port_free()
  let started = start(port)

  for (let tries = 1; tries < 3 && started.code === 'port_busy'; tries += 1) {
    port = await port_free()
    started = start(port)
  }

  expect(started.status, `${started.code}: ${brief(started.message)}`).toBe('success')
  expect(started.port).toBe(port)
}

// A caller interested in a line must stop the continuous process, not wait for EOF.
export async function read_event(root: string, binding: string) {
  const workflow = command(root, 'whiteboard-directives', '--binding', binding)
  expect(workflow.version).toBe(2)
  const [executable, ...args] = workflow.argv.stream
  expect(executable).toBe('tldraw-sync')
  const child = spawn(process.env.BUN ?? 'bun', ['src/cli/main.ts', ...args], {
    env: { ...process.env, BOARD_DATA_DIR: root },
    stdio: ['ignore', 'pipe', 'inherit'],
    timeout: navigation_ms,
    killSignal: 'SIGKILL',
  })
  const closed = once(child, 'close')
  const lines = createInterface({ input: child.stdout })

  try {
    const next = await Promise.race([
      lines[Symbol.asyncIterator]().next(),
      closed.then(() => {
        throw Error('Listener exited before delivery.')
      }),
    ])

    if (next.done) throw Error('Listener closed stdout before delivery.')

    return JSON.parse(next.value)
  } finally {
    child.kill('SIGTERM')
    lines.close()
    const [code] = await closed
    expect(code).toBe(0)
  }
}

export function command_at(cwd: string, root: string, ...args: string[]) {
  const result = spawnSync(process.env.BUN ?? 'bun', ['src/cli/main.ts', ...args, '--json'], {
    cwd,
    env: { ...process.env, BOARD_DATA_DIR: root, PATH: `${root}:${process.env.PATH}` },
    timeout: command_ms,
    encoding: 'utf8',
    maxBuffer: 1024 * 1024,
  })

  // Named by its subcommand only: arguments and output may hold an address or a binding.
  if (typeof result.stdout !== 'string' || result.stdout.trim() === '') {
    const how = result.error ? 'did not finish' : `exited ${result.status}`
    throw Error(`tldraw-sync ${args[0]} ${how} and printed nothing.`)
  }

  return JSON.parse(result.stdout)
}

// What a failure says on the spot, with any address taken out and nothing past its first lines.
function brief(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)
  return text
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<address>')
    .split('\n')
    .slice(0, 3)
    .join(' | ')
    .slice(0, 400)
}

// One named, time-boxed step. Its name is printed as it starts, so that a check cut short
// from outside still shows which step it was in.
export async function step<T>(
  name: string,
  body: () => Promise<T>,
  timeout_ms = step_ms,
): Promise<T> {
  console.log(`  step: ${name}`)
  return test.step(name, body, { timeout: timeout_ms })
}

export type Phase = readonly [name: string, run: () => Promise<void>]

// The phases of one journey on one board. Each starts from the same settled screen and is
// judged by itself: a failure is printed at once and the next phase still runs, so one run
// shows everything that is wrong. The journey then fails with the first failure.
export async function phases(settle: () => Promise<void>, list: readonly Phase[]) {
  const failed: { name: string; error: unknown }[] = []

  for (const [name, run] of list) {
    try {
      await step(name, async () => {
        await settle()
        await run()
      })
    } catch (error) {
      failed.push({ name, error })
      console.log(`  failed: ${name}: ${brief(error)}`)
    }
  }

  const first = failed[0]

  if (first === undefined) return

  const names = failed.map((failure) => failure.name).join('; ')

  if (first.error instanceof Error) {
    first.error.message = `${failed.length} of ${list.length} phases failed (${names}). First: ${
      first.error.message
    }`
  }

  throw first.error
}

// The list of boards has one plus in its header, which opens a menu of what it makes where the
// list stands: a board or a project. Only a list with nothing in it has a plain New board.
export async function rail_new(list: Locator, what: 'New board' | 'New project') {
  await list.getByRole('button', { name: 'New', exact: true }).click()
  await list.getByRole('menu', { name: 'New' }).getByRole('menuitem', { name: what }).click()
}

// The list of boards once nothing in it is moving: its menu opens and folds away by pushing the
// rows under it, so a row is measured only when the list has come to rest.
export async function rail_rest(list: Locator) {
  await list.evaluate((rail) =>
    Promise.allSettled(rail.getAnimations({ subtree: true }).map((motion) => motion.finished)),
  )
}

// Chat opens from the top right. The drawer holds the attachment control, field and Send.
export const chat_button = (page: Page) => page.getByRole('button', { name: /^Chat/ })

// What stands in the way of chatting, at the head of the chat: not whether an agent is there.
export const standing_trouble = (page: Page) => page.locator('.chat__standing:not([data-present])')
export const field = (page: Page) => page.getByRole('textbox', { name: 'Message to agent' })

// The field is a box of plain words, not a form control, so it has no value to read: the
// words it holds are read as the page reads them (`plain_text.ts`).
export async function field_holds(box: Locator, words: string) {
  await expect.poll(() => box.evaluate(plain_text_read)).toBe(words)
}

export const send_button = (page: Page) => page.getByRole('button', { name: 'Send', exact: true })

// With nothing to send, Send is quiet, or the microphone has its place.
export const send_ready = (page: Page) => page.locator('.chat__send:enabled')
export const selection_button = (page: Page) =>
  page.getByRole('button', {
    name: /^(Add attachment|Inspect attachment)/,
  })

export async function attach_shapes(page: Page) {
  await selection_button(page).tap()
  await page.getByRole('menuitem', { name: /selected shape/ }).tap()
  await expect(selection_button(page)).toHaveAccessibleName(/^Inspect attachment/)
}

// Put down the pen and tap the first stroke with the Pencil before opening the drawer.
export async function select_stroke(ipad: Page) {
  await ipad.getByRole('button', { name: 'Pen', exact: true }).click()
  await stroke(ipad, { x: 300, y: 305 }, { x: 0, y: 0 })
}

// The chat open, named by the pill at the head of the chat. Touched, it lists the board's chats.
export const chat_pill = (page: Page) => page.locator('.chat__switch')
export const pill_name = (page: Page) => page.locator('.chat__switch-name')
export const chats_list = (page: Page) => page.getByRole('group', { name: 'Chats' })

// One chat in the list, by the agents in it; and the names of them all, in the list's order.
export const room = (page: Page, name: string) =>
  chats_list(page)
    .locator('.chat__room')
    .filter({ has: page.locator('.chat__room-name', { hasText: new RegExp(`^${name}$`) }) })
export const room_names = (page: Page) => chats_list(page).locator('.chat__room-name')

export async function chats_open(page: Page) {
  const pill = chat_pill(page)

  if ((await pill.getAttribute('aria-expanded')) !== 'true') await pill.click()

  await expect(chats_list(page)).toBeVisible()
}

// Turns the chat to another from the list, which is put away as it does.
export async function chat_choose(page: Page, name: string) {
  await chats_open(page)
  await room(page, name).click()
  await expect(chats_list(page)).toHaveCount(0)
  await expect(pill_name(page)).toHaveText(name)
}

// Words for no agent in particular, sent as the page sends them where no lane names one,
// such as comments pinned to shapes: whichever agent is free takes them.
export async function loose_send(page: Page, session: string, words: string) {
  const status = await page.evaluate(
    async ({ url, words }) => {
      const bytes = crypto.getRandomValues(new Uint8Array(16))
      let time = Date.now()

      for (let i = 5; i >= 0; i--) {
        bytes[i] = time % 256
        time = Math.floor(time / 256)
      }

      bytes[6] = 0x70 | (bytes[6]! & 15)
      bytes[8] = 0x80 | (bytes[8]! & 63)
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
      const cut = [0, 8, 12, 16, 20, 32]
      const request_id = cut.slice(1).map((end, i) => hex.slice(cut[i], end)).join('-')
      const generation = document.documentElement.dataset.boardGeneration
      const body = { kind: 'sketch_notify', request_id, include_sketch: false, text: words }
      const response = await fetch(url, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: {
          'content-type': 'application/json',
          ...(generation && { 'x-board-generation': generation }),
        },
      })
      return response.status
    },
    { url: `${whiteboard_path}event/v2?session=${session}`, words },
  )
  expect(status).toBe(200)
}

export const messages = (page: Page) => page.getByRole('log', { name: 'Messages' })
export const mine = (page: Page, text: string | RegExp) =>
  messages(page).locator('.chat__mine').filter({ hasText: text })
export const answers = (page: Page, text: string | RegExp) =>
  messages(page).locator('.chat__answer').filter({ hasText: text })

// The controls the board had before its chat and its one canvas. None of them may come back:
// no note, no bell, and no tabs or layer switch between the sketch and the agent's drawing.
export const retired_controls = (page: Page) =>
  page
    .getByRole('button', { name: /^(Agent note|Notifications|Replace sketchboard)/ })
    .or(page.getByRole('tab'))
    .or(page.getByRole('tablist'))
    .or(page.locator('dialog.notepad, .dock, .inbox, .views, .agent-pane'))

// The canvas holds the entire shared drawing.
export const surface = (page: Page) => page.getByRole('region', { name: 'Canvas' })

// Opens the chat if it is not open, and waits until its field is there.
export async function chat_open(page: Page) {
  if ((await chat_button(page).getAttribute('aria-expanded')) !== 'true') {
    await chat_button(page).click()
  }

  await expect(chat_button(page)).toHaveAttribute('aria-expanded', 'true')
  await expect(field(page)).toBeVisible()

  // The drawer slides in. What is measured next is measured where it comes to rest. The check
  // runs in the page, so it carries everything it needs.
  const drawer = page.getByRole('complementary', { name: 'Chat' })
  await expect
    .poll(() =>
      drawer.evaluate((element) =>
        element.getAnimations().some((animation) => animation.playState !== 'finished'),
      ),
    )
    .toBe(false)
}

// Closes the chat if it is open: the canvas has the whole screen again.
export async function sketch_open(page: Page) {
  if ((await chat_button(page).getAttribute('aria-expanded')) === 'true') {
    await chat_button(page).click()
  }

  await expect(chat_button(page)).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('complementary', { name: 'Chat' })).toHaveCount(0)
}

// Writes `words` in the chat and sends them, the sketch with them if asked, and waits until the
// Mac has them: the field is cleared only by a confirmed send.
export async function chat_send(page: Page, words: string, with_selection = false) {
  await chat_open(page)

  const attached = page.getByRole('button', { name: /^Inspect attachment/ })

  if (with_selection && !(await attached.count())) await attach_shapes(page)

  await expect(attached).toHaveCount(with_selection ? 1 : 0)
  await field(page).fill(words)
  await send_button(page).click()
  await field_holds(field(page), '')
  await expect(attached).toHaveCount(0)
}

export type Rect = Box & { width: number; height: number }

export type Mark = {
  own: boolean
  covered: number
  sketch: boolean
  drawn_over: boolean
  from_right: number
  from_bottom: number
  width: number
  height: number
}

// tldraw's notice in each canvas that is on screen: whether a press at its centre reaches it,
// how many pieces of this app's chrome overlap it, and where it sits in its own pane.
export function marks(page: Page): Promise<Mark[]> {
  return page.evaluate(() => {
    const chrome = '.chat, .drawer, .strip, .title, .corner, .key, .notice'
    const round = (value: number) => Math.round(value * 100) / 100
    const found: Mark[] = []

    for (const mark of document.querySelectorAll('[data-testid^="tl-watermark"]')) {
      const pane = mark.closest('.surface')!

      if (getComputedStyle(pane).visibility !== 'visible') continue

      const whole = mark.getBoundingClientRect()
      const frame = pane.getBoundingClientRect()

      // In a narrow canvas tldraw hangs its notice two pixels past the pane's edge, where the
      // pane clips it. What counts is the part a person can see and press.
      const box = {
        left: Math.max(whole.left, frame.left),
        right: Math.min(whole.right, frame.right),
        top: Math.max(whole.top, frame.top),
        bottom: Math.min(whole.bottom, frame.bottom),
      }
      const hit = document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2)
      const meets = (element: Element) => {
        const other = element.getBoundingClientRect()
        const apart =
          other.right <= box.left ||
          other.left >= box.right ||
          other.bottom <= box.top ||
          other.top >= box.bottom
        return other.width > 0 && other.height > 0 && !apart
      }
      const covered = [...document.querySelectorAll(chrome)].filter(meets).length
      const canvas = pane.querySelector('.tl-canvas')
      found.push({
        own: hit !== null && mark.contains(hit),
        covered,
        sketch: pane.classList.contains('surface'),

        // Whether the drawing surface of its own canvas reaches under the notice.
        drawn_over: canvas !== null && meets(canvas),
        from_right: round(frame.right - whole.right),
        from_bottom: round(frame.bottom - whole.bottom),
        width: round(box.right - box.left),
        height: round(box.bottom - box.top),
      })
    }

    return found
  })
}

// Every notice on screen is whole, reachable and clear of this app's chrome. Where it rests
// is tldraw's choice: the sketch is tldraw's canvas as it comes, so its notice lies over the
// drawing surface, in the corner tldraw keeps it in. The branding is tldraw's: these journeys
// only ever look at it and press it, as a person would.
export async function expect_marks_clear(page: Page, count: number): Promise<Mark[]> {
  const wrong = (mark: Mark) => !mark.own || mark.covered > 0 || mark.width <= 0 || mark.height <= 0

  // Polled: tldraw chooses the notice's form from a width it measures a moment after a resize.
  await expect
    .poll(async () => {
      const found = await marks(page)
      return { count: found.length, wrong: found.filter(wrong) }
    })
    .toEqual({ count, wrong: [] })
  return marks(page)
}

// The screen's picture of the code, enlarged: each pixel `times` across and down, blended with
// its neighbours when `soft`, as a lens does. Nothing is added to what the screen shows.
function enlarged(data: Buffer, width: number, times: number, soft: boolean): Uint8ClampedArray {
  const height = data.length / 4 / width
  const wide = width * times
  const large = new Uint8ClampedArray(data.length * times * times)
  const at = (x: number, y: number, channel: number) => {
    const column = Math.min(width - 1, Math.max(0, x))
    const row = Math.min(height - 1, Math.max(0, y))
    return data[(row * width + column) * 4 + channel]!
  }

  for (let index = 0; index < large.length; index += 1) {
    const [channel, pixel] = [index % 4, Math.floor(index / 4)]
    const x = ((pixel % wide) + 0.5) / times - 0.5
    const y = (Math.floor(pixel / wide) + 0.5) / times - 0.5

    if (!soft) {
      large[index] = at(Math.round(x), Math.round(y), channel)
      continue
    }

    const [left, top] = [Math.floor(x), Math.floor(y)]
    const [fx, fy] = [x - left, y - top]
    const above = at(left, top, channel) * (1 - fx) + at(left + 1, top, channel) * fx
    const below = at(left, top + 1, channel) * (1 - fx) + at(left + 1, top + 1, channel) * fx
    large[index] = above * (1 - fy) + below * fy
  }

  return large
}

// Reads the code in a picture of the screen, looking more than once as a camera does frame by
// frame. One look at the screen's own pixels lost codes that were whole: a Mac whose name is
// nearly as long as a name may be (a hosted one's, 62 letters) shows a code of 41 squares at
// 3.5 pixels each, and this reader then missed about half of them, though each was read from
// the same picture enlarged. Which enlargement reads differs from code to code.
const looks = [
  [1, false],
  [2, true],
  [2, false],
  [3, true],
  [4, true],
  [3, false],
  [4, false],
] as const

function code_read(data: Buffer, width: number, height: number): string | null {
  expect(data.length).toBe(width * height * 4)

  for (const [times, soft] of looks) {
    const read = jsQR(enlarged(data, width, times, soft), width * times, height * times)

    // A look that finds the code and cannot make it out gives no words.
    if (read !== null && read.data.length > 0) return read.data
  }

  return null
}

export async function scan(stage: Page) {
  const pair = stage.getByRole('button', { name: 'Open on a phone or tablet' })
  const qr = stage.locator('.guide__code')
  await expect(pair).toBeVisible()
  await expect(pair).toHaveText('')
  await expect(pair).toHaveAttribute('title', 'Open on a phone or tablet')
  await expect(qr).toHaveCount(0)
  await expect(stage.locator('.guide__address')).toHaveCount(0)
  await pair.press('Enter')
  await expect(qr).toBeVisible()

  // Only the code itself is read: in the whole screen WebKit's dotted paper can pass for one.
  const box = (await qr.boundingBox())!
  const clip = {
    x: Math.floor(box.x),
    y: Math.floor(box.y),
    width: Math.ceil(box.width),
    height: Math.ceil(box.height),
  }
  const { data, width, height } = await pixels_read(stage, action_ms, clip)
  const decoded = code_read(data, width, height)
  await pair.press('Escape')
  await expect(qr).toHaveCount(0)
  await expect(pair).toBeFocused()

  if (decoded === null) throw Error('The stage QR is unreadable.')

  return new URL(decoded)
}

// A board opens with nothing held, once it is on screen. Takes up the pen, as a person does
// before writing.
export async function pen_take(page: Page) {
  const pen = page.getByRole('navigation', { name: 'Drawing tools' }).getByRole('button', {
    name: 'Pen',
    exact: true,
  })
  await expect(pen).toHaveAttribute('aria-pressed', 'false')
  await pen.click()
  await expect(pen).toHaveAttribute('aria-pressed', 'true')
}

// One pen stroke, clear of the tools on the left.
export const draw = (ipad: Page) => stroke(ipad, { x: 280, y: 290 }, { x: 20, y: 15 })

// A pen pressed at `from` and moved three steps of `by` before it lifts.
export async function stroke(
  ipad: Page,
  from: { x: number; y: number },
  by: { x: number; y: number },

  // What happens while the pen is down, before it moves on and lifts.
  during: () => Promise<void> = async () => undefined,
) {
  const cdp = await ipad.context().newCDPSession(ipad)

  try {
    for (const [n, type] of [
      'mousePressed',
      'mouseMoved',
      'mouseMoved',
      'mouseReleased',
    ].entries()) {
      if (n === 2) await during()

      await cdp.send('Input.dispatchMouseEvent', {
        type: type as 'mousePressed' | 'mouseMoved' | 'mouseReleased',
        x: from.x + n * by.x,
        y: from.y + n * by.y,
        button: 'left',
        buttons: n < 3 ? 1 : 0,
        pointerType: 'pen',
        force: 0.5,
        clickCount: 1,
      })
    }
  } finally {
    await cdp.detach()
  }
}

// Link a board as a pih host does, then open it on the iPad from the stage QR. The QR is the
// board's ordinary draw address, exactly as the command line prints it: no fragment, nothing
// to enroll. A fresh profile that never paired can write and send at once, and a reload keeps
// the words. Opening ends with the chat closed, on the canvas, with the pen taken up.
export async function open_link(
  root: string,
  file: string,
  stage: Page,
  ipad: Page,
  flags: readonly string[] = [],
) {
  const link = () =>
    command(
      root,
      'whiteboard-link',
      '--protocol',
      protocol,
      '--owner',
      'e2e',
      '--out',
      file,
      ...flags,
    )
  const opener = path.join(root, process.platform === 'darwin' ? 'open' : 'xdg-open')
  fs.writeFileSync(opener, '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  await start_disposable(root)
  expect(link().code).toBe('stage_closed')
  fs.writeFileSync(opener, '#!/bin/sh\nprintf "%s" "$1" > "$BOARD_DATA_DIR/opened"\n')
  const linked = link()
  expect(linked.status).toBe('success')
  expect(link().session).toBe(linked.session)
  expect(fs.readFileSync(path.join(root, 'opened'), 'utf8')).toBe(linked.stage_url)
  await stage.goto(linked.stage_url)
  const scanned = await scan(stage)
  const printed = new URL(String(linked.draw_url))

  // The host may be the tailnet address the stage prefers; the address is otherwise the same, and
  // carries the code that pairs the device that scans it: only loopback is let in unpaired.
  expect(scanned.search).toMatch(/^\?device=[0-9a-f]{32}$/)
  // The QR leads to the pen's Home, on no board; the journey opens the board itself.
  expect(scanned.href).toBe(`${scanned.origin}/draw${scanned.search}`)
  expect([scanned.protocol, scanned.port]).toEqual([printed.protocol, printed.port])
  expect(printed.pathname).toBe(`/s/${linked.session}/draw`)
  expect(scanned.hash + scanned.username).toBe('')
  await ipad.goto(new URL(linked.stage_url).origin + printed.pathname)
  await chat_open(ipad)

  // Nothing stands in the way, and no agent is connected yet: a host that polls is not.
  await expect(standing_trouble(ipad)).toHaveCount(0)
  await expect(chat_pill(ipad)).toHaveAccessibleName('Agent, not connected. Chats')
  await expect(chat_button(ipad)).toHaveAccessibleName(/^Chat\W+no agent connected$/)
  await expect(field(ipad)).toHaveAttribute('aria-placeholder', 'Message')
  await field(ipad).fill('Hello')
  await expect(send_button(ipad)).toBeEnabled()
  await ipad.reload()

  // The words and the open chat outlive the reload.
  await expect(chat_button(ipad)).toHaveAttribute('aria-expanded', 'true')
  await field_holds(field(ipad), 'Hello')
  await expect(send_button(ipad)).toBeEnabled()
  expect(new URL(ipad.url()).hash.length).toBe(0)

  // Opening the chat raised no keyboard: nothing in it took the focus by itself.
  await expect(field(ipad)).not.toBeFocused()
  await field(ipad).fill('')
  await expect(send_ready(ipad)).toHaveCount(0)
  await sketch_open(ipad)
  await pen_take(ipad)
  return linked
}

// Runs one journey on its own disposable linked board, and always stops that board after.
// `flags` go to the link, such as `--native` for a board with one shared scene.
export async function board_linked(
  browser: Browser,
  journey: (board: Linked) => Promise<void>,
  flags: readonly string[] = [],
) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'linked-e2e-')))
  const file = path.join(root, 'binding.json')
  const cli: Cli = (...args) => command(root, ...args)
  const bound: Cli = (action, ...args) =>
    cli(
      `whiteboard-${action}`,
      '--binding',
      file,
      ...(action === 'poll' ? ['--protocol', protocol] : []),
      ...args,
    )
  const stage = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const profile = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
  await profile.addInitScript(pencil_owned)
  const ipad = await profile.newPage()

  // Set on the pages and on their contexts, which also bound a window opened from a page.
  for (const page of [stage, ipad]) {
    page.setDefaultTimeout(action_ms)
    page.setDefaultNavigationTimeout(navigation_ms)
    page.context().setDefaultTimeout(action_ms)
    page.context().setDefaultNavigationTimeout(navigation_ms)
  }

  try {
    const generation = `n1-${crypto.randomUUID().replaceAll('-', '')}`
    fs.writeFileSync(path.join(root, 'native.generation'), generation, { flag: 'wx' })

    const linked = await step('link a disposable board and open it from the stage QR', () =>
      open_link(root, file, stage, ipad, flags),
    )
    const origin = new URL(linked.stage_url).origin
    const session = String(linked.session)
    await journey({ root, file, cli, bound, stage, ipad, session, origin, linked })
  } finally {
    await Promise.all([stage.close(), profile.close()])
    const stopped = cli('stop')
    expect(stopped.status).toBe('success')

    if (fs.existsSync(file)) expect(bound('poll').code).toBe('not_running')

    fs.rmSync(root, { recursive: true, force: true })
  }
}
