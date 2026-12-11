// Invisible idle-agent lifecycle end-to-end: helpers start lazily and shed when idle; an idle
// agent stays awake while its board is open or while it owns a background child job; once quiet
// and closed it hibernates its model process and wakes transparently with --resume on the next
// message; a long-dormant agent outside the keep floor retires cleanly; and a host whose daemon
// stops exits cleanly instead of lingering forever.
//
// Run: bun run build && bunx playwright test tests/agent_idle.e2e.ts

import { expect, test } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  action_ms,
  answers,
  chat_open,
  chat_pill,
  command,
  field,
  ipad_portrait,
  navigation_ms,
  send_button,
  start_disposable,
} from './whiteboard_board'

test.use({ trace: 'off', actionTimeout: action_ms, navigationTimeout: navigation_ms })

const joined_ms = 20_000

function count_procs(pattern: string): number {
  const out = spawnSync('ps', ['-A', '-ww', '-o', 'args='], { encoding: 'utf8' }).stdout
  return out
    .split('\n')
    .filter((line) => line.includes(pattern) && !line.includes('ps -A')).length
}

test('helpers shed, thinker hibernates and resumes invisibly, and guards protect live work', async ({
  browser,
}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-idle-e2e-')))
  const config = path.join(root, 'config', 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  const fake = `${process.env.BUN ?? 'bun'} ${path.resolve('tests/fake_claude.ts')}`
  const agents = [
    '[Claude]',
    `start = "${fake}"`,
    'permissions = "never-ask"',
    `folder = "${root}"`,
    'desk = "haiku"',
    'drawer = "sonnet"',
    '',
  ].join('\n')
  fs.writeFileSync(path.join(config, 'agents.toml'), agents)

  const env_keys = [
    'XDG_CONFIG_HOME',
    'TLDRAW_SYNC_WARM_AGENTS',
    'TLDRAW_SYNC_KEPT_AGENTS',
    'TLDRAW_SYNC_IDLE_HELPER_MS',
    'TLDRAW_SYNC_IDLE_HIBERNATE_MS',
    'TLDRAW_SYNC_IDLE_RETIRE_MS',
    'TLDRAW_SYNC_IDLE_TICK_MS',
    'TLDRAW_SYNC_JOB_GRACE_MS',
    'TLDRAW_SYNC_DAEMON_GONE_MS',
  ] as const
  const saved = Object.fromEntries(env_keys.map((k) => [k, process.env[k]]))

  process.env.XDG_CONFIG_HOME = path.join(root, 'config')
  process.env.TLDRAW_SYNC_WARM_AGENTS = '0'
  process.env.TLDRAW_SYNC_KEPT_AGENTS = '1'
  process.env.TLDRAW_SYNC_IDLE_HELPER_MS = '1200'
  process.env.TLDRAW_SYNC_IDLE_HIBERNATE_MS = '2200'
  process.env.TLDRAW_SYNC_IDLE_RETIRE_MS = '60000'
  process.env.TLDRAW_SYNC_IDLE_TICK_MS = '300'
  process.env.TLDRAW_SYNC_JOB_GRACE_MS = '0'
  process.env.TLDRAW_SYNC_DAEMON_GONE_MS = '1200'

  const context = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
  const page = await context.newPage()
  // Every fake_claude process for this board carries the board's temp root in --add-dir / prompt.
  const fake_procs = () =>
    spawnSync('ps', ['-A', '-ww', '-o', 'args='], { encoding: 'utf8' })
      .stdout.split('\n')
      .filter((line) => line.includes('fake_claude.ts') && line.includes(root)).length
  const host_procs = () => count_procs(root)

  try {
    await start_disposable(root)
    const created = command(root, 'session-create', '--name', 'IdleLife')
    const session = String(created.session.id)
    const port = new URL(String(created.stage_url)).port
    const board_url = `http://127.0.0.1:${port}/s/${session}/draw`

    await page.goto(board_url)
    await chat_open(page)
    await page.getByRole('button', { name: 'Start Claude' }).click()
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })

    // 1. Lazy helpers: only the thinker is running after join (no desk or drawer spawned yet).
    expect(fake_procs()).toBe(1)

    // Ask initial session id before hibernation.
    await field(page).fill('resume?')
    await send_button(page).click()
    const fresh = answers(page, /Resumed: fresh \(session fake-session-[a-f0-9]+\)\./)
    await expect(fresh).toBeVisible({ timeout: joined_ms })
    const initial_text = (await fresh.textContent()) ?? ''
    const session_id = /fake-session-[a-f0-9]+/.exec(initial_text)![0]

    // Trigger desk + drawer on demand, then confirm both shed back to 1 when idle.
    await field(page).fill('draw: a quick card')
    await send_button(page).click()
    await expect(answers(page, 'Drew: draw: a quick card')).toBeVisible({ timeout: joined_ms })
    await expect.poll(fake_procs, { timeout: joined_ms }).toBe(1)

    // 2. Board-open guard: while the page is open, thinker stays awake past hibernate_idle_ms.
    await page.waitForTimeout(2800)
    expect(fake_procs()).toBe(1)

    // 3. Close the board tab -> thinker hibernates to 0 fake_claude procs while staying on board.
    await page.goto('about:blank')
    await expect.poll(fake_procs, { timeout: joined_ms }).toBe(0)

    // 4. Reopen board: agent is seamlessly present; sending a message wakes it with --resume.
    await page.goto(board_url)
    await chat_open(page)
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    await field(page).fill('resume?')
    await send_button(page).click()
    await expect(
      answers(page, `Resumed: ${session_id} (session ${session_id}).`),
    ).toBeVisible({ timeout: joined_ms })
    expect(fake_procs()).toBeGreaterThanOrEqual(1)

    // 5. Live child-job guard: a background job vetoes hibernation even after closing the board.
    await field(page).fill('bg: run watcher')
    await send_button(page).click()
    await expect(answers(page, 'Started background job.')).toBeVisible({ timeout: joined_ms })
    await page.goto('about:blank')
    await page.waitForTimeout(3000)
    expect(fake_procs()).toBe(1)

    // 6. Orphan reaping: stopping the daemon makes the host exit cleanly after daemon_gone_ms.
    command(root, 'stop')
    await expect.poll(host_procs, { timeout: joined_ms }).toBe(0)
  } finally {
    await context.close()
    spawnSync('pkill', ['-f', root])
    command(root, 'stop')
    for (const k of env_keys) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a long-dormant agent outside the keep floor retires cleanly while a kept agent stays', async ({
  browser,
}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-retire-e2e-')))
  const config = path.join(root, 'config', 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  const fake = `${process.env.BUN ?? 'bun'} ${path.resolve('tests/fake_claude.ts')}`
  const agents = [
    '[Claude]',
    `start = "${fake}"`,
    'permissions = "never-ask"',
    `folder = "${root}"`,
    '',
  ].join('\n')
  fs.writeFileSync(path.join(config, 'agents.toml'), agents)

  const env_keys = [
    'XDG_CONFIG_HOME',
    'TLDRAW_SYNC_WARM_AGENTS',
    'TLDRAW_SYNC_KEPT_AGENTS',
    'TLDRAW_SYNC_IDLE_HIBERNATE_MS',
    'TLDRAW_SYNC_IDLE_RETIRE_MS',
    'TLDRAW_SYNC_IDLE_TICK_MS',
    'TLDRAW_SYNC_JOB_GRACE_MS',
  ] as const
  const saved = Object.fromEntries(env_keys.map((k) => [k, process.env[k]]))

  process.env.XDG_CONFIG_HOME = path.join(root, 'config')
  process.env.TLDRAW_SYNC_WARM_AGENTS = '0'
  process.env.TLDRAW_SYNC_KEPT_AGENTS = '1'
  process.env.TLDRAW_SYNC_IDLE_HIBERNATE_MS = '900'
  process.env.TLDRAW_SYNC_IDLE_RETIRE_MS = '1800'
  process.env.TLDRAW_SYNC_IDLE_TICK_MS = '300'
  process.env.TLDRAW_SYNC_JOB_GRACE_MS = '0'

  const context = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
  const page = await context.newPage()

  try {
    await start_disposable(root)
    const first = command(root, 'session-create', '--name', 'Older')
    const second = command(root, 'session-create', '--name', 'Newer')
    const s1 = String(first.session.id)
    const s2 = String(second.session.id)
    const port = new URL(String(first.stage_url)).port

    await page.goto(`http://127.0.0.1:${port}/s/${s1}/draw`)
    await chat_open(page)
    await page.getByRole('button', { name: 'Start Claude' }).click()
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })

    // Give the newer board a strictly later join timestamp, then close the browser tab.
    await page.waitForTimeout(300)
    await page.goto(`http://127.0.0.1:${port}/s/${s2}/draw`)
    await chat_open(page)
    await page.getByRole('button', { name: 'Start Claude' }).click()
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    await page.goto('about:blank')

    const members_of = (session: string) =>
      (command(root, 'whiteboard-members', '--session', session).members as unknown[]).length

    // Older agent (rank 2 > kept_min 1) retires cleanly; newer agent (rank 1 <= kept_min 1) stays.
    await expect.poll(() => members_of(s1), { timeout: joined_ms }).toBe(0)
    await page.waitForTimeout(1000)
    expect(members_of(s2)).toBe(1)
  } finally {
    await context.close()
    spawnSync('pkill', ['-f', root])
    command(root, 'stop')
    for (const k of env_keys) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('a sleeping agent on older code hands its place to a host on the new, and keeps its session', async ({
  browser,
}) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-handover-e2e-')))
  const config = path.join(root, 'config', 'tldraw-sync')
  fs.mkdirSync(config, { recursive: true })
  const fake = `${process.env.BUN ?? 'bun'} ${path.resolve('tests/fake_claude.ts')}`
  const agents = [
    '[Claude]',
    `start = "${fake}"`,
    'permissions = "never-ask"',
    `folder = "${root}"`,
    '',
  ].join('\n')
  fs.writeFileSync(path.join(config, 'agents.toml'), agents)

  // The checkout the hosts take as theirs: main moves on when this one gains a commit.
  const code = path.join(root, 'code')
  fs.mkdirSync(code)
  const git = (...args: string[]) =>
    spawnSync('git', ['-C', code, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args])
  git('init', '-q')
  git('commit', '-q', '--allow-empty', '-m', 'one')

  const env_keys = [
    'XDG_CONFIG_HOME',
    'TLDRAW_SYNC_CODE_DIR',
    'TLDRAW_SYNC_WARM_AGENTS',
    'TLDRAW_SYNC_KEPT_AGENTS',
    'TLDRAW_SYNC_IDLE_HIBERNATE_MS',
    'TLDRAW_SYNC_IDLE_RETIRE_MS',
    'TLDRAW_SYNC_IDLE_TICK_MS',
    'TLDRAW_SYNC_JOB_GRACE_MS',
    'TLDRAW_SYNC_DAEMON_GONE_MS',
  ] as const
  const saved = Object.fromEntries(env_keys.map((k) => [k, process.env[k]]))

  process.env.XDG_CONFIG_HOME = path.join(root, 'config')
  process.env.TLDRAW_SYNC_CODE_DIR = code
  process.env.TLDRAW_SYNC_WARM_AGENTS = '0'
  process.env.TLDRAW_SYNC_KEPT_AGENTS = '1'
  process.env.TLDRAW_SYNC_IDLE_HIBERNATE_MS = '900'
  process.env.TLDRAW_SYNC_IDLE_RETIRE_MS = '600000'
  process.env.TLDRAW_SYNC_IDLE_TICK_MS = '300'
  process.env.TLDRAW_SYNC_JOB_GRACE_MS = '0'
  process.env.TLDRAW_SYNC_DAEMON_GONE_MS = '1200'

  const context = await browser.newContext({ viewport: ipad_portrait, hasTouch: true })
  const page = await context.newPage()
  let session = ''
  const fake_procs = () =>
    spawnSync('ps', ['-A', '-ww', '-o', 'args='], { encoding: 'utf8' })
      .stdout.split('\n')
      .filter((line) => line.includes('fake_claude.ts') && line.includes(root)).length
  // The hosts for this journey's board, by pid.
  const hosts = (session: string) =>
    spawnSync('ps', ['-A', '-ww', '-o', 'pid=,args='], { encoding: 'utf8' })
      .stdout.split('\n')
      .filter((line) => line.includes(' agent-host ') && line.includes(session))
      .map((line) => line.trim().split(/\s+/)[0])

  try {
    await start_disposable(root)
    const created = command(root, 'session-create', '--name', 'Handover')
    session = String(created.session.id)
    const port = new URL(String(created.stage_url)).port
    const board_url = `http://127.0.0.1:${port}/s/${session}/draw`

    await page.goto(board_url)
    await chat_open(page)
    await page.getByRole('button', { name: 'Start Claude' }).click()
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    const named = (await chat_pill(page).textContent()) ?? ''

    await field(page).fill('resume?')
    await send_button(page).click()
    const fresh = answers(page, /Resumed: fresh \(session fake-session-[a-f0-9]+\)\./)
    await expect(fresh).toBeVisible({ timeout: joined_ms })
    const session_id = /fake-session-[a-f0-9]+/.exec((await fresh.textContent()) ?? '')![0]

    // Quiet and closed: the thinker sleeps. On the same code, the host stays.
    await page.goto('about:blank')
    await expect.poll(fake_procs, { timeout: joined_ms }).toBe(0)
    const first = hosts(session)
    expect(first).toHaveLength(1)
    await page.waitForTimeout(1500)
    expect(hosts(session)).toEqual(first)

    // Main moves on: a host on the new code takes the place, and the old one goes.
    git('commit', '-q', '--allow-empty', '-m', 'two')
    const one_new = () => {
      const now = hosts(session)
      return now.length === 1 && now[0] !== first[0]
    }
    await expect.poll(one_new, { timeout: joined_ms }).toBe(true)
    const members = command(root, 'whiteboard-members', '--session', session).members as unknown[]
    expect(members).toHaveLength(1)

    // The agent is still there by its name, and the next message wakes the same session.
    await page.goto(board_url)
    await chat_open(page)
    await expect(chat_pill(page)).toHaveAttribute('data-present', 'true', { timeout: joined_ms })
    expect((await chat_pill(page).textContent()) ?? '').toBe(named)
    await field(page).fill('resume?')
    await send_button(page).click()
    await expect(
      answers(page, `Resumed: ${session_id} (session ${session_id}).`),
    ).toBeVisible({ timeout: joined_ms })
  } finally {
    await context.close()
    spawnSync('pkill', ['-f', root])
    if (session !== '') for (const pid of hosts(session)) spawnSync('kill', [pid!])
    command(root, 'stop')
    for (const k of env_keys) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    fs.rmSync(root, { recursive: true, force: true })
  }
})
