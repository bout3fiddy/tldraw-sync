import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import { answers, board_linked, chat_send, mine, protocol } from './whiteboard_board'

// No trace, screenshot or persistent browser context may retain operator or binding material.
test.use({ trace: 'off' })

test('local stage operator reviews, cancels and re-inspects before taking a board', async ({
  browser,
}) => {
  await board_linked(browser, async ({ stage, ipad, cli, bound, root, session, origin }) => {
    const file = path.join(root, 'incoming.json')
    const owner = 'stage-incoming'
    const linked = cli('whiteboard-link', '--protocol', protocol, '--owner', owner, '--out', file)
    expect(linked.code).toBe('linked')
    const before = fs.readFileSync(path.join(root, 'sessions.registry'))
    const sheet = stage.getByRole('dialog', { name: 'Move a host here' })
    const open = async () => {
      await stage.getByRole('button', { name: 'Move a host here' }).click()
      await sheet.getByLabel('Incoming host id').fill(owner)
    }
    const key = sheet.getByLabel('Operator key', { exact: false })
    const inspect = async () => {
      await key.setInputFiles(path.join(root, 'takeover.key'))
      await sheet.getByRole('button', { name: 'Inspect' }).click()
      await expect(sheet.getByRole('checkbox')).toHaveCount(4)
    }
    const confirm = async () => {
      for (const check of await sheet.getByRole('checkbox').all()) await check.check()

      await sheet.getByRole('button', { name: 'Confirm move' }).click()
    }
    await open()

    // The retired stage chat route hands out nothing; a well-formed wrong key signs nothing.
    const response = await fetch(`${origin}/api/whiteboard/stage?session=${session}`, {
      headers: { 'x-board-stage': 'chat' },
    })
    expect(response.status).toBe(403)
    expect(await response.text()).not.toContain('token')
    await key.setInputFiles({
      name: 'wrong.key',
      mimeType: 'text/plain',
      buffer: Buffer.from('c'.repeat(64)),
    })
    await sheet.getByRole('button', { name: 'Inspect' }).click()
    await expect(sheet.getByRole('status')).toContainText('Not authorized')
    await inspect()
    await expect(
      sheet.getByRole('checkbox', { name: `Leave ${linked.session} without a host.` }),
    ).not.toBeChecked()
    await sheet.getByRole('button', { name: 'Cancel' }).click()
    await expect(sheet).toHaveCount(0)
    await open()
    await inspect()
    await chat_send(ipad, 'In flight')
    expect(bound('poll').events).toHaveLength(1)
    await chat_send(ipad, 'Still queued')
    await confirm()
    await expect(sheet.getByRole('status')).toContainText('Assignment changed')
    expect(fs.readFileSync(path.join(root, 'sessions.registry')).equals(before)).toBe(true)
    expect(fs.existsSync(path.join(root, 'bindings'))).toBe(false)
    await inspect()
    await expect(sheet).toContainText(`${session}: keep 1 unexposed; exposed: 1 queued`)
    await expect(
      sheet.getByRole('checkbox', { name: `Assign ${owner} to ${session}.` }),
    ).not.toBeChecked()
    await expect(sheet.getByRole('checkbox', { name: 'Displace e2e.' })).not.toBeChecked()
    await sheet.getByRole('button', { name: 'Confirm move' }).click()
    await expect(sheet.getByRole('checkbox')).toHaveCount(4)
    await confirm()
    await expect(sheet.getByRole('status')).toContainText('Host moved.')
    const result = await sheet.getByRole('status').innerText()
    const relative = result.match(/bindings\/[0-9a-f]{64}\.json$/)?.[0]
    expect(relative).toBeDefined()
    const installed = path.join(root, relative!)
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
