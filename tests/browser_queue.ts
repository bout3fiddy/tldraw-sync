// One browser run at a time on a computer. Agents share it, and two runs at once starve each
// other: journeys time out that would have passed, and get run again to find out. A run waits
// here for the one before it, and says whom it waits for. GitHub's machines each hold one run,
// so there is no queue there.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// One place for every run on the computer, whatever temporary directory each agent was given.
const queue_root = fs.existsSync('/tmp') ? '/tmp' : os.tmpdir()
const queue_path = path.join(queue_root, 'tldraw-sync-browser-queue')
const owner_path = path.join(queue_path, 'owner')
const poll_ms = 1_000
const say_every_ms = 30_000
const wait_ms_max = 45 * 60_000

type Owner = { pid: number; cwd: string }

function owner_read(): Owner | null {
  try {
    const owner = JSON.parse(fs.readFileSync(owner_path, 'utf8')) as Owner
    return Number.isInteger(owner.pid) && owner.pid > 0 ? owner : null
  } catch {
    return null
  }
}

function process_lives(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// Making a directory either happens or fails, whoever else tries at the same moment.
function queue_take(): boolean {
  try {
    fs.mkdirSync(queue_path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    return false
  }
  fs.writeFileSync(owner_path, JSON.stringify({ pid: process.pid, cwd: process.cwd() }))
  return true
}

// A run that died without leaving is let go of: its process is gone, or it never wrote who it
// was and the directory has stood longer than a write takes.
function queue_free_if_left(): void {
  const owner = owner_read()
  if (owner !== null) {
    if (!process_lives(owner.pid)) fs.rmSync(queue_path, { recursive: true, force: true })
    return
  }
  try {
    const age_ms = Date.now() - fs.statSync(queue_path).mtimeMs
    if (age_ms > 10_000) fs.rmSync(queue_path, { recursive: true, force: true })
  } catch {
    // Gone already: the next take decides.
  }
}

function queue_leave(): void {
  if (owner_read()?.pid === process.pid) fs.rmSync(queue_path, { recursive: true, force: true })
}

export default async function browser_queue(): Promise<() => void> {
  if (process.env.CI) return () => {}
  const waiting_since_ms = Date.now()
  let said_ms = 0
  while (!queue_take()) {
    queue_free_if_left()
    const waited_ms = Date.now() - waiting_since_ms
    if (waited_ms > wait_ms_max) {
      throw new Error(`Another browser run held this computer for ${wait_ms_max / 60_000} min.`)
    }
    if (Date.now() - said_ms >= say_every_ms) {
      said_ms = Date.now()
      const owner = owner_read()
      const whose = owner === null ? '' : ` (pid ${owner.pid}, in ${owner.cwd})`
      console.log(`Waiting for another browser run${whose}: one at a time on this computer.`)
    }
    await new Promise((resolve) => setTimeout(resolve, poll_ms))
  }
  process.once('exit', queue_leave)
  return queue_leave
}
