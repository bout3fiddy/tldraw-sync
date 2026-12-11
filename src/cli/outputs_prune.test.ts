import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  agent_log_kept_ms,
  outputs_kept_ms,
  outputs_prune,
  render_kept_ms,
  scene_kept_ms,
} from './native_commands'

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

  outputs_prune(written, now, null)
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
  outputs_prune(written, now, null)
  expect(fs.existsSync(idle)).toBe(true)
})

// Each render left its picture beside the scenes, and each start of an agent host its log:
// Board UX held 66 pictures, the agents' folder 139 logs.
test('rendered pictures go a day after, and agent logs a week after their host has ended', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'outputs-prune-')))
  const sessions = path.join(root, 'sessions')
  const native = path.join(sessions, 'acc4ecca1f00000c', 'native')
  const other = path.join(sessions, '6a4e7f0b7700000e', 'native')
  const agents = path.join(root, 'agents')

  for (const directory of [native, other, agents]) fs.mkdirSync(directory, { recursive: true })

  const now = Date.now()
  const file = (directory: string, name: string, ms: number) => {
    const at = path.join(directory, name)
    fs.writeFileSync(at, '')
    const at_s = (now - ms) / 1000
    fs.utimesSync(at, at_s, at_s)
    return at
  }
  const ended = Bun.spawnSync(['true']).pid
  const kept = [
    file(native, 'render-2-1.png', render_kept_ms - 60_000),
    file(other, 'render-2-1.png', render_kept_ms - 60_000),
    file(agents, `acc4ecca1f00000c-${process.pid}.log`, agent_log_kept_ms + 60_000),
    file(agents, `acc4ecca1f00000c-${ended}0.log`, agent_log_kept_ms - 60_000),
    file(agents, 'acc4ecca1f00000c-0123.binding', agent_log_kept_ms + 60_000),
  ]
  const gone = [
    file(native, 'render-1-1.png', render_kept_ms + 60_000),
    file(other, 'render-1-1.png', render_kept_ms + 60_000),
    file(agents, `acc4ecca1f00000c-${ended}.log`, agent_log_kept_ms + 60_000),
  ]
  const written = file(native, 'scene-3-3.json', 0)

  try {
    outputs_prune(written, now, agents)
    expect(kept.map((at) => fs.existsSync(at))).toEqual(kept.map(() => true))
    expect(gone.map((at) => fs.existsSync(at))).toEqual(gone.map(() => false))
    expect(fs.existsSync(written)).toBe(true)
  } finally {
    fs.rmSync(root, { recursive: true })
  }
})
