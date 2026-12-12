// The one-line install, site/install, writes over its folder. It must refuse a folder that is not
// its own before it downloads or changes anything.

import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const script = path.resolve(import.meta.dir, '../../site/install')

function install_run(home: string, folder: string) {
  return Bun.spawnSync(['sh', script], {
    env: { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', TLDRAW_SYNC_HOME: folder },
    stdout: 'pipe',
    stderr: 'pipe',
  })
}

test('the install script parses as POSIX sh', () => {
  expect(Bun.spawnSync(['sh', '-n', script]).exitCode).toBe(0)
})

test.skipIf(!['darwin', 'linux'].includes(process.platform))(
  'the install refuses a folder that holds something else, or a git checkout, and changes nothing',
  () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tldraw-sync-install-'))

    try {
      const home = path.join(root, 'home')
      fs.mkdirSync(home)
      const foreign = path.join(root, 'foreign')
      fs.mkdirSync(foreign)
      fs.writeFileSync(path.join(foreign, 'notes.txt'), 'mine')
      const checkout = path.join(root, 'checkout')
      fs.mkdirSync(path.join(checkout, '.git'), { recursive: true })
      fs.writeFileSync(path.join(checkout, 'package.json'), '{ "name": "tldraw-sync" }')

      const refused = install_run(home, foreign)
      expect(refused.exitCode).toBe(1)
      expect(refused.stderr.toString()).toContain('holds something else')
      expect(fs.readdirSync(foreign)).toEqual(['notes.txt'])
      expect(fs.readFileSync(path.join(foreign, 'notes.txt'), 'utf8')).toBe('mine')

      fs.mkdirSync(path.join(foreign, 'data'))
      fs.writeFileSync(path.join(foreign, 'package.json'), '{ "name": "yink" }')
      expect(install_run(home, foreign).stderr.toString()).toContain('holds something else')
      expect(fs.readFileSync(path.join(foreign, 'notes.txt'), 'utf8')).toBe('mine')

      const pulled = install_run(home, checkout)
      expect(pulled.exitCode).toBe(1)
      expect(pulled.stderr.toString()).toContain('git checkout')
      expect(fs.readdirSync(checkout).sort()).toEqual(['.git', 'package.json'])

      // Refused before Bun was fetched or a LaunchAgent written.
      expect(fs.readdirSync(home)).toEqual([])
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  },
)

// The one-line install asks its questions itself, before anything runs; `tldraw-sync install`
// asks the same when run by hand. They must offer the same choices in the same words.
test('the install script asks as yink install does', async () => {
  const { permissions_question } = await import('./install_permissions')
  const { voice_question } = await import('./install_voice')
  const text = fs.readFileSync(script, 'utf8')

  for (const line of [...permissions_question.split('\n'), ...voice_question.split('\n')]) {
    expect(text).toContain(line.trim())
  }
})

// Run the installer's own functions, keeping the network, speech and service managers out.
function run_fixture(root: string, commands: string, variables: Record<string, string> = {}) {
  const text = fs.readFileSync(script, 'utf8')
  const call = '\nmain "$@"'
  expect(text.trimEnd().endsWith(call)).toBe(true)
  const functions = text.slice(0, text.lastIndexOf(call))
  return Bun.spawnSync(['sh', '-c', functions + '\n' + commands], {
    cwd: root,
    env: { HOME: root, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', ...variables },
    timeout: 10_000,
  })
}

test('only a missing default archive while 1.0.0 is latest can use the original asset', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-download-'))
  try {
    const commands = `
      tmp=$HOME
      curl() {
        case "$*" in
          *github.com/bout3fiddy/yink/releases/latest/download/yink.tar.gz*)
            echo "$status_code"; return 22 ;;
          *api.github.com/repositories/1470456463/releases/latest*)
            printf '{"tag_name":"%s"}' "$tag" > "$tmp/latest.json" ;;
          *api.github.com/repositories/1470456463/releases/assets/868151645*) echo original ;;
          *) return 22 ;;
        esac
      }
      archive_get
    `
    const missing = { status_code: '404', tag: 'v1.0.0' }
    const original = run_fixture(root, commands, missing)
    expect(original.exitCode).toBe(0)
    expect(original.stdout.toString().trim()).toBe('original')
    const overrides: Record<string, string>[] = [
      { status_code: '500' },
      { tag: 'v1.0.1' },
      { YINK_ARCHIVE: 'file:///missing' },
      { TLDRAW_SYNC_ARCHIVE: 'file:///missing' },
    ]
    for (const change of overrides) {
      const result = run_fixture(root, commands, { ...missing, ...change })
      expect(result.exitCode).not.toBe(0)
      expect(result.stdout.toString()).not.toContain('original')
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

// A release from each side of the name change. The old one has only its original CLI.
function archive_make(root: string, name: string) {
  const folder = path.join(root, name)
  const file = path.join(root, name + '.tar.gz')
  fs.mkdirSync(path.join(folder, 'lib'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ name }, null, 2))
  fs.writeFileSync(path.join(folder, 'lib', name + '.mjs'), name)
  if (name === 'yink') fs.symlinkSync('yink.mjs', path.join(folder, 'lib', 'tldraw-sync.mjs'))
  expect(Bun.spawnSync(['tar', '-czf', file, '-C', root, name]).exitCode).toBe(0)
  return 'file://' + file
}

test('the first Yink upgrade keeps data, the service and both commands', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'yink-upgrade-'))
  try {
    const home = path.join(root, 'installed board')
    const data = path.join(home, 'data')
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(path.join(data, 'saved'), 'original')
    const old = archive_make(root, 'tldraw-sync')
    const current = archive_make(root, 'yink')
    const commands = `
      uname() { echo Darwin; }
      terminal() { return 1; }
      docker_retire() { :; }
      board_stop() { :; }
      port_used() { return 1; }
      signin_check() { :; }
      runtime_get() { printf '%s' "$HOME/runtime" > "$tmp/runtime"; }
      board_keep() {
        [ "$label" = com.tldraw-sync.board ] || fail "changed service"
        [ "$port" = "$expected_port" ] || fail "wrong port"
      }
      main
      "$bin/yink" test
      "$bin/tldraw-sync" test
    `
    const runtime = '#!/bin/sh\n[ "$2" != test ] || echo "$(cat "$1")"\n'
    fs.writeFileSync(path.join(root, 'runtime'), runtime, { mode: 0o700 })
    const previous = { TLDRAW_SYNC_HOME: home, TLDRAW_SYNC_ARCHIVE: old, TLDRAW_SYNC_PORT: '8888' }
    const install = run_fixture(root, commands, { ...previous, expected_port: '8888' })
    expect(install.exitCode, install.stderr.toString()).toBe(0)
    expect(install.stdout.toString()).toEndWith('tldraw-sync\ntldraw-sync\n')
    const upgrade = run_fixture(root, commands, {
      ...previous,
      TLDRAW_SYNC_HOME: path.join(root, 'unused'),
      YINK_HOME: home,
      YINK_ARCHIVE: current,
      YINK_PORT: '8989',
      expected_port: '8989',
    })
    expect(upgrade.exitCode, upgrade.stderr.toString()).toBe(0)
    expect(upgrade.stdout.toString()).toEndWith('yink\nyink\n')
    expect(fs.readFileSync(path.join(data, 'saved'), 'utf8')).toBe('original')
    expect(fs.readFileSync(path.join(home, 'lib', 'tldraw-sync.mjs'), 'utf8')).toBe('yink')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}, 20_000)
