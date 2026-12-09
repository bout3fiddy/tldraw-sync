import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { outputs_kept_ms, outputs_prune, scene_kept_ms } from './native_commands'

test('a scene read leaves recent scenes and the newest, and boards idle for days go', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'outputs-prune-')))
  const sessions = path.join(root, 'sessions')
  const native = path.join(sessions, 'acc4ecca1f00000c', 'native')
  const idle = path.join(sessions, 'aacb8acda6000014')
  const recent = path.join(sessions, '6a4e7f0b7700000e')
  fs.mkdirSync(native, { recursive: true })
  fs.mkdirSync(path.join(idle, 'native'), { recursive: true })
  fs.mkdirSync(recent, { recursive: true })
  const now = Date.now()
  const aged = (file: string, ms: number) => {
    const at_s = (now - ms) / 1000
    fs.utimesSync(file, at_s, at_s)
  }
  const file = (name: string, ms: number) => {
    const at = path.join(native, name)
    fs.writeFileSync(at, '{}')
    aged(at, ms)
    return at
  }
  const old = file('scene-1-1.json', scene_kept_ms + 60_000)
  const fresh = file('scene-2-2.json', 60_000)
  const written = file('scene-3-3.json', 0)
  const other = file('edit.json', scene_kept_ms * 4)
  fs.writeFileSync(path.join(idle, 'drawing.png'), '')
  aged(path.join(idle, 'drawing.png'), outputs_kept_ms + 60_000)
  aged(path.join(idle, 'native'), outputs_kept_ms + 60_000)
  aged(idle, outputs_kept_ms + 60_000)
  fs.writeFileSync(path.join(recent, 'drawing.png'), '')
  aged(recent, outputs_kept_ms + 60_000)

  outputs_prune(written, now)
  expect([old, fresh, written, other].map((at) => fs.existsSync(at))).toEqual([
    false,
    true,
    true,
    true,
  ])
  expect(fs.existsSync(idle)).toBe(false)
  expect(fs.existsSync(recent)).toBe(true)

  // An hour apart at most: a board gone idle since is left for the next time.
  fs.mkdirSync(idle)
  aged(idle, outputs_kept_ms + 60_000)
  outputs_prune(written, now)
  expect(fs.existsSync(idle)).toBe(true)
})
