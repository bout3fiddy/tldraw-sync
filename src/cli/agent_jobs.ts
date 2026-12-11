// Detect live background jobs started by an agent's engine process (dev servers, builds, gates,
// watchers) without false-positiving on startup MCP servers or git's internal fsmonitor daemon.

import { assert } from '../shared/assert'
import { age_ms } from './codex_bridge'

// Children started within this window of engine launch are treated as engine boot helpers (MCP).
export const engine_boot_grace_ms = 30_000

const internal_helper_pattern = new RegExp(
  [
    '\\bfsmonitor--daemon\\b',
    '\\bmcp(?:-server)?\\b',
    '\\bcodex-code-mode-host\\b',
    '/cua_node/bin/node_repl\\b',
  ].join('|'),
  'iu',
)

type Proc = {
  readonly pid: number
  readonly ppid: number
  readonly etime: string
  readonly args: string
}

function ps_parse(listed: string): readonly Proc[] {
  const procs: Proc[] = []

  for (const row of listed.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/u.exec(row)

    if (match === null) continue

    procs.push({
      pid: Number(match[1]),
      ppid: Number(match[2]),
      etime: match[3]!,
      args: match[4]!,
    })
  }

  return procs
}

// Descendant PIDs of `root_pid` that look like live work started after engine boot.
export function live_child_jobs(
  listed: string,
  root_pid: number,
  started_ms: number,
  now_ms: number,
  grace_ms = engine_boot_grace_ms,
): number[] {
  assert(Number.isInteger(root_pid) && root_pid > 0, 'root pid is a positive integer')
  assert(started_ms <= now_ms && grace_ms >= 0, 'engine started in the past')

  const procs = ps_parse(listed)
  const by_parent = new Map<number, Proc[]>()

  for (const proc of procs) {
    const group = by_parent.get(proc.ppid)
    if (group === undefined) by_parent.set(proc.ppid, [proc])
    else group.push(proc)
  }

  const jobs: number[] = []
  const visited = new Set<number>([root_pid])
  const stack: Proc[] = [...(by_parent.get(root_pid) ?? [])]

  while (stack.length > 0) {
    const proc = stack.pop()!

    if (visited.has(proc.pid)) continue

    visited.add(proc.pid)

    if (internal_helper_pattern.test(proc.args)) continue

    // ps reports etime to the nearest second; with grace_ms === 0 every non-internal child counts.
    const born_ms = now_ms - age_ms(proc.etime)

    if (grace_ms === 0 || born_ms + 1000 >= started_ms + grace_ms) jobs.push(proc.pid)

    for (const child of by_parent.get(proc.pid) ?? []) stack.push(child)
  }

  return jobs
}
