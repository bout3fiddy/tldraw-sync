import { createWriteStream } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { AssertionError } from '../shared/assert'
import { board_query } from '../shared/board_session'
import { request_line, stream_busy, stream_detached, stream_path } from '../shared/request_stream'
import { type Binding, whiteboard_path, whiteboard_protocol } from '../shared/whiteboard'
import { api_request, board_find } from './board_client'
import { data_directory } from './board_process'
import { help_commands } from './help'
import {
  ear_open,
  hearer_each,
  hearer_staying,
  transcriber_usable,
  type Ear,
  type Hearer,
} from './listen_ear'
import { owner_unavailable, watch_owner } from './listen_owner'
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
      '[--transcriber <program> [--transcriber-stays]]; ' +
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
    binding = binding_read(values.binding)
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
  return listen(binding, values['session-stdin'] === true, hears)
}

type Hears = { program: string; stays: boolean } | null

async function listen(binding: Binding, session_stdin: boolean, hears: Hears) {
  const controller = new AbortController()
  const stop = () => controller.abort()
  let release

  try {
    release = watch_owner(session_stdin, controller)
  } catch (error) {
    if (error instanceof AssertionError) throw error

    return fail(owner_unavailable)
  }

  // Bun's stdout.write may report success on a closed pipe. Check the descriptor write before
  // granting credit so EPIPE stops delivery instead of silently consuming more requests.
  const stdout = createWriteStream('', { fd: 1, autoClose: false })
  stdout.once('error', () => process.exit(fail('output_failed')))
  const write: WriteLine = (line, done) => stdout.write(line, done)

  for (const signal of signals) process.once(signal, stop)

  try {
    const { signal } = controller
    const open = hears?.stays ? hearer_staying : hearer_each
    const hearer = hears === null ? null : open(hears.program, signal)
    const dial = () => attempt_stream(binding, signal, write, hearer)
    const result = await listen_retry(signal, dial)

    if (signal.reason === owner_unavailable) return fail(owner_unavailable)

    return result === 'stopped' ? 0 : fail(result)
  } finally {
    release()

    for (const signal of signals) process.off(signal, stop)

    stdout.end()
  }
}

async function attempt_stream(
  binding: Binding,
  signal: AbortSignal,
  write: WriteLine,
  hearer: Hearer | null,
) {
  // The WebSocket API hides HTTP refusal statuses. Check the existing non-polling binding route
  // on each dial; never send the binding to a different generation or via a redirect.
  const daemon = await board_find(data_directory(), signal)

  if (daemon.kind !== 'running') return 'retry'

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

  // This Bun CLI uses Bun's header-capable constructor, not the browser DOM overload.
  type HostConstructor = new (url: string, options: Bun.WebSocketOptions) => WebSocket
  const HostSocket = WebSocket as unknown as HostConstructor

  if (signal.aborted) return 'stopped'

  const ear = hearer === null ? null : ear_open(binding, port, hearer, signal)
  return stream_session(new HostSocket(url, { headers }), binding, signal, write, ear)
}

function close_reason(code: number): StreamResult {
  if (code === stream_detached) return 'binding_rejected'

  if (code === stream_busy) return 'listener_busy'

  return code === 1002 ? 'invalid_frame' : 'retry'
}

type WriteLine = (line: string, done: (error?: Error | null) => void) => void

// One transport credit per completed stdout write. Never start a second write (even after a
// disconnect) until the previous line has finished. Only the HTTP ack advances request state.
export function stream_session(
  socket: WebSocket,
  binding: Binding,
  signal: AbortSignal,
  write: WriteLine,
  ear: Ear | null = null,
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
      const emit = (heard: string) => {
        timer = setTimeout(() => finish('output_failed'), stdout_timeout_ms)
        write(heard, (error) => {
          clearTimeout(timer)
          writing = false

          if (error) return finish('output_failed')

          delivered = true

          if (closed !== null) return finish(closed)

          if (socket.readyState === WebSocket.OPEN) socket.send('next')
        })
      }

      // A recording is heard first. Whatever goes wrong there, the request itself goes out.
      if (ear === null) emit(line)
      else void ear(line).then(emit, () => emit(line))
    }
  })
}
