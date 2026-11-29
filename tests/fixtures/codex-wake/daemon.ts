// An offline daemon entry point, never imported by serve. Only its parent test can step the
// scheduler via inherited IPC. HTTP, registry, board persistence and terminal ACKs are real.
import fs from 'node:fs'
import path from 'node:path'
import { BoardWake } from '../../../src/server/board_wake'
import { CodexWakeTransport, type CodexWakeResult } from '../../../src/server/codex_wake'
import { BoardRegistry } from '../../../src/server/board_registry'
import { disk_open, session_storage } from '../../../src/server/storage'
import { machine_key } from '../../../src/server/whiteboard_keys'
import { server_start } from '../../../src/server/http'
import { pairing_create } from '../../../src/server/pairing'
import { server_state_claim, server_state_release } from '../../../src/server/server_state'
import { time_real, type TimerHandle } from '../../../src/shared/time'

const root = process.argv[2]!
const mode = process.argv[3]

if (!process.send || !path.basename(root).startsWith('wake-test-')) throw Error('fixture only')

const report = (value: object) => process.send!(value)
const executable = path.join(root, 'offline-client')
const source = fs.readFileSync(new URL('./client.mjs', import.meta.url), 'utf8')
fs.writeFileSync(executable, `#!${process.execPath}\n${source}`, { mode: 0o700 })
let calls = 0
let aborted = false
let release: (() => void) | undefined
class Receiver extends CodexWakeTransport {
  protected override isolated_client() {
    return executable
  }

  override async send(words: string, signal: AbortSignal): Promise<CodexWakeResult> {
    calls++

    if (words === 'late') {
      signal.addEventListener(
        'abort',
        () => {
          aborted = true
        },
        { once: true },
      )
      report({ held: true })
      await new Promise<void>((resolve) => {
        release = resolve
      })
      return { kind: 'completed', reply: 'late result' }
    }

    if (words === 'retry') return { kind: 'not_started', reason: 'spawn' }

    return super.send(words, signal, 3000)
  }
}
class OfflineWake extends BoardWake {
  override readonly receiver = 'simulated_receiver'
  protected override transport(thread: string) {
    return new Receiver(thread)
  }
}

const timers = new Map<TimerHandle, () => void>()
const time = {
  ...time_real,
  timeout_set(callback: () => void) {
    const handle = {} as TimerHandle
    timers.set(handle, callback)
    return handle
  },
  timeout_clear(handle: TimerHandle) {
    timers.delete(handle)
  },
}
const disk = disk_open(root)
const registry = BoardRegistry.open({
  disk,
  ...session_storage(root),
  time: time_real,
  id_create: () => crypto.randomUUID().replaceAll('-', '').slice(0, 16),
})
const key = machine_key(disk)
const on_fatal = () => process.exit(1)
const Wake = mode === 'production' ? BoardWake : OfflineWake
const wake = new Wake({ disk, registry, key, time, on_fatal })
wake.recover()
const server = server_start({
  wake,
  registry,
  machine_key: key,
  port: 0,
  hostname: '127.0.0.1',
  on_fatal,
  static_files: new Map([['/index.html', path.join(root, 'index.html')]]),
  pairing: pairing_create('localhost', 5173),
})

if (server_state_claim(root, { pid: process.pid, port: server.port! }).kind !== 'claimed') {
  throw Error('fixture directory already in use')
}

report({ ready: server.port })
process.on('message', async (command) => {
  if (command === 'stop') {
    const closing = wake.close()
    release?.()
    await closing
    await server.stop(true)
    registry.close()
    server_state_release(root)
    process.exit(0)
  }

  if (command === 'release') {
    release?.()
    return
  }

  if (command !== 'step') throw Error('unknown fixture command')

  const next = timers.entries().next().value

  if (next) {
    timers.delete(next[0])
    await next[1]()
  }

  report({ calls, timers: timers.size, aborted })
})
