import { parseArgs } from 'node:util'
import { AssertionError, assert } from '../shared/assert'
import { board_query } from '../shared/board_session'
import { request_line, stream_busy, stream_detached, stream_path } from '../shared/request_stream'
import { type Binding, whiteboard_path, whiteboard_protocol } from '../shared/whiteboard'
import { api_request, board_find } from './board_client'
import { data_directory } from './board_process'
import { help_commands } from './help'
import { listen_retry, type StreamResult } from './listen_retry'
import { binding_read } from './whiteboard_file'
import { binding_headers } from './whiteboard_scope'

// An idle socket is healthy too; do not reset backoff for a flapping upgrade alone.
const healthy_open_ms = 5000
const connect_timeout_ms = 5000
const stdout_timeout_ms = 30_000
const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const
const fail = (code: string, exit = 1) => {
  process.stderr.write(`${code}\n`)
  return exit
}

export async function listen_main(args: string[]): Promise<number> {
  let values

  try {
    values = parseArgs({
      args,
      options: {
        binding: { type: 'string' },
        jsonl: { type: 'boolean' },
        once: { type: 'boolean' },
        'timeout-ms': { type: 'string' },
        help: { type: 'boolean', short: 'h' },
      },
    }).values
  } catch {
    return fail('usage_error')
  }

  if (values.help) {
    console.log(help_commands['whiteboard-listen'])
    return 0
  }

  if (!values.jsonl || !values.binding) return fail('usage_error')

  // --once alone waits on a healthy connection for exactly one event. A deadline needs --once.
  const once = values.once === true
  const timeout = values['timeout-ms']
  let timeout_ms: number | null = null

  if (timeout !== undefined) {
    timeout_ms = Number(timeout)

    if (!once || !/^[1-9][0-9]{0,4}$/.test(timeout) || timeout_ms > 60000) {
      return fail('usage_error')
    }
  }

  let binding: Binding

  try {
    binding = binding_read(values.binding)
  } catch (error) {
    if (error instanceof AssertionError) throw error

    return fail('invalid_binding')
  }

  return listen(binding, once, timeout_ms)
}

async function listen(binding: Binding, once: boolean, timeout_ms: number | null) {
  assert(once || timeout_ms === null, 'only a single listen has a deadline')
  assert(timeout_ms === null || (timeout_ms >= 1 && timeout_ms <= 60000), 'a deadline is bounded')
  const controller = new AbortController()
  const deadline =
    timeout_ms === null ? null : setTimeout(() => controller.abort('deadline'), timeout_ms)
  const stopped = () => (controller.signal.reason === 'deadline' ? fail('listen_timeout', 2) : 0)
  const stop = () => controller.abort()
  const output_error = () => process.exit(fail('output_failed'))
  process.stdout.on('error', output_error)

  for (const signal of signals) process.once(signal, stop)

  try {
    const { signal } = controller
    const result = await listen_retry(once, signal, () => attempt_stream(binding, signal, once))

    if (result === 'stopped') return stopped()

    if (result === 'one_event') {
      assert(once, 'only a single listen ends after one event')
      return 0
    }

    return fail(result, result === 'listener_unavailable' ? 2 : 1)
  } finally {
    if (deadline !== null) clearTimeout(deadline)

    for (const signal of signals) process.off(signal, stop)

    process.stdout.off('error', output_error)
  }
}

async function attempt_stream(binding: Binding, signal: AbortSignal, once: boolean) {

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

  return stream_session(new HostSocket(url, { headers }), binding, signal, undefined, once)
}

function close_reason(code: number): StreamResult {
  if (code === stream_detached) return 'binding_rejected'

  if (code === stream_busy) return 'listener_busy'

  return code === 1002 ? 'invalid_frame' : 'retry'
}

function stdout_write(line: string, done: (error?: Error | null) => void): void {
  process.stdout.write(line, done)
}

// One transport credit per completed stdout write. Never start a second write (even after a
// disconnect) until the previous line has finished. Only the HTTP ack advances request state.
export function stream_session(
  socket: WebSocket,
  binding: Binding,
  signal: AbortSignal,
  write = stdout_write,
  once = false,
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
      timer = setTimeout(() => finish('output_failed'), stdout_timeout_ms)
      write(line, (error) => {
        clearTimeout(timer)
        writing = false

        if (error) return finish('output_failed')

        delivered = true

        if (once && (closed === null || closed === 'retry')) {
          closed = 'one_event'
          return finish(closed)
        }

        if (closed !== null) return finish(closed)

        if (socket.readyState === WebSocket.OPEN) socket.send('next')
      })
    }
  })
}
