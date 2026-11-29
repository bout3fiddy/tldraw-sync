import { isAbsolute } from 'node:path'
import { assert } from '../shared/assert'
import {
  reply_size_bytes_max,
  reply_text_valid,
  request_size_bytes_max,
} from '../shared/whiteboard'

// One private registration owns one transport. The daemon must authorize the board, record the
// attempt durably BEFORE send, and supply only the authorized words (never binding credentials).
// No provider API, board access, logging or retries here. Only the daemon commits a terminal reply.
// A crash without a result, or any `uncertain` result, is NOT permission to send again. A cleanup
// fault quarantines the transport: require operator reconciliation, not a fresh transport.
export type CodexWakeResult =
  | { kind: 'completed'; reply: string }
  | {
      kind: 'not_started'
      reason: 'input' | 'busy' | 'cancelled' | 'isolation' | 'spawn' | 'cleanup'
    }
  | { kind: 'uncertain'; reason: 'cancelled' | 'timeout' | 'output' | 'exit' | 'cleanup' }

type Uncertain = Extract<CodexWakeResult, { kind: 'uncertain' }>
type Client = Pick<Bun.Subprocess<'ignore', 'pipe', 'ignore'>, 'pid' | 'stdout' | 'exited' | 'kill'>
const cleanup_grace_ms = 1000

const uuid = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i
const timeout_ms_max = 120_000

// Four JSONL records, including escaping and metadata around the board-sized reply.
const stdout_bytes_max = 8 * request_size_bytes_max

assert(6 * reply_size_bytes_max + 1024 <= stdout_bytes_max, 'an escaped reply fits its envelope')
assert(stdout_bytes_max <= 256 * 1024, 'per active registration, stdout fits a quarter MiB')

const valid_thread = (value: unknown): value is string =>
  typeof value === 'string' && value.length === 36 && uuid.test(value)

const valid_prompt = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.length <= request_size_bytes_max &&
  value.trim().length > 0 &&
  Buffer.byteLength(value) <= request_size_bytes_max

export class CodexWakeTransport {
  readonly #thread_id: string
  #busy = false
  #quarantined = false

  constructor(thread_id: string) {
    this.#thread_id = thread_id
  }

  // Trusted code seam, not a registration setting, PATH search, env switch or version probe.
  // Codex 0.167.0: exec resume accepts UUID and stdin but has no verified text-only mode.
  // Read-only still runs commands; approval policy is not a ban on tools, hooks or MCP servers.
  // Do not return a real client until isolation is enforced BEFORE resume independently of thread
  // contents, preserves operator restrictions and cannot start processes outside our group.
  protected isolated_client(): string | null {
    return null
  }

  async send(
    prompt: string,
    signal: AbortSignal,
    timeout_ms = timeout_ms_max,
  ): Promise<CodexWakeResult> {
    if (
      !valid_thread(this.#thread_id) ||
      !Number.isSafeInteger(timeout_ms) ||
      timeout_ms < 1 ||
      timeout_ms > timeout_ms_max ||
      !valid_prompt(prompt)
    )
      return { kind: 'not_started', reason: 'input' }

    if (signal.aborted) return { kind: 'not_started', reason: 'cancelled' }

    if (this.#quarantined) return { kind: 'not_started', reason: 'cleanup' }

    if (this.#busy) return { kind: 'not_started', reason: 'busy' }

    const executable = this.isolated_client()

    if (!executable || process.platform === 'win32')
      return { kind: 'not_started', reason: 'isolation' }

    assert(isAbsolute(executable), 'the isolated executable never comes from PATH')
    this.#busy = true

    try {
      const thread_id = this.#thread_id.toLowerCase()
      const args = [executable, 'exec', 'resume', '--json', thread_id, '-']
      const stdin = Buffer.from(prompt)
      assert(stdin.length <= request_size_bytes_max, 'encoded handoff fits one request')
      let child

      try {
        child = Bun.spawn(args, {
          cwd: '/',
          env: {},
          stdin,
          stdout: 'pipe',
          stderr: 'ignore',
          detached: true,
          lazy: true,
          maxBuffer: stdout_bytes_max + 1,
          killSignal: 'SIGKILL',
        })
      } catch (error) {

        // Only an OS refusal to exec is known not to have dispatched a turn.
        const code = (error as NodeJS.ErrnoException).code

        if (code === 'ENOENT' || code === 'EACCES' || code === 'ENOEXEC') {
          return { kind: 'not_started', reason: 'spawn' }
        }

        return { kind: 'uncertain', reason: 'exit' }
      }

      const result = await collect(child, thread_id, signal, timeout_ms)
      this.#quarantined = result.kind === 'uncertain' && result.reason === 'cleanup'
      return result
    } finally {
      assert(this.#busy, 'the attempt owns the registration until all child I/O finishes')
      this.#busy = false
    }
  }
}

// A wrapper can exit before its pipe-holding helper. Kill the dedicated process group on leader
// exit as well as cancellation; reap the leader and drain/close stdout before releasing the slot.
function stop_group(child: Client, reaped: boolean): boolean {
  const pid = child.pid
  assert(Number.isSafeInteger(pid) && pid > 1, 'signal only an owned child process group')

  assert(pid !== process.pid, 'never target the daemon group leader')

  try {
    return process.kill(-pid, 'SIGKILL')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return true

    if (!reaped) {
      try {
        child.kill('SIGKILL')
      } catch {
        // Group cleanup has already failed. The grace deadline bounds the remaining wait.
      }
    }

    return false
  }
}

async function collect(
  child: Client,
  thread_id: string,
  signal: AbortSignal,
  timeout_ms: number,
): Promise<CodexWakeResult> {
  const stream = child.stdout
  assert(!stream.locked, 'the transport exclusively consumes private stdout')
  const reader = stream.getReader()
  let expire!: () => void
  const abandoned = new Promise<null>((resolve) => {
    expire = () => resolve(null)
  })
  let grace: ReturnType<typeof setTimeout> | undefined
  let reaped = false
  let failure: Uncertain['reason'] | undefined
  const stop = (reason: Uncertain['reason']) => {
    if (grace) return

    failure ??= reason
    grace = setTimeout(expire, cleanup_grace_ms)

    if (!reaped && !stop_group(child, reaped)) failure = 'cleanup'
  }
  const cancel = () => stop('cancelled')
  const timer = setTimeout(() => stop('timeout'), timeout_ms)
  signal.addEventListener('abort', cancel, { once: true })

  try {
    if (signal.aborted) cancel()

    const exited = child.exited.finally(() => {
      reaped = true

      if (!stop_group(child, reaped)) {
        failure = 'cleanup'
        stop('cleanup')
      }
    })
    const output = read_output(reader, () => stop('output'))
    const drained = await Promise.race([Promise.all([exited, output]), abandoned])

    if (!drained) {

      // Never queue behind a child the OS would not release or reuse its registration.
      void reader.cancel().catch(() => undefined)
      return { kind: 'uncertain', reason: 'cleanup' }
    }

    const [status, bytes] = drained

    assert(reaped, 'child exit precedes dispatch classification')

    if (failure) return { kind: 'uncertain', reason: failure }

    if (status !== 0) return { kind: 'uncertain', reason: 'exit' }

    const reply = final_reply(bytes, thread_id)
    return reply === null ? { kind: 'uncertain', reason: 'output' } : { kind: 'completed', reply }
  } finally {
    clearTimeout(grace)
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
  }
}

async function read_output(reader: ReadableStreamDefaultReader<Uint8Array>, stop: () => void) {
  const bytes = new Uint8Array(stdout_bytes_max)
  let used = 0

  try {
    for (;;) {
      const chunk = await reader.read().catch(() => null)

      if (!chunk) {
        stop()
        break
      }

      if (chunk.done) break

      const value = chunk.value

      if (!value.length || value.length > bytes.length - used) {
        stop()

        // Already uncertain; group cleanup does not depend on a successful pipe cancellation.
        await reader.cancel().catch(() => undefined)
        break
      }

      bytes.set(value, used)
      used += value.length
    }
  } finally {
    reader.releaseLock()
  }

  assert(used <= bytes.length, 'stdout exposes only bytes within its allocation')
  return bytes.subarray(0, used)
}

// Recognize only a single successful text turn from the exact registered thread. This is reply
// validation, NOT a sandbox: rejecting a tool event after execution cannot undo a side effect.
function final_reply(bytes: Uint8Array, thread_id: string): string | null {
  assert(bytes.length <= stdout_bytes_max, 'never decode an unbounded event stream')

  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    const lines = text.trimEnd().split('\n', 5)

    if (lines.length !== 4) return null

    const [thread, turn, message, end] = lines.map((line) => JSON.parse(line))

    if (
      thread?.type !== 'thread.started' ||
      thread.thread_id !== thread_id ||
      turn?.type !== 'turn.started' ||
      message?.type !== 'item.completed' ||
      message.item?.type !== 'agent_message' ||
      end?.type !== 'turn.completed'
    )
      return null

    const { phase, text: reply } = message.item

    if (phase !== undefined && phase !== 'final_answer') return null

    return reply_text_valid(reply) ? reply : null
  } catch (error) {
    if (error instanceof SyntaxError || error instanceof TypeError) return null

    throw error
  }
}
