// Whether an agent is connected to a board, as the person sees it on the iPad and the Mac: a
// mark on the Chat button, open or not, and on the pill at the head of the chat that names the
// chat open; on a board with several agents, a mark on each in the list of chats. It changes the moment a listener comes or goes,
// with nothing sent in between: the board lets go of each page's held question to tell it.
//
// Run: bun run build && npx playwright test tests/agent_presence.e2e.ts

import { expect, test, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'
import { chat_wait_ms } from '../src/shared/constants'
import {
  action_ms,
  board_linked,
  chat_button,
  chat_open,
  chat_pill,
  chats_open,
  navigation_ms,
  room,
  room_names,
  sketch_open,
  standing_trouble,
  type Cli,
} from './whiteboard_board'

test.use({ trace: 'off', actionTimeout: action_ms, navigationTimeout: navigation_ms })

// Sooner than a held question would be answered anyway, and sooner than a plain poll.
const told_ms = chat_wait_ms / 4

// An agent's staying listener, connected until it is stopped. Nothing is sent to it here.
function listener(root: string, binding: string) {
  const args = ['src/cli/main.ts', 'whiteboard-listen', '--binding', binding, '--jsonl']
  const child = spawn(process.env.BUN ?? 'bun', args, {
    env: { ...process.env, BOARD_DATA_DIR: root },
    stdio: ['ignore', 'ignore', 'inherit'],
  })
  const closed = once(child, 'close')
  return async () => {
    child.kill('SIGTERM')
    await closed
  }
}

const mark = (page: Page) => page.getByTestId('chat-presence')

// The board itself says who listens; the pages are then held to telling it within `told_ms`.
async function listening(cli: Cli, session: string, count: number) {
  const members = () => cli('whiteboard-members', '--session', session).listening?.length ?? 0
  await expect.poll(members, { timeout: navigation_ms }).toBe(count)
}

async function shown(page: Page, present: boolean) {
  await expect(mark(page)).toHaveAttribute('data-present', String(present), { timeout: told_ms })
  const name = present ? /^Chat\W+agent connected$/ : /^Chat\W+no agent connected$/
  await expect(chat_button(page)).toHaveAccessibleName(name)
}

test('Chat says whether an agent is connected, as one comes and goes', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, file, cli, session, ipad, stage }) => {
    const pill = chat_pill(ipad)
    await shown(ipad, false)
    await shown(stage, false)

    // Connected: the mark fills on both screens, with the chat closed.
    const leave = listener(root, file)

    try {
      await listening(cli, session, 1)
      await shown(ipad, true)
      await shown(stage, true)
      await ipad.screenshot({ path: test.info().outputPath('closed-connected.png') })

      // Open, the pill at the head of the chat names the agent that is there.
      await chat_open(ipad)
      await expect(pill).toHaveAccessibleName('Agent. Chats')
      await expect(pill).toHaveAttribute('data-present', 'true')
      await expect(standing_trouble(ipad)).toHaveCount(0)
      await ipad.screenshot({ path: test.info().outputPath('open-connected.png') })
    } finally {
      await leave()
    }

    // Gone: the pill says so, and the mark is an empty ring, on the Mac too.
    await listening(cli, session, 0)
    await expect(pill).toHaveAttribute('data-present', 'false', { timeout: told_ms })
    await expect(pill).toHaveAccessibleName('Agent, not connected. Chats')
    await shown(ipad, false)
    await shown(stage, false)
    await ipad.screenshot({ path: test.info().outputPath('open-gone.png') })
    await sketch_open(ipad)
    await ipad.screenshot({ path: test.info().outputPath('closed-gone.png') })
  })
})

test('on a board with several agents, the list of chats says whose agent is connected', async ({
  browser,
}) => {
  await board_linked(browser, async ({ root, cli, session, ipad }) => {
    const second = path.join(root, 'second.json')
    const join = ['--session', session, '--label', 'Second', '--out', second]
    expect(cli('whiteboard-join', ...join).code).toBe('joined')
    const chat = (name: string) => room(ipad, name)
    await ipad.reload()
    await chat_open(ipad)
    await chats_open(ipad)
    await expect(room_names(ipad)).toHaveText(['Agent', 'Second'])
    await expect(chat('Agent')).toHaveAttribute('data-present', 'false')
    await expect(chat('Second')).toHaveAttribute('data-present', 'false')
    await expect(standing_trouble(ipad)).toHaveCount(0)

    // Only Second is there: its chat is marked, the other faded, and the pill says whose is open.
    const leave = listener(root, second)

    try {
      await listening(cli, session, 1)
      await expect(chat('Second')).toHaveAttribute('data-present', 'true', { timeout: told_ms })
      await expect(chat('Agent')).toHaveAttribute('data-present', 'false')
      await expect(chat_pill(ipad)).toHaveAccessibleName('Agent, not connected. Chats')
      await expect(mark(ipad)).toHaveAttribute('data-present', 'true')
      await ipad.screenshot({ path: test.info().outputPath('chats-one-there.png') })
    } finally {
      await leave()
    }

    await listening(cli, session, 0)
    await expect(chat('Second')).toHaveAttribute('data-present', 'false', { timeout: told_ms })
    await expect(mark(ipad)).toHaveAttribute('data-present', 'false')
    await ipad.screenshot({ path: test.info().outputPath('chats-none-there.png') })
  })
})
