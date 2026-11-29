import { dlopen } from 'bun:ffi'
import { fstatSync, readFileSync } from 'node:fs'

// One local kernel sample per second per listener, independent of events, uptime and dials.
const parent_check_ms = 1000
const spawning_parent = process.ppid
export const owner_unavailable = 'session_owner_unavailable'

function parent_probe() {

  // Bun 1.3.5 snapshots process.ppid. Compare the live relationship, not kill(pid, 0): a
  // recycled PID could be alive but it cannot become our parent just by recycling the number.
  if (process.platform === 'darwin') {
    const libc = dlopen('/usr/lib/libSystem.B.dylib', { getppid: { args: [], returns: 'i32' } })
    return { read: libc.symbols.getppid, close: () => libc.close() }
  }

  if (process.platform !== 'linux') throw Error(owner_unavailable)

  return {
    read: () => {

      // The command name in parentheses may contain spaces or even a closing parenthesis.
      const stat = readFileSync('/proc/self/stat', 'utf8')
      const match = /^ \S (\d+) /.exec(stat.slice(stat.lastIndexOf(')') + 1))

      if (!match) throw Error(owner_unavailable)

      return Number(match[1])
    },
    close: () => {},
  }
}

function watch_pipe(controller: AbortController) {
  const fd = fstatSync(0)

  if (!fd.isFIFO() && !fd.isSocket()) throw Error(owner_unavailable)

  const pipe = process.stdin
  const stop = () => controller.abort()
  const invalid = () => controller.abort(owner_unavailable)
  pipe.once('end', stop)
  pipe.once('error', invalid)
  pipe.once('data', invalid)
  pipe.resume()

  return () => {
    pipe.pause()
    pipe.off('end', stop)
    pipe.off('error', invalid)
    pipe.off('data', invalid)
  }
}

export function watch_owner(session_stdin: boolean, controller: AbortController) {
  if (session_stdin) return watch_pipe(controller)

  const probe = parent_probe()
  const check = () => {
    try {
      if (spawning_parent <= 1 || probe.read() !== spawning_parent) controller.abort()
    } catch {
      controller.abort(owner_unavailable)
    }
  }

  // Refuse an already orphaned launch before dialing. Behind a subreaper the original parent
  // can be unobservable even at startup; use the session pipe rather than guessing ownership.
  check()
  const timer = setInterval(check, parent_check_ms)

  return () => {
    clearInterval(timer)
    probe.close()
  }
}
