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
test('the install script asks as tldraw-sync install does', async () => {
  const { permissions_question } = await import('./install_permissions')
  const { voice_question } = await import('./install_voice')
  const text = fs.readFileSync(script, 'utf8')

  for (const line of [...permissions_question.split('\n'), ...voice_question.split('\n')]) {
    expect(text).toContain(line.trim())
  }
})
