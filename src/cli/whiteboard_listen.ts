import { createWriteStream, existsSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { daemon_gone_ms_default, hearer_idle_ms_default } from '../shared/agent_idle'
import { AssertionError } from '../shared/assert'
import { board_query } from '../shared/board_session'
import { request_line, stream_busy, stream_detached, stream_path } from '../shared/request_stream'
import { type Binding, whiteboard_path, whiteboard_protocol } from '../shared/whiteboard'
import { api_request, board_find } from './board_client'
import { data_directory } from './board_process'
import { help_commands } from './help'
import {
  ear_open,
  voice_early_hear,
  hearer_each,
  hearer_staying,
  transcriber_usable,
  type Ear,
  type Hearer,
} from './listen_ear'
import { owner_unavailable, watch_owner } from './listen_owner'
import { take_inlined, takes_hear } from './listen_take'
import { spool_open, spool_put } from './listen_spool'
import { listen_retry, type StreamResult } from './listen_retry'
import { binding_read } from './whiteboard_file'
import { binding_headers } from './whiteboard_scope'

// An idle socket is healthy too; do not reset backoff for a flapping upgrade alone.
const healthy_open_ms = 5000
const connect_timeout_ms = 5000
const stdout_timeout_ms = 30_000
const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
const fail = (code: string) => {
  process.stderr.write(`${code}\n`)
  return 1
}

const usage = () =>
  fail(
    'usage_error: use whiteboard-listen --binding <file> --jsonl [--session-stdin] ' +
      '[--transcriber <program> [--transcriber-stays]] [--spool <dir>]; ' +
      'read complete lines and cancel the process with SIGTERM.',
  )

export async function listen_main(args: string[]): Promise<number> {
  let values

  try {
    values = parseArgs({
      args,
      options: {
        binding: { type: 'string' },
        'session-stdin': { type: 'boolean' },
        transcriber: { type: 'string' },
        'transcriber-stays': { type: 'boolean' },
        spool: { type: 'string' },
        jsonl: { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    }).values
  } catch {
    return usage()
  }

  if (values.help) {
    console.log(help_commands['whiteboard-listen'])
    return 0
  }

  if (!values.jsonl || !values.binding) return usage()

  let binding: Binding

  try {
    // From the folder the listener runs in, then checked as the absolute path it names.
    binding = binding_read(path.resolve(values.binding))
  } catch (error) {
    if (error instanceof AssertionError) throw error

    return fail('invalid_binding')
  }

  const transcriber = values.transcriber === undefined ? null : path.resolve(values.transcriber)

  if (transcriber !== null && !transcriber_usable(transcriber)) {
    return fail('usage_error: --transcriber names a program this user can run.')
  }

  const stays = values['transcriber-stays'] === true

  if (stays && transcriber === null) {
    return fail('usage_error: --transcriber-stays goes with --transcriber <program>.')
  }

  const hears = transcriber === null ? null : { program: transcriber, stays }
  const spool = values.spool === undefined ? null : path.resolve(values.spool)
  return listen(binding, values['session-stdin'] === true, hears, spool)
}

type Hears = { program: string; stays: boolean } | null

// Where the lines go: this process's stdout, or a spool that whiteboard-next reads.
function output_open(spool: string | null): { write: WriteLine; close: () => void } | string {
  if (spool !== null) {
    let close

    try {
      close = spool_open(spool)
    } catch (error) {
      if (error instanceof AssertionError) throw error

      return 'usage_error: --spool names a private directory this user can write.'
    }

    if (close === null) return 'spool_busy'

    const write: WriteLine = (line, done) => {
      try {
        spool_put(spool, line)
      } catch (error) {
        if (error instanceof AssertionError) throw error

        return done(error as Error)
      }

      done()
    }
    return { write, close }
  }

  // Bun's stdout.write may report success on a closed pipe. Check the descriptor write before
  // granting credit so EPIPE stops delivery instead of silently consuming more requests.
  const stdout = createWriteStream('', { fd: 1, autoClose: false })
  stdout.once('error', () => process.exit(fail('output_failed')))
  return { write: (line, done) => stdout.write(line, done), close: () => stdout.end() }
}

async function listen(
  binding: Binding,
  session_stdin: boolean,
  hears: Hears,
  spool: string | null,
) {
  const controller = new AbortController()
  const stop = () => controller.abort()
  let release

  try {
    release = watch_owner(session_stdin, controller)
  } catch (error) {
    if (error instanceof AssertionError) throw error

    return fail(owner_unavailable)
  }

  const output = output_open(spool)

  if (typeof output === 'string') {
    release()
    return fail(output)
  }

  const { write } = output

  for (const signal of signals) process.once(signal, stop)

  try {
    const { signal } = controller
    const idle_ms = env_ms('TLDRAW_SYNC_HEARER_IDLE_MS', hearer_idle_ms_default, 100, 3_600_000)
    const gone_ms = env_ms('TLDRAW_SYNC_DAEMON_GONE_MS', daemon_gone_ms_default, 100, 86_400_000)
    const open = hears?.stays
      ? (program: string, cancel: AbortSignal) => hearer_staying(program, cancel, idle_ms)
      : hearer_each
    const hearer = hears === null ? null : open(hears.program, signal)
    const dial = () => attempt_stream(binding, signal, write, hearer, hears?.stays === true)
    const result = await listen_retry(signal, dial, undefined, undefined, gone_ms)

    if (signal.reason === owner_unavailable) return fail(owner_unavailable)

    return result === 'stopped' ? 0 : fail(result)
  } finally {
    release()

    for (const signal of signals) process.off(signal, stop)

    output.close()
  }
}

async function attempt_stream(
  binding: Binding,
  signal: AbortSignal,
  write: WriteLine,
  hearer: Hearer | null,
  // A transcriber that stays may be handed voice messages as they are recorded.
  staying = false,
) {
  // A board stopped is waited for, as agents outlive its restarts; one whose data was deleted,
  // as a test's or a recording's is, never answers again.
  if (!existsSync(data_directory())) return 'board_gone'

  // The WebSocket API hides HTTP refusal statuses. Check the existing non-polling binding route
  // on each dial; never send the binding to a different generation or via a redirect.
  const daemon = await board_find(data_directory(), signal)

  if (daemon.kind !== 'running') return 'daemon_absent'

  if (daemon.status.generation !== binding.generation) return 'generation_changed'

  if (daemon.status.protocol !== whiteboard_protocol) return 'upgrade_required'

  const { port } = daemon.status
  const query = board_query(binding.session)
  const headers = binding_headers(binding)
  const reply = await api_request(port, `${whiteboard_path}binding?${query}`, null, headers, signal)

  if (reply.kind !== 'answer' || reply.status >= 500) return 'retry'

  if (
    reply.status !== 200 ||
    reply.body.session !== binding.session ||
    reply.body.owner !== binding.owner
  )
    return 'binding_rejected'

  const url = `ws://127.0.0.1:${port}${stream_path}?${query}&protocol=${whiteboard_protocol}`

  // Bun's WebSocket and Node's both take headers, which the browser's type does not know.
  type HostOptions = { headers: Record<string, string> }
  type HostConstructor = new (url: string, options: HostOptions) => WebSocket
  const HostSocket = WebSocket as unknown as HostConstructor

  if (signal.aborted) return 'stopped'

  const ear = hearer === null ? null : ear_open(binding, port, hearer, signal)

  // Talk while sketching is heard beside the requests, for as long as this socket is open.
  const hearing = new AbortController()
  const stop = () => hearing.abort()
  signal.addEventListener('abort', stop, { once: true })
  const takes = hearer === null ? null : takes_hear(binding, port, hearer, hearing.signal)
  const early =
    hearer === null || !staying ? null : voice_early_hear(binding, port, hearer, hearing.signal)
  const inline: Inline = (line) => take_inlined(line, binding, port, signal)

  try {
    const socket = new HostSocket(url, { headers })
    return await stream_session(socket, binding, signal, write, ear, inline)
  } finally {
    stop()
    signal.removeEventListener('abort', stop)
    await Promise.all([takes, early])
  }
}

// Optional bounded duration override for tests; invalid values fall back to the default.
function env_ms(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]
  if (raw === undefined || !/^\d{1,9}$/.test(raw)) return fallback
  const value = Number(raw)
  return value >= min && value <= max ? value : fallback
}

// Writes into a request's line what the board keeps beside its words: a take's phrases.
type Inline = (line: string) => Promise<string>

function close_reason(code: number): StreamResult {
  if (code === stream_detached) return 'binding_rejected'

  if (code === stream_busy) return 'listener_busy'

  return code === 1002 ? 'invalid_frame' : 'retry'
}

type WriteLine = (line: string, done: (error?: Error | null) => void) => void

// When the line reached this listener, and how long its recording took to turn into words:
// with created_at_ms, what the board, the transcriber and the agent each cost is read off.
function timed(line: string, arrived_at_ms: number, hears: boolean): string {
  const request = JSON.parse(line) as Record<string, unknown>
  const heard_ms = Date.now() - arrived_at_ms
  const heard = hears && request.voice !== undefined ? { heard_ms } : {}
  return `${JSON.stringify({ ...request, arrived_at_ms, ...heard })}\n`
}

// A recording is heard and a take written in before the line goes out. Whatever goes wrong
// in either, the request itself goes out as it came.
async function line_filled(line: string, ear: Ear | null, inline: Inline | null) {
  const heard = ear === null ? line : await ear(line).catch(() => line)
  return inline === null ? heard : inline(heard).catch(() => heard)
}

// One transport credit per completed stdout write. Never start a second write (even after a
// disconnect) until the previous line has finished. Only the HTTP ack advances request state.
export function stream_session(
  socket: WebSocket,
  binding: Binding,
  signal: AbortSignal,
  write: WriteLine,
  ear: Ear | null = null,
  inline: Inline | null = null,
): Promise<StreamResult> {
  return new Promise((resolve) => {
    let closed: StreamResult | null = null
    let writing = false
    let delivered = false
    let opened_ms: number | undefined
    const finish = (result: StreamResult) => {
      if (closed === null || closed === 'retry' || result === 'output_failed') closed = result

      if (socket.readyState < WebSocket.CLOSING) socket.close()

      if (!writing || closed !== 'retry') {
        clearTimeout(timer)
        signal.removeEventListener('abort', stop)
        const stable = opened_ms !== undefined && performance.now() - opened_ms >= healthy_open_ms
        resolve(closed === 'retry' && (delivered || stable) ? 'retry_after_healthy' : closed)
      }
    }
    const stop = () => {
      closed = 'stopped'
      clearTimeout(timer)
      timer = setTimeout(() => finish('stopped'), 500)
      socket.close()
    }
    let timer = setTimeout(() => finish('retry'), connect_timeout_ms)
    signal.addEventListener('abort', stop, { once: true })
    socket.onopen = () => {
      if (closed !== null) return

      opened_ms = performance.now()
      clearTimeout(timer)
    }
    socket.onerror = () => finish('retry')
    socket.onclose = ({ code }) => finish(close_reason(code))
    socket.onmessage = ({ data }) => {
      if (closed !== null) return

      const line = request_line(data, binding)

      if (writing || line === null) return finish('invalid_frame')

      writing = true
      const arrived_at_ms = Date.now()
      const emit = (heard: string) => {
        timer = setTimeout(() => finish('output_failed'), stdout_timeout_ms)
        write(timed(heard, arrived_at_ms, ear !== null), (error) => {
          clearTimeout(timer)
          writing = false

          if (error) return finish('output_failed')

          delivered = true

          if (closed !== null) return finish(closed)

          if (socket.readyState === WebSocket.OPEN) socket.send('next')
        })
      }

      void line_filled(line, ear, inline).then(emit)
    }
  })
}
