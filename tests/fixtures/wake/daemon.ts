// Parent IPC controls time, never transport. Real mode uses the production server entry point.
import path from 'node:path'
import { port_any } from '../../../src/cli/board_process'
import { BoardWake } from '../../../src/server/board_wake'
import { BoardRegistry } from '../../../src/server/board_registry'
import { disk_open, session_storage } from '../../../src/server/storage'
import { machine_key } from '../../../src/server/whiteboard_keys'
import { server_start, static_files_load } from '../../../src/server/http'
import { pairing_create } from '../../../src/server/pairing'
import { server_run } from '../../../src/server/server_run'
import { server_state_claim, server_state_release } from '../../../src/server/server_state'
import { time_real, type TimerHandle } from '../../../src/shared/time'

const root = process.argv[2]!

if (!process.send || process.env.HOME !== root) throw Error('fixture only')

const report = (value: object) => process.send!(value)

if (process.argv[3] === 'real') {
  const result = await server_run({
    port: await port_any(),
    data_directory: root,
    static_directory: path.join(root, 'static'),
  })

  if (result.kind !== 'serving') throw Error(result.kind)

  report({ ready: result.port })
} else {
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

  if (process.argv[3] === 'crash-after-intent') {
    const write = disk.write_atomic
    disk.write_atomic = (file, bytes) => {
      write(file, bytes)

      if (file === 'wake.registry' && Buffer.from(bytes).includes(Buffer.from('"attempt":"'))) {
        process.exit(42)
      }
    }
  }

  const registry = BoardRegistry.open({
    disk,
    ...session_storage(root),
    time: time_real,
    id_create: () => crypto.randomUUID().replaceAll('-', '').slice(0, 16),
  })
  const key = machine_key(disk)
  const on_fatal = (error: Error) => {
    console.error(error)
    process.exit(1)
  }
  const wake = new BoardWake({ disk, registry, key, time, on_fatal })
  wake.recover()
  const server = await server_start({
    wake,
    registry,
    machine_key: key,
    port: 0,
    hostname: '127.0.0.1',
    on_fatal,
    static_files: static_files_load(path.join(root, 'static')),
    pairing: pairing_create('localhost', 5173),
  })

  if (server_state_claim(root, { pid: process.pid, port: server.port! }).kind !== 'claimed') {
    throw Error('fixture directory already in use')
  }

  report({ ready: server.port })
  process.on('message', async (command) => {
    if (command === 'stop') {
      await wake.close()
      await server.stop(true)
      registry.close()
      server_state_release(root)
      process.exit(0)
    }

    if (command === 'race') {
      const ready = [...timers.values()]

      if (ready.length !== 2) throw Error('expected two ready wake slots')

      timers.clear()
      await Promise.all(ready.map((dispatch) => dispatch()))
      report({ timers: timers.size })
      return
    }

    if (command !== 'step') throw Error('unknown fixture command')

    const next = timers.entries().next().value

    if (next) {
      timers.delete(next[0])
      await next[1]()
    }

    report({ timers: timers.size })
  })
}
