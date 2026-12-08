// The claim a board makes on its data directory, which keeps a second board off it.

import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { server_state_claim, server_state_read, server_state_release } from './server_state'

// In Docker every board is process 1, so a board killed there leaves a claim naming the next
// board's own number. It used to be taken for a live holder and fail an assertion, so a
// container that restarted after a crash crashed again, for ever.
test('a claim left under this process number is stale, and a live holder keeps its own', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'board-claim-'))
  const file = path.join(directory, 'server.json')

  try {
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, port: 7357 }))
    expect(server_state_claim(directory, { pid: process.pid, port: 7358 })).toEqual({
      kind: 'claimed',
    })
    expect(server_state_read(directory)).toEqual({ pid: process.pid, port: 7358 })
    server_state_release(directory)
    expect(fs.existsSync(file)).toBe(false)

    fs.writeFileSync(file, JSON.stringify({ pid: process.ppid, port: 7357 }))
    expect(server_state_claim(directory, { pid: process.pid, port: 7358 })).toEqual({
      kind: 'held',
      state: { pid: process.ppid, port: 7357 },
    })
  } finally {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
