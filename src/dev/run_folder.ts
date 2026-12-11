// The folder a `bun test` run keeps its temporary files in (src/dev/test_preload.ts), and the
// sweep of the folders of runs that were killed before they could remove their own.

import fs from 'node:fs'
import path from 'node:path'

// Short, as a test's home sits in it and the wake receiver's socket path in that home must fit
// Darwin's 104 bytes (src/server/receiver_endpoint.ts).
const run_folder_prefix = 'bun-test-'
const run_folder_pattern = /^bun-test-(\d+)$/

export function run_folder_name(pid: number): string {
  return `${run_folder_prefix}${pid}`
}

function process_alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// Removes each run folder in `system` that this user made and whose run has ended, and says how
// many. A run whose number another process now holds waits for that one to end.
export function runs_ended_remove(system: string): number {
  let removed = 0
  for (const name of fs.readdirSync(system)) {
    const match = run_folder_pattern.exec(name)
    if (match === null || process_alive(Number(match[1]))) continue
    const folder = path.join(system, name)
    const stat = fs.lstatSync(folder)
    if (!stat.isDirectory() || stat.uid !== process.getuid!()) continue
    fs.rmSync(folder, { recursive: true, force: true })
    removed++
  }
  return removed
}

// Makes this process's run folder in `system`, empty. One there already was left by a killed
// run whose number this process was given again.
export function run_folder_make(system: string): string {
  const folder = path.join(system, run_folder_name(process.pid))
  fs.rmSync(folder, { recursive: true, force: true })
  fs.mkdirSync(folder, { mode: 0o700 })
  return folder
}
