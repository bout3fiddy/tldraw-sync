// A board's chat in real browsers, on a disposable linked board: the iPad and the Mac stage,
// words alone and the sketch, the agent's answers under what they answer, news that waits on
// the Chat button of its own board only, history that outlives a reload, and recovery from a
// lost reply, an old Mac and a refusal without a word lost or a request sent twice. A fresh
// browser with only the link chats too, and gains no host control. The board's earlier note,
// bell, tabs and Side by side are gone.
//
// Run: bun run build && npx playwright test tests/chat.e2e.ts

import { expect, test, type Locator, type Page, type Request } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { compact_chat, resize_chat } from './chat_geometry'
import { at_rest } from './one_canvas'
import { rail_slide } from './rail_slide'
import {
  action_ms,
  select_stroke,
  attach_shapes,
  selection_button,
  answers,
  board_linked,
  chat_open,
  chat_button,
  chat_send,
  draw,
  field,
  field_holds,
  mine,
  navigation_ms,
  pen_take,
  rail_new,
  retired_controls,
  send_button,
  sketch_open,
  step,
  step_long_ms,
  stroke,
  surface,
  type Cli,
  type Linked,
  standing_trouble,
} from './whiteboard_board'
import { shot_checked } from './layout_faults'
import { strip_open } from './top_strip'

// Disposable host bindings belong neither in traces nor in screenshots.
test.use({ trace: 'off', actionTimeout: action_ms, navigationTimeout: navigation_ms })

type Json = Record<string, any>

const unread = (page: Page) => page.getByTestId('chat-unread')

function ack(bound: Cli, event: string, state: string, ...rest: string[]) {
  expect(bound('ack', '--event', event, '--state', state, ...rest).status).toBe('success')
}

test('a bound CLI send reaches the closed iPad chat exactly once without a request', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, stage, bound }) => {
    const text = 'Ready when you are.'
    const key = '00000000-0000-7000-8000-000000000001'
    const say = (message: string) => bound('say', '--idempotency-key', key, '--message', message)
    await sketch_open(ipad)
    expect(bound('poll').events).toEqual([])
    const receipt = say(text)
    expect(receipt.code).toBe('message_sent')
    expect(say(text)).toEqual(receipt)
    expect(say('Different')).toMatchObject({ status: 'failure', code: 'conflict' })
    await expect(unread(ipad)).toHaveText('1')
    await chat_open(ipad)
    await expect(answers(ipad, text)).toBeVisible()
    await expect(ipad.locator('.chat__mine')).toHaveCount(0)
    await expect(unread(ipad)).toHaveCount(0)
    await ipad.reload()
    await expect(answers(ipad, text)).toHaveCount(1)
    await chat_open(stage)
    await expect(answers(stage, text)).toBeVisible()
    expect(bound('poll').events).toEqual([])
  })
})

test('a board with unread answers is marked in the list of boards on another board', async ({
  browser,
}) => {
  await board_linked(browser, async ({ ipad, bound, session, origin }) => {
    const say = (n: number) =>
      bound('say', '--idempotency-key', `00000000-0000-7000-8000-00000000000${n}`, '--message', 'x')
    const boards = ipad.getByRole('complementary', { name: 'Boards' })
    const marks = boards.getByTestId('rail-unread')
    await sketch_open(ipad)
    await expect(unread(ipad)).toHaveCount(0)
    await strip_open(ipad)
    await ipad.getByRole('button', { name: 'Boards', exact: true }).click()
    await rail_new(boards, 'New board')
    await expect(ipad).not.toHaveURL(`${origin}/s/${session}/draw`)
    const elsewhere = ipad.url()
    await strip_open(ipad)
    await ipad.getByRole('button', { name: 'Boards', exact: true }).click()
    await expect(boards.locator('.rail__link')).toHaveCount(3)
    await expect(marks).toHaveCount(0)

    // Two answers come while another board is on screen: its row counts them.
    expect(say(2).code).toBe('message_sent')
    expect(say(3).code).toBe('message_sent')
    await expect(marks).toHaveText('2')
    await expect(boards.getByRole('link', { name: /2 new answers/ })).toHaveCount(1)
    await shot_checked(ipad, 'rail-unread.png')

    // On the board itself the count is on Chat, and read there it is gone from the list too.
    await boards.getByRole('link', { name: /2 new answers/ }).click()
    await expect(ipad).toHaveURL(`${origin}/s/${session}/draw`)
    await expect(unread(ipad)).toHaveText('2')
    await chat_open(ipad)
    await expect(unread(ipad)).toHaveCount(0)
    await ipad.goto(elsewhere)
    await strip_open(ipad)
    await ipad.getByRole('button', { name: 'Boards', exact: true }).click()
    await expect(boards.locator('.rail__link')).toHaveCount(3)
    await expect(marks).toHaveCount(0)
  })
})

// A listener as an agent leaves one running, for as long as the test wants it there.
async function agent_there(root: string, file: string) {
  const args = ['src/cli/main.ts', 'whiteboard-listen', '--binding', file, '--jsonl']
  const child = spawn(process.env.BUN ?? 'bun', args, {
    env: { ...process.env, BOARD_DATA_DIR: root },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const [line] = await once(createInterface({ input: child.stdout }), 'line')
  const leave = async () => {
    child.kill('SIGTERM')
    await once(child, 'close')
  }
  return { event: JSON.parse(line).id as string, leave }
}

test('a dot stands before a board in the list while an agent is there, at work or not', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, file, ipad, session, origin }) => {
    const boards = ipad.getByRole('complementary', { name: 'Boards' })
    const dots = boards.getByTestId('rail-listening')
    const there = boards.getByRole('link', { name: /, agent listening/ })
    const middle = async (part: Locator) => {
      const { x, y, width, height } = (await part.boundingBox())!
      return { x: x + width / 2, y: y + height / 2, left: x, right: x + width }
    }
    await chat_send(ipad, 'Are you there?')
    await ipad.goto(`${origin}/s/${session}/draw`)
    await strip_open(ipad)
    await ipad.getByRole('button', { name: 'Boards', exact: true }).click()
    await rail_new(boards, 'New project')
    await boards.getByRole('textbox', { name: 'Project name' }).fill('Garden')
    await ipad.keyboard.press('Enter')
    await expect(boards.getByRole('region', { name: 'Garden' })).toBeVisible()
    await expect(dots).toHaveCount(0)
    const agent = await agent_there(root, file)

    try {
      await expect(there).toHaveCount(1)
      await expect(dots).toHaveCount(1)

      // In the slot before the name, where a project's caret stands, in the row's middle.
      const row = boards.locator(`[data-board="${session}"]`)
      const dot = await middle(dots)
      const caret = await middle(boards.locator('.rail__project-caret'))
      const name = await middle(row.locator('.rail__name'))
      expect(Math.abs(dot.x - caret.x)).toBeLessThanOrEqual(1)
      expect(Math.abs(dot.y - (await middle(row.locator('.rail__row'))).y)).toBeLessThanOrEqual(1)
      expect(dot.right).toBeLessThan(name.left - 6)
      await shot_checked(ipad, 'rail-listening.png')
    } finally {
      await agent.leave()
    }

    // Gone, it is not there.
    await expect(dots).toHaveCount(0)
    await expect(there).toHaveCount(0)
  })
})

test('a plant stands in the list of boards where an agent is at work, while it is there', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, file, ipad, bound, session, origin }) => {
    const boards = ipad.getByRole('complementary', { name: 'Boards' })
    const plants = boards.locator('.rail__plant')
    // Boards at work: a folded project's name, a link too, says so on its own.
    const at_work = boards.getByRole('listitem').getByRole('link', { name: /, agent working/ })
    const open = async () => {
      await strip_open(ipad)
      await ipad.getByRole('button', { name: 'Boards', exact: true }).click()
    }

    // Within what it lies in, so that neither the wind nor the list sliding in is measured.
    const place = (mark: string) =>
      boards.locator(mark).evaluate((element: HTMLElement) => {
        const { offsetLeft: left, offsetTop: top, offsetWidth: width } = element
        return { left, top, width }
      })
    await chat_send(ipad, 'Build it')
    let agent = await agent_there(root, file)

    try {
      ack(bound, agent.event, 'received')
      await ipad.goto(`${origin}/s/${session}/draw`)
      await open()
      await expect(at_work).toHaveCount(0)
      ack(bound, agent.event, 'working', '--message', 'Building')

      // On the board itself, and from another one.
      await expect(at_work).toHaveCount(1)
      await expect(plants).toHaveCount(1)
      await shot_checked(ipad, 'rail-plant-here.png')
      await rail_new(boards, 'New board')
      await expect(ipad).not.toHaveURL(`${origin}/s/${session}/draw`)
      await open()
      await expect(at_work).toHaveCount(1)
      const moving = () =>
        plants.evaluate((plant) => plant.getAnimations({ subtree: true }).length)
      expect(await moving()).toBeGreaterThan(0)
      await ipad.emulateMedia({ reducedMotion: 'reduce' })
      expect(await moving()).toBe(0)
      await ipad.emulateMedia({ reducedMotion: 'no-preference' })

      // With answers waiting it grows round their count, in the same place.
      await expect(plants).toHaveAttribute('data-plant', 'sprig')
      // Clear of the row's round end, which it once touched.
      const end = await boards.locator('.rail__mark').evaluate((mark) => {
        const row = mark.parentElement?.getBoundingClientRect()
        return row ? row.right - mark.getBoundingClientRect().right : 0
      })
      expect(end).toBeGreaterThanOrEqual(10)
      const alone = await place('.rail__mark')
      const key = '00000000-0000-7000-8000-000000000004'
      expect(bound('say', '--idempotency-key', key, '--message', 'Halfway').status).toBe('success')
      const both = boards.getByRole('link', { name: /, agent working, 1 new answer/ })
      await expect(both).toHaveCount(1)
      await expect(plants).toHaveAttribute('data-plant', 'wreath')
      expect(await place('.rail__mark')).toEqual(alone)
      const count = await place('.rail__unread')
      expect(Math.abs(2 * count.left + count.width - alone.width)).toBeLessThanOrEqual(1)
      expect(count.width).toBeLessThan(alone.width - 6)
      await shot_checked(ipad, 'rail-plant.png')

      // Folded away in a project, its heading has both.
      await rail_new(boards, 'New project')
      await boards.getByRole('textbox', { name: 'Project name' }).fill('Garden')
      await ipad.keyboard.press('Enter')
      const garden = boards.getByRole('region', { name: 'Garden' }).locator('[data-project]')
      const link = boards.locator(`[data-board="${session}"] .rail__link`)
      await rail_slide(ipad, link, -1, garden.and(boards.locator('[data-target]')))
      const heading = boards.getByRole('link', { name: /^Garden.*, agent working, 1 new answer/ })
      await expect(heading).toBeVisible()
      await expect(at_work).toHaveCount(0)
      await shot_checked(ipad, 'rail-plant-project.png')
      await boards.getByRole('button', { name: 'Fold Garden' }).click()
      await expect(at_work).toHaveCount(1)
      await expect(plants).toHaveCount(1)

      // An agent that went away is not at work; one that comes back to it is, until it ends.
      await agent.leave()
      await expect(plants).toHaveCount(0)
      agent = await agent_there(root, file)
      await expect(at_work).toHaveCount(1)
      ack(bound, agent.event, 'updated', '--message', 'Built')
      await expect(plants).toHaveCount(0)
      await expect(boards.getByRole('link', { name: /, 2 new answers/ })).toHaveCount(1)
    } finally {
      await agent.leave()
    }
  })
})

test('the iPad and Mac share one board chat: words alone, the sketch, answers and news', async ({
  browser,
}) => {
  await board_linked(browser, async (board) => {
    await step('one canvas and a Chat button, and none of the old controls', () =>
      canvas_only(board),
    )
    await step('only the attached stroke goes; words alone carry neither stroke', () =>
      sends(board),
    )
    await step('the left edge resizes only chat, by pointer and keyboard', () => resize_chat(board))
    await step('answers are read where seen and news where not, across reloads', () => news(board))
    await step(
      'another board keeps its own chat, draft and news',
      () => boards_apart(board),
      step_long_ms,
    )
    await step('the Mac stage reads the same chat, sends, and keeps rendering the sketch', () =>
      stage_chat(board),
    )
    await step('a fresh browser with only the link reads, sends and sees the reply', () =>
      stranger_chats(board),
    )
  })
})

// A view saved by an older board, the retired Side by side or the Agent canvas tab, opens the
// canvas with the chat closed and is written over. Chat is one button, at the top right, on a
// 44px target, and there are no tabs.
async function canvas_only({ ipad }: Linked) {
  for (const retired of ['side', 'cleaned']) {
    await ipad.evaluate((view) => localStorage.setItem('tldraw-sync.view.draw', view), retired)
    await ipad.reload()
    await expect(surface(ipad)).toBeVisible()
    await expect(chat_button(ipad)).toHaveAttribute('aria-expanded', 'false')
    const stored = await ipad.evaluate(() => localStorage.getItem('tldraw-sync.view.draw'))
    expect(stored).toBe('sketch')
  }

  await expect(retired_controls(ipad)).toHaveCount(0)
  const box = (await chat_button(ipad).boundingBox())!
  expect(box.height).toBeGreaterThanOrEqual(44)
  expect(ipad.viewportSize()!.width - (box.x + box.width)).toBeLessThanOrEqual(24)
  expect(box.y).toBeLessThanOrEqual(24)
}

const event_posted = (page: Page) =>
  page.waitForRequest((request: Request) => request.url().includes('/api/whiteboard/event/v2'))

async function sends({ ipad, bound, cli, session }: Linked) {
  await pen_take(ipad)
  await draw(ipad)
  await expect.poll(() => cli('status', '--session', session).shapes_count).toBe(1)
  const ink = ipad.locator('.tl-shape[data-shape-type="draw"]')
  const id = await ink.getAttribute('data-shape-id')
  await stroke(ipad, { x: 320, y: 420 }, { x: 25, y: -10 })
  await expect(ink).toHaveCount(2)
  await chat_open(ipad)
  await selection_button(ipad).tap()
  await expect(ipad.getByRole('menuitem', { name: /Select shapes/ })).toBeDisabled()
  await ipad.keyboard.press('Escape')
  await sketch_open(ipad)
  await select_stroke(ipad)
  await chat_open(ipad)
  const attach = selection_button(ipad)
  await attach_shapes(ipad)
  await field(ipad).fill('Keep these words.')
  await attach.tap()
  const remove = ipad.getByRole('button', { name: 'Remove attachment', exact: true })
  const r = (await remove.boundingBox())!
  await remove.tap()
  await expect(field(ipad)).toBeFocused()
  await ipad.touchscreen.tap(r.x + r.width / 2, r.y + r.height / 2)
  await expect(attach).toHaveAttribute('aria-pressed', 'false')
  await field_holds(field(ipad), 'Keep these words.')
  await attach_shapes(ipad)
  await ipad.reload()
  await expect(attach).toHaveAccessibleName('Inspect attachment: 1 selected shape')
  const drawn = event_posted(ipad)
  await chat_send(ipad, 'Tidy this up.', true)
  expect((await drawn).postDataJSON()).toMatchObject({
    include_sketch: false,
    selection: { session, ids: [id] },
  })
  const chip = mine(ipad, 'Tidy this up.').getByRole('img', { name: 'Selection · 1 shape' })
  await expect(chip).toBeVisible()
  await compact_chat(ipad, chip, test.info().outputPath('compact-chat.png'))

  // Words alone: no sketch in the request, and none in what the host is handed.
  const alone = event_posted(ipad)
  await chat_send(ipad, 'And words alone.')
  expect((await alone).postDataJSON()).not.toHaveProperty('sketch_hash')
  await expect(mine(ipad, 'And words alone.').locator('.chat__receipt')).toContainText(
    'Queued on the computer',
  )
  await expect(mine(ipad, 'And words alone.').locator('.chat__sketch')).toHaveCount(0)
  const events = bound('poll').events as Json[]
  expect(events).toMatchObject([
    { include_sketch: false, selected_shapes: [{ id, type: 'draw' }], text: 'Tidy this up.' },
    { include_sketch: false, text: 'And words alone.' },
  ])
  expect(events[1]).not.toHaveProperty('selected_shapes')
}

async function news({ ipad, bound }: Linked) {
  const [first, second] = bound('poll').events as Json[]

  // Seen as it arrives: the chat is on screen, so the answer is read.
  for (const state of ['received', 'working']) ack(bound, first!.id, state)

  ack(bound, first!.id, 'updated', '--message', 'Tidied: three boxes, two arrows.')
  await expect(answers(ipad, 'Tidied: three boxes')).toBeVisible()
  await expect(unread(ipad)).toHaveCount(0)

  // Not on screen: the answer waits as news on the Chat button, through a reload. A status
  // line is not news.
  await sketch_open(ipad)
  ack(bound, second!.id, 'received')
  ack(bound, second!.id, 'working', '--message', 'Thinking it over')
  await expect(surface(ipad)).toBeVisible()
  await expect(unread(ipad)).toHaveCount(0)
  ack(bound, second!.id, 'failed', '--message', 'I could not tell which box you meant.')
  await expect(unread(ipad)).toBeVisible()
  await expect(chat_button(ipad)).toHaveAccessibleName(/^Chat\W+no agent connected\W+1 new answer$/)
  await ipad.reload()
  await expect(unread(ipad)).toBeVisible()

  // Read once the chat is opened; the history is all there, in order, after a reload too.
  await chat_open(ipad)
  await expect(unread(ipad)).toHaveCount(0)
  const failed = answers(ipad, 'I could not tell which box you meant.')
  await expect(failed).toHaveAttribute('data-failed', 'true')
  await expect(mine(ipad, 'And words alone.').locator('.chat__receipt')).toContainText('Failed')
  await ipad.reload()
  await expect(chat_button(ipad)).toHaveAttribute('aria-expanded', 'true')
  await expect(unread(ipad)).toHaveCount(0)
  await expect(ipad.locator('.chat__log > li:not(.chat__day)')).toHaveText([
    /Tidy this up\./,
    /Tidied: three boxes/,
    /And words alone\./,
    /I could not tell/,
  ])
  await expect(answers(ipad, 'Thinking it over')).toHaveCount(0)
}

// Each board has its own chat, draft and news. An answer on this board while another is shown
// is news here only. The other board, with no agent linked, says so and sends nothing.
async function boards_apart({ ipad, bound, cli, session }: Linked) {
  const boards = ipad.getByRole('complementary', { name: 'Boards' })
  const board_open = async (id: string) => {
    await strip_open(ipad)
    await ipad.getByRole('button', { name: 'Boards', exact: true }).click()
    await boards.locator(`a[href="/s/${id}/draw"]`).click()
    await expect(ipad).toHaveURL(new RegExp(`/s/${id}/draw$`))
  }
  await chat_send(ipad, 'Is the gateway the slow part?')
  const asked = (bound('poll').events as Json[]).at(-1)!
  await field(ipad).fill('A draft for this board')

  const other = String(cli('session-create').session.id)
  await board_open(other)
  await chat_open(ipad)
  await expect(ipad.locator('.chat__standing')).toContainText('No agent linked')
  await expect(field(ipad)).toBeDisabled()
  await field_holds(field(ipad), '')
  await expect(ipad.locator('.chat__mine, .chat__answer')).toHaveCount(0)
  ack(bound, asked.id, 'received')
  ack(bound, asked.id, 'updated', '--message', 'Yes, by about a second.')
  await sketch_open(ipad)
  await ipad.waitForTimeout(2_000)
  await expect(unread(ipad)).toHaveCount(0)

  await board_open(session)
  await expect(unread(ipad)).toBeVisible()
  await chat_open(ipad)
  await expect(answers(ipad, 'Yes, by about a second.')).toBeVisible()
  await field_holds(field(ipad), 'A draft for this board')
  await field(ipad).fill('')
  await sketch_open(ipad)
}

// The stage opens its own board's link on the Mac. It shows what the iPad sent and what the
// agent answered, sends words alone, and renders the sketch for the agent while it does.
async function stage_chat({ stage, ipad, bound, cli, session }: Linked) {
  await chat_open(stage)
  await expect(standing_trouble(stage)).toHaveCount(0)
  await expect(answers(stage, 'Tidied: three boxes')).toBeVisible()
  await expect(mine(stage, 'Is the gateway the slow part?')).toBeVisible()

  // The Mac only watches the canvas: it attaches a picture, and never a selection or a crop.
  await expect(selection_button(stage)).toHaveAccessibleName('Add attachment')
  const edge = stage.getByRole('separator', { name: 'Chat width' })
  await expect(edge).toHaveAttribute('aria-valuenow', '440')
  await chat_send(stage, 'From the Mac: and the retry?')
  const ink = '.surface .tl-shape[data-shape-type="draw"]'
  const fitted = await at_rest(stage, ink)
  await edge.press('End')
  await expect(edge).toHaveAttribute('aria-valuenow', '720')
  expect(await at_rest(stage, ink)).toBe(fitted)
  const sent = (bound('poll').events as Json[]).at(-1)!
  expect(sent).toMatchObject({ include_sketch: false, text: 'From the Mac: and the retry?' })
  await chat_open(ipad)
  await expect(mine(ipad, 'From the Mac: and the retry?')).toBeVisible()
  await sketch_open(ipad)
  await chat_open(stage)

  // A new stroke on the iPad is rendered by the stage, though it shows the chat.
  await pen_take(ipad)
  await stroke(ipad, { x: 320, y: 420 }, { x: 25, y: -10 })
  await expect.poll(() => cli('status', '--session', session).shapes_count).toBe(3)
  await expect.poll(() => cli('fetch', '--session', session).status).toBe('success')
  await sketch_open(stage)
}

// A browser that never saw the stage or its QR opens the board's plain link in a fresh profile:
// it reads the history, sends, and sees the agent's answer. It holds no credential, and the
// host's routes still refuse it.
async function stranger_chats({ ipad, origin, session, bound }: Linked) {
  const profile = await ipad.context().browser()!.newContext({
    viewport: ipad.viewportSize()!,
    hasTouch: true,
  })

  try {
    const stranger = await profile.newPage()
    await stranger.goto(`${origin}/s/${session}/draw`)
    expect(new URL(stranger.url()).hash).toBe('')
    await chat_open(stranger)
    await expect(standing_trouble(stranger)).toHaveCount(0)
    await expect(mine(stranger, 'Tidy this up.')).toBeVisible()
    await expect(answers(stranger, 'Tidied: three boxes')).toBeVisible()
    await chat_send(stranger, 'From a browser that never paired.')
    const sent = (bound('poll').events as Json[]).at(-1)!
    expect(sent).toMatchObject({ include_sketch: false, text: 'From a browser that never paired.' })
    ack(bound, sent.id, 'received')
    ack(bound, sent.id, 'updated', '--message', 'Heard you, stranger.')
    await expect(answers(stranger, 'Heard you, stranger.')).toBeVisible()
    const stored = await stranger.evaluate(() => Object.keys(localStorage).join(' '))
    expect(stored).not.toContain('board.pair')

    // Same origin, this page's generation, the host's owner named, no credential: every host
    // operation is still refused, and nothing it answers carries a token.
    const generation = await stranger.evaluate(
      () => document.documentElement.dataset.boardGeneration,
    )
    const host = (action: string) => `${origin}/api/whiteboard/${action}?session=${session}`
    const headers = { 'x-board-owner': 'e2e', 'x-board-generation': String(generation), origin }
    const bodies: Json = {
      ack: { event: sent.id, state: 'failed', message: 'Taken over.' },
      'stage-attach': {
        session,
        owner: 'stranger',
        protocol: 4,
        workflow_version: 1,
        revision: '0'.repeat(64),
        leave: null,
        displace: null,
        interrupt: null,
      },
    }

    for (const action of ['poll', 'binding', 'native/scene', 'stage']) {
      const read = await stranger.request.get(host(action), { headers })
      expect(read.status(), action).toBe(403)
      expect(await read.text()).not.toContain('token')
    }

    for (const action of ['ack', 'native/edit', 'link', 'stage-attach', 'enroll']) {
      const data = bodies[action] ?? {}
      const posted = await stranger.request.post(host(action), { headers, data })
      expect(posted.status(), action).toBe(403)
      expect(await posted.text()).not.toContain('token')
    }

    await expect(answers(stranger, 'Heard you, stranger.')).toHaveCount(1)
    await expect(answers(stranger, 'Taken over.')).toHaveCount(0)
    await sketch_open(stranger)
  } finally {
    await profile.close()
  }
}

test('a lost reply, an old Mac and a refusal keep every word and send nothing twice', async ({
  browser,
}) => {
  await board_linked(browser, async (board) => {
    await step('a reply lost after the Mac saved the message: shown once', () => lost(board))
    await step('never reached the Mac: kept through a reload, sent again once', () =>
      unreached(board),
    )
    await step('an old Mac and a refusal: the words come back', () => refused(board))
  })
})

// The Mac has the message but its reply is lost. The board's chat shows it, once, and the
// field is free again; nothing is waiting to be sent.
async function lost({ ipad, bound }: Linked) {
  await chat_open(ipad)
  await ipad.route(
    '**/api/whiteboard/event/v2?*',
    async (route) => {
      expect((await route.fetch()).ok()).toBe(true)
      await route.abort('failed')
    },
    { times: 1 },
  )
  await field(ipad).fill('Save first, then ack.')
  await send_button(ipad).click()
  await expect(mine(ipad, 'Save first, then ack.')).toHaveCount(1)
  await expect(mine(ipad, 'Save first, then ack.')).toHaveAttribute('data-local', 'false')
  await expect(mine(ipad, 'Save first, then ack.')).toContainText('Queued on the computer')
  await expect(ipad.locator('.chat__caption')).toHaveCount(0)
  expect(bound('poll').events).toHaveLength(1)
  await ipad.reload()
  await expect(mine(ipad, 'Save first, then ack.')).toHaveCount(1)
  expect(bound('poll').events).toHaveLength(1)
}

// The message never reached the Mac. It waits above the field as not confirmed, through a
// reload, while a new draft is written; Send waits for it. Send again sends it once.
async function unreached({ ipad, bound }: Linked) {
  const words = 'Redraw it that way.'
  await sketch_open(ipad)
  await pen_take(ipad)
  await draw(ipad)
  await select_stroke(ipad)
  await chat_open(ipad)
  await attach_shapes(ipad)
  const original = event_posted(ipad)
  await ipad.route('**/api/whiteboard/event/v2?*', (route) => route.abort('failed'), { times: 1 })
  await field(ipad).fill(words)
  await send_button(ipad).click()
  const waiting = mine(ipad, words)
  await expect(waiting).toHaveAttribute('data-local', 'true')
  await expect(waiting).toContainText('Not confirmed')
  await field_holds(field(ipad), '')
  await expect(ipad.locator('.chat__caption')).toContainText('One message is waiting above.')
  await field(ipad).fill('And label the retry with its timeout')
  await expect(send_button(ipad)).toBeDisabled()
  expect(bound('poll').events).toHaveLength(1)

  await ipad.reload()
  await expect(mine(ipad, words)).toHaveAttribute('data-local', 'true')
  await field_holds(field(ipad), 'And label the retry with its timeout')
  const replay = event_posted(ipad)
  await mine(ipad, words).getByRole('button', { name: 'Send again' }).click()
  expect((await replay).postData()).toEqual((await original).postData())
  await expect(mine(ipad, words).getByRole('img', { name: 'Selection · 1 shape' })).toBeVisible()
  await expect(mine(ipad, words)).toHaveAttribute('data-local', 'false')
  await expect(mine(ipad, words)).toHaveCount(1)
  await expect.poll(() => bound('poll').events.length).toBe(2)
  await expect(send_button(ipad)).toBeEnabled()
  await mine(ipad, words).getByRole('button', { name: 'Send again' }).waitFor({ state: 'detached' })
  expect((bound('poll').events as Json[]).filter((event) => event.text === words)).toHaveLength(1)
}

// An old Mac is found before a byte of the message is sent; a refusal from the Mac hands the
// words back into the field, before what was written since.
async function refused({ ipad, bound }: Linked) {
  const words = 'And label the retry with its timeout'

  // The ordinary link poll and the pre-send capability check both see the old server.
  await ipad.route('**/api/status?*', (route) => route.fulfill({ json: { protocol: 3 } }))
  await send_button(ipad).click()
  await expect(mine(ipad, words)).toHaveAttribute('data-local', 'true')
  await expect(mine(ipad, words)).toContainText('Update and restart the board')
  await ipad.unroute('**/api/status?*')
  expect(bound('poll').events).toHaveLength(2)

  await field(ipad).fill('Then tell me.')
  await ipad.route(
    '**/api/whiteboard/event/v2?*',
    (route) =>
      route.fulfill({
        status: 409,
        json: { code: 'events_full', message: 'The agent queue is full.' },
      }),
    { times: 1 },
  )
  await mine(ipad, words).getByRole('button', { name: 'Send again' }).click()
  await expect(ipad.locator('.chat__caption')).toContainText('Not sent: The agent queue is full.')
  await field_holds(field(ipad), `${words}\n\nThen tell me.`)
  await expect(mine(ipad, words)).toHaveCount(0)
  expect(bound('poll').events).toHaveLength(2)

  // Sent from the field, the words go once.
  await send_button(ipad).click()
  await field_holds(field(ipad), '')
  await expect.poll(() => bound('poll').events.length).toBe(3)
}
