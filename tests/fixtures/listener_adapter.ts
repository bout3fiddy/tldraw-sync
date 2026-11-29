import { stream_frame_bytes_max } from '../../src/shared/request_stream'

// A test host that wakes on child exit. Only preserve a newline-terminated frame and never ACK.
const cli = Bun.spawn([process.execPath, ...process.argv.slice(2)], {
  stdin: 'ignore',
  stdout: 'pipe',
  stderr: 'inherit',
})
const record = Buffer.alloc(stream_frame_bytes_max + 1)
let used = 0
let stopping = false
const stop = () => {
  stopping = true
  cli.kill('SIGTERM')
}
process.once('SIGTERM', stop)

try {
  for await (const chunk of cli.stdout) {
    if (stopping) continue

    const end = chunk.indexOf(10)
    const bytes = end === -1 ? chunk : chunk.subarray(0, end + 1)
    record.set(bytes, used)
    used += bytes.length

    if (end === -1) continue

    await Bun.write(Bun.stdout, record.subarray(0, used))
    stop()
  }
} finally {
  if (!stopping && cli.exitCode === null) stop()

  await cli.exited
}

process.exit(cli.exitCode ?? 1)
