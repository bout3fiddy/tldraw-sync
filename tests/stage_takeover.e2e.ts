import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { answers, board_linked, chat_send, mine, protocol } from './whiteboard_board'

// Private binding material must not enter a Playwright trace.
test.use({ trace: 'off' })

test('the local stage has no host controls and chat survives a terminal handoff', async ({
  browser,
}) => {
  await board_linked(browser, async ({ stage, ipad, cli, bound, root, session, origin }) => {
    await expect(stage.getByRole('button', { name: 'Open on iPad' })).toBeVisible()
    const move = { name: 'Move a host here', includeHidden: true }
    await expect(stage.getByRole('button', move)).toHaveCount(0)
    await expect(stage.getByRole('dialog', move)).toHaveCount(0)

    // The retired stage chat route hands out nothing.
    const response = await fetch(`${origin}/api/whiteboard/stage?session=${session}`, {
      headers: { 'x-board-stage': 'chat' },
    })
    expect(response.status).toBe(403)
    expect(await response.text()).not.toContain('token')

    const file = path.join(root, 'incoming.json')
    const owner = 'stage-incoming'
    const linked = cli('whiteboard-link', '--protocol', protocol, '--owner', owner, '--out', file)
    expect(linked.code).toBe('linked')
    const installed = path.join(root, 'replacement.json')
    const before = fs.readFileSync(path.join(root, 'sessions.registry'))
    const select = ['--owner', owner, '--target', session]
    const inspect = () => cli('whiteboard-inspect', ...select)
    const attach = (revision: string, interrupt: string) =>
      cli('whiteboard-attach', ...select, '--revision', revision, '--out', installed,
        '--leave', linked.session, '--displace', 'e2e', '--interrupt', interrupt)
    const initial = inspect()
    await chat_send(ipad, 'In flight')
    expect(bound('poll').events).toHaveLength(1)
    await chat_send(ipad, 'Still queued')
    expect(attach(initial.revision, '~').code).toBe('assignment_changed')
    expect(fs.readFileSync(path.join(root, 'sessions.registry')).equals(before)).toBe(true)
    expect(fs.existsSync(installed)).toBe(false)

    const plan = inspect()
    expect(attach(plan.revision, plan.recovery).code).toBe('attached')
    expect(fs.statSync(installed).mode & 0o777).toBe(0o600)
    expect(bound('poll').code).toBe('not_authorized')
    const poll = (binding: string) =>
      cli('whiteboard-poll', '--protocol', protocol, '--binding', binding)
    expect(poll(file).code).toBe('not_authorized')
    await expect(mine(ipad, 'In flight')).toContainText('Interrupted by handoff')
    const directives = cli('whiteboard-directives', '--binding', installed)
    expect(directives.version).toBe(1)
    const [executable, ...args] = directives.argv.listen
    expect(executable).toBe('tldraw-sync')
    const listen = spawnSync(process.env.BUN ?? 'bun', ['src/cli/main.ts', ...args], {
      env: { ...process.env, BOARD_DATA_DIR: root }, timeout: 10000, encoding: 'utf8',
    })
    expect(listen.status).toBe(0)
    const event = JSON.parse(listen.stdout)
    expect(event.text).toBe('Still queued')
    expect(event.include_sketch).toBe(false)
    expect(event).not.toHaveProperty('sketch_hash')
    const ack = ['whiteboard-ack', '--binding', installed, '--event', event.id]
    expect(cli(...ack, '--state', 'received').code).toBe('acknowledged')
    expect(cli(...ack, '--state', 'updated', '--message', 'Moved.').code).toBe('acknowledged')
    await expect(answers(ipad, 'Moved.')).toHaveCount(1)
  })
})
