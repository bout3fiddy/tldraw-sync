// Keep a real pen page and a valid host edit from before the offline fence. Run with
// PRIOR_BOARD_CHECKOUT pointing to a built 1ba6da1 checkout to use that exact browser and CLI;
// the normal gate uses a test-only unmarked pen speaking the same sync protocol.
import { expect, test } from '@playwright/test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  command, command_at, draw, ipad_portrait, pen_take, protocol, start_disposable,
} from './whiteboard_board'

const owner = 'native-views-test'
const fresh_generation = `n1-${'7'.repeat(32)}`

test('cutover rejects a reconnecting pen and a valid old host edit', async ({ browser }) => {
  const parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cutover-e2e-')))
  const root = path.join(parent, 'board')
  const ipad = await browser.newPage({ viewport: ipad_portrait, hasTouch: true })
  ipad.setDefaultNavigationTimeout(10_000)
  const prior = (...args: string[]) =>
    command_at(process.env.PRIOR_BOARD_CHECKOUT ?? process.cwd(), root, ...args)
  const old_file = path.join(root, 'old.binding')
  const new_file = path.join(root, 'refreshed.binding')
  const edit = path.join(parent, 'edit.json')
  const link = ['whiteboard-link', '--protocol', protocol, '--owner', owner, '--out']

  try {
    const made = spawnSync(
      process.env.BUN ?? 'bun',
      ['tests/fixtures/native_views.ts', root, '--unmarked'],
      { timeout: 10_000, encoding: 'utf8' },
    )
    expect(made.status, made.stderr).toBe(0)
    const { session } = JSON.parse(made.stdout)
    const opener = path.join(root, process.platform === 'darwin' ? 'open' : 'xdg-open')
    fs.writeFileSync(opener, '#!/bin/sh\nexit 0\n', { mode: 0o700 })
    await start_disposable(root, process.env.PRIOR_BOARD_CHECKOUT)
    const linked = prior(...link, old_file, '--native')
    expect(linked.session).toBe(session)
    const origin = new URL(linked.stage_url).origin
    const port = new URL(origin).port
    const out = path.join(parent, 'read')
    const scene = prior('whiteboard-scene', '--binding', old_file, '--out', out)
    expect(scene.code).toBe('scene_read')
    const { records, hashes, base_sequence } = JSON.parse(fs.readFileSync(scene.scene_path, 'utf8'))
    const record = records.find((r: { id: string }) => r.id === 'shape:scene-house')
    const update = { base_hash: hashes[record.id], record: { ...record, x: record.x + 42 } }
    const proposal = { base_sequence, adds: [], updates: [update], deletes: [] }
    fs.writeFileSync(edit, JSON.stringify(proposal))

    if (!process.env.PRIOR_BOARD_CHECKOUT) {
      await ipad.route(
        '**/s/*/draw',
        (route) =>
          route.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><div id="root"></div>',
          }),
        { times: 1 },
      )
    }

    await ipad.goto(`${origin}/s/${session}/draw`, { waitUntil: 'domcontentloaded' })

    if (!process.env.PRIOR_BOARD_CHECKOUT) {
      const build = spawnSync(process.env.BUN ?? 'bun', [
        'build',
        'tests/fixtures/unmarked_pen.tsx',
        '--outdir',
        parent,
        '--production',
      ])
      expect(build.status, build.stderr.toString()).toBe(0)
      await ipad.addStyleTag({ path: path.join(parent, 'unmarked_pen.css') })
      await ipad.addScriptTag({ path: path.join(parent, 'unmarked_pen.js'), type: 'module' })
    }

    await expect(ipad.locator('.surface .tl-canvas')).toBeVisible()
    const local_ink = ipad.locator('.surface .tl-shape[data-shape-type="draw"]')
    await expect(local_ink).toHaveCount(0)
    await expect(
      ipad.locator('.surface .tl-shape[data-shape-id="shape:scene-house"]'),
    ).toBeVisible()
    await ipad.context().setOffline(true)
    expect(prior('stop').status).toBe('success')
    await draw(ipad)
    await expect(local_ink).toHaveCount(1)

    fs.writeFileSync(path.join(root, 'native.generation'), fresh_generation, { flag: 'wx' })
    expect(command(root, 'start', '--port', port, '--no-open').status).toBe('success')
    const status = () => command(root, 'status', '--session', session)
    const before = status()
    const disk = path.join(root, 'sessions', session)
    const bytes = () =>
      ['native.journal', 'board.snapshot', 'events.state']
        .map((file) => {
          const name = path.join(disk, file)
          return fs.existsSync(name) ? fs.readFileSync(name) : null
        })
        .concat(fs.readFileSync(path.join(root, 'sessions.registry')))
    const before_bytes = bytes()
    const cdp = await ipad.context().newCDPSession(ipad)
    await cdp.send('Network.enable')
    const errors: string[] = []
    cdp.on('Network.webSocketFrameError', ({ errorMessage }) => errors.push(errorMessage))
    await ipad.context().setOffline(false)
    await expect.poll(() => errors.some((error) => error.includes('412'))).toBe(true)
    expect(status().pen_connected).toBe(false)
    const args = ['whiteboard-edit', '--file', edit, '--binding']
    expect(prior(...args, old_file).code).toBe('generation_changed')
    expect(command(root, ...args, old_file).code).toBe('generation_changed')
    const stale = path.join(root, 'wrong.binding')
    const binding = JSON.parse(fs.readFileSync(old_file, 'utf8'))
    fs.writeFileSync(stale, JSON.stringify({ ...binding, generation: `n1-${'8'.repeat(32)}` }), {
      mode: 0o600,
    })
    expect(command(root, ...args, stale).code).toBe('generation_changed')
    expect(status().document_hash).toBe(before.document_hash)
    expect(bytes()).toEqual(before_bytes)

    // The old edit was valid, not merely malformed. Only a deliberate new binding permits it.
    expect(command(root, ...link, new_file).status).toBe('failure')
    expect(command(root, ...link, new_file, '--binding', old_file).session).toBe(session)
    expect(command(root, ...args, new_file).code).toBe('edit_written')
    expect(command(root, 'session-create').code).toBe('session_created')
    await ipad.reload()
    await expect.poll(() => status().pen_connected).toBe(true)
    await expect(local_ink).toHaveCount(0)
    await pen_take(ipad)
    await draw(ipad)
    await expect.poll(() => status().shapes_count).toBe(before.shapes_count + 1)
  } finally {
    await ipad.close()

    if (fs.existsSync(path.join(root, 'server.json'))) command(root, 'stop')

    fs.rmSync(parent, { recursive: true, force: true })
  }
})
