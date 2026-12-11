import { expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { hearer_staying } from './listen_ear'
import { listen_retry, type StreamResult } from './listen_retry'

test('hearer_staying starts lazily, reuses while warm, sheds when idle, and restarts', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ear-shed-'))
  const starts = path.join(dir, 'starts')
  const script = path.join(dir, 'hear.sh')
  const audio = path.join(dir, 'clip.webm')
  fs.writeFileSync(audio, 'bytes')
  fs.writeFileSync(
    script,
    [
      '#!/bin/sh',
      `echo started >> ${starts}`,
      'count=0',
      'while read -r file; do',
      '  count=$((count + 1))',
      '  echo "heard $count"',
      'done',
    ].join('\n'),
    { mode: 0o755 },
  )
  const controller = new AbortController()

  try {
    const hear = hearer_staying(script, controller.signal, 150)
    await Bun.sleep(80)
    expect(fs.existsSync(starts)).toBe(false)

    expect(await hear(audio)).toBe('heard 1')
    expect(await hear(audio)).toBe('heard 2')
    expect(fs.readFileSync(starts, 'utf8')).toBe('started\n')

    // Quiet longer than idle_ms sheds the child; the next recording starts a fresh one.
    await Bun.sleep(250)
    expect(await hear(audio)).toBe('heard 1')
    expect(fs.readFileSync(starts, 'utf8')).toBe('started\nstarted\n')
  } finally {
    controller.abort()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a slow-exiting shed transcriber does not cancel a newly started recording', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ear-race-'))
  const script = path.join(dir, 'hear.sh')
  const audio = path.join(dir, 'clip.webm')
  fs.writeFileSync(audio, 'bytes')
  fs.writeFileSync(
    script,
    [
      '#!/bin/sh',
      'trap "sleep 0.2; exit 0" TERM',
      'while read -r file; do',
      '  sleep 0.1',
      '  echo "heard ok"',
      'done',
    ].join('\n'),
    { mode: 0o755 },
  )
  const controller = new AbortController()

  try {
    const hear = hearer_staying(script, controller.signal, 80)
    expect(await hear(audio)).toBe('heard ok')
    await Bun.sleep(110)
    expect(await hear(audio)).toBe('heard ok')
  } finally {
    controller.abort()
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('listen_retry gives up once the daemon stays absent past its grace window', async () => {
  let clock = 1000
  const seq: StreamResult[] = [
    'daemon_absent',
    'daemon_absent',
    'retry_after_healthy',
    'daemon_absent',
    'daemon_absent',
    'daemon_absent',
  ]
  let i = 0
  const result = await listen_retry(
    new AbortController().signal,
    async () => seq[i++] ?? 'daemon_absent',
    async (ms) => {
      clock += ms
    },
    () => 0,
    300,
    () => clock,
  )
  expect(result).toBe('daemon_gone')
  expect(i).toBeGreaterThanOrEqual(5)
})
