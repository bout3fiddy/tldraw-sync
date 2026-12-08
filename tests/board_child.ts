// The board process each browser journey owns: started on a port of its own, and stopped, with
// the browser contexts it opened closed. All of it is bounded, and teardown is timed so a slow
// step is visible in the output.
//
// A child that has already exited, by its own code or by a signal, never emits `exit` again:
// Node sets `exitCode` for a normal exit and `signalCode` for a signalled one, and only one of
// them is ever set. Waiting for `exit` after either would wait forever.

import type { BrowserContext } from '@playwright/test'
import type { ChildProcess } from 'node:child_process'
import net from 'node:net'
import { https_port_offset } from '../src/server/own_https'

// How long the board gets to leave after SIGTERM, then after SIGKILL.
export const child_term_wait_ms = 5_000
export const child_kill_wait_ms = 5_000

export type ChildStop = {
  outcome: 'already_exited' | 'terminated' | 'killed'
  elapsed_ms: number
}

export function child_exited(child: ChildProcess): boolean {
  return child.exitCode !== null || child.signalCode !== null
}

// Resolves true when the child exits within `wait_ms`, false otherwise. Never leaves a timer.
function child_exit_wait(child: ChildProcess, wait_ms: number): Promise<boolean> {
  if (child_exited(child)) return Promise.resolve(true)

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.off('exit', on_exit)
      resolve(child_exited(child))
    }, wait_ms)
    const on_exit = () => {
      clearTimeout(timer)
      resolve(true)
    }
    child.once('exit', on_exit)
  })
}

const child_ready_wait_ms = 20_000
const ports_tried_max = 3

// A board's https port sits a fixed step above its own, and must fit sixteen bits: a board
// given a port within that step of the top does not start. The system hands out free ports in
// turn from the top of its range, where every test board then failed to start, so a port is
// chosen here from the range below that step, and taken only once it is seen to be free.
const port_lowest = 49152
const port_highest = 65535 - https_port_offset
const port_tries_max = 64

async function port_open(port: number): Promise<boolean> {
  const probe = net.createServer()
  const opened = await new Promise<boolean>((resolve) => {
    probe.once('error', () => resolve(false))
    probe.listen(port, '0.0.0.0', () => resolve(true))
  })

  if (opened) await new Promise<void>((resolve) => probe.close(() => resolve()))

  return opened
}

export async function port_free(): Promise<number> {
  for (let tries = 0; tries < port_tries_max; tries += 1) {
    const port = port_lowest + Math.floor(Math.random() * (port_highest - port_lowest + 1))

    if (await port_open(port)) return port
  }

  throw new Error('no free port leaves room for its https port')
}

// Waits until the child answers at `url`: false when it leaves instead. One that does neither
// in time is stopped, so that nothing is left behind a start that failed.
export async function child_ready(child: ChildProcess, url: string): Promise<boolean> {
  const deadline_ms = Date.now() + child_ready_wait_ms

  while (Date.now() < deadline_ms) {
    if (child_exited(child)) return false

    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(1_000) })).ok) return true
    } catch {
      // Not listening yet.
    }

    await new Promise((resolve) => setTimeout(resolve, 100))
  }

  await child_stop(child)
  throw new Error(`the board process ${child.pid} did not answer at ${url}`)
}

// Starts a child on a port found free, and waits until it answers at `path`. Anything on the
// machine may take the port between the two, and the child then leaves: another is picked.
export async function child_start(start: (port: number) => ChildProcess, path: string) {
  let last: ChildProcess | null = null

  for (let tries = 0; tries < ports_tried_max; tries += 1) {
    const port = await port_free()
    const child = start(port)

    if (await child_ready(child, `http://127.0.0.1:${port}${path}`)) return { child, port }

    last = child
  }

  const left = last?.signalCode ?? last?.exitCode
  throw new Error(`the board process left ${ports_tried_max} times, the last with ${left}`)
}

// Stops an owned child: SIGTERM, then SIGKILL, each waited for a bounded time. Throws only if
// the child outlives SIGKILL, which would leave a process behind.
export async function child_stop(
  child: ChildProcess,
  term_wait_ms = child_term_wait_ms,
  kill_wait_ms = child_kill_wait_ms,
): Promise<ChildStop> {
  const started_ms = Date.now()

  if (child_exited(child)) return { outcome: 'already_exited', elapsed_ms: 0 }

  child.kill('SIGTERM')

  if (await child_exit_wait(child, term_wait_ms)) {
    return { outcome: 'terminated', elapsed_ms: Date.now() - started_ms }
  }

  child.kill('SIGKILL')

  if (await child_exit_wait(child, kill_wait_ms)) {
    return { outcome: 'killed', elapsed_ms: Date.now() - started_ms }
  }

  throw new Error(`the board process ${child.pid} outlived SIGKILL`)
}

// Closes every context, even when one fails, and reports how long each took.
export async function contexts_close(contexts: readonly BrowserContext[]): Promise<number[]> {
  const elapsed_ms: number[] = []
  const errors: unknown[] = []

  for (const context of contexts) {
    const started_ms = Date.now()

    try {
      await context.close()
    } catch (error) {
      errors.push(error)
    }

    elapsed_ms.push(Date.now() - started_ms)
  }

  if (errors.length > 0) throw errors[0]

  return elapsed_ms
}
